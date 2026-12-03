import { timingSafeEqual } from "node:crypto";
import { db } from "@/db";
import { createImport, tryAutoConfirm, type ImportAttachment } from "@/lib/imports";
import { detectFileType } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Parsing several PDF attachments is CPU-heavy; give it headroom so a big email doesn't 504 mid-parse.
export const maxDuration = 60;

/**
 * Inbound mail webhook. A Power Automate / Zapier flow watching the shared Outlook mailbox POSTs each new
 * message here (subject, body, sender, any PDF attachment) and we drop a pre-filled DRAFT into the import
 * inbox. Nothing is booked automatically — an agent still confirms it. Protected by a shared secret.
 *
 * Expected JSON (field names are matched loosely so most no-code flows work as-is):
 *   { "from": "...", "subject": "...", "body": "...plain text...",
 *     "attachments": [ { "name": "e-ticket.pdf", "contentType": "application/pdf", "contentBytes": "<base64>" } ] }
 */
function authorized(req: Request): boolean {
  const secret = process.env.INBOUND_EMAIL_SECRET;
  if (!secret) return false; // not configured → refuse rather than accept anything
  const got = (req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") || req.headers.get("x-mada-secret") || new URL(req.url).searchParams.get("key") || "").trim();
  if (!got) return false;
  const a = Buffer.from(got), b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

const pick = (o: Record<string, unknown>, ...keys: string[]): string | null => {
  for (const k of keys) { const v = o[k]; if (typeof v === "string" && v.trim()) return v.trim(); }
  return null;
};

/** Pull a sender name + address out of whatever shape the mail flow sends ("a@b.com", "Name <a@b.com>", or Graph's object). */
function parseFrom(payload: Record<string, unknown>): { email: string | null; name: string | null } {
  const raw = payload.from ?? payload.sender ?? payload.From;
  let email: string | null = null, name: string | null = null;
  if (raw && typeof raw === "object") {
    const ea = (raw as { emailAddress?: { name?: string; address?: string }; name?: string; address?: string });
    const inner = ea.emailAddress ?? ea;
    email = typeof inner.address === "string" ? inner.address.trim() : null;
    name = typeof inner.name === "string" ? inner.name.trim() : null;
  } else if (typeof raw === "string") {
    const m = raw.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/); // "Display Name <addr@x>"
    if (m) { name = m[1].trim() || null; email = m[2].trim(); }
    else if (raw.includes("@")) email = raw.trim();
    else name = raw.trim() || null;
  }
  name = name || pick(payload, "fromName", "senderName", "displayName");
  email = email || pick(payload, "fromAddress", "fromEmail");
  if (email && /[<>]/.test(email)) email = email.replace(/[<>]/g, "").trim();
  return { email: email || null, name: name || null };
}

export async function POST(req: Request) {
  if (!authorized(req)) return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });

  let payload: Record<string, unknown>;
  try { payload = await req.json(); } catch { return Response.json({ ok: false, error: "invalid json" }, { status: 400 }); }

  const { email: fromEmail, name: fromName } = parseFrom(payload);
  const subject = pick(payload, "subject", "Subject");
  // Prefer plain text; fall back to HTML stripped to text.
  let body = pick(payload, "body", "bodyText", "text", "bodyPreview", "Body");
  if (body && /<[a-z][\s\S]*>/i.test(body)) body = body.replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+\n/g, "\n").replace(/[ \t]{2,}/g, " ").trim();

  // Collect EVERY real PDF attachment (skipping inline signature/logo images, which aren't PDFs anyway).
  // createImport decides which one is the ticket by parsing them, not by the filename.
  const attachments: ImportAttachment[] = [];
  const atts = payload.attachments;
  if (Array.isArray(atts)) {
    for (const a of atts as Record<string, unknown>[]) {
      if (a?.isInline === true) continue;
      const b64 = typeof a?.contentBytes === "string" ? a.contentBytes : typeof a?.content === "string" ? a.content : "";
      const name = typeof a?.name === "string" ? a.name : "";
      const ct = typeof a?.contentType === "string" ? a.contentType : "";
      const looksPdf = /pdf/i.test(ct) || /\.pdf$/i.test(name);
      if (!b64 || !looksPdf) continue;
      try {
        const buf = Buffer.from(b64, "base64");
        if (buf.length > 0 && buf.length <= 15 * 1024 * 1024 && detectFileType(buf) === "application/pdf") attachments.push({ name: name || "attachment.pdf", bytes: buf });
      } catch { /* skip bad attachment */ }
    }
  }

  if (!attachments.length && !(body && body.length >= 8) && !subject) return Response.json({ ok: false, error: "nothing to import" }, { status: 422 });

  try {
    const imp = await db.transaction(async (tx) => createImport(tx, { source: "email", attachments, text: body, subject, fromEmail, fromName }));
    // If auto-confirm is on and the booking is clean, it becomes a sale immediately — zero clicks.
    const auto = await tryAutoConfirm(imp.id);
    return Response.json({ ok: true, ref: imp.ref, id: imp.id, autoConfirmed: auto.confirmed, bookingId: auto.bookingId ?? null });
  } catch (e) {
    return Response.json({ ok: false, error: e instanceof Error ? e.message : "failed" }, { status: 500 });
  }
}

export async function GET() {
  return Response.json({ ok: true, service: "mada import webhook" });
}
