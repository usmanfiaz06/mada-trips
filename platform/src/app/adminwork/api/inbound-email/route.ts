import { timingSafeEqual } from "node:crypto";
import { db } from "@/db";
import { createImport } from "@/lib/imports";
import { detectFileType } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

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

export async function POST(req: Request) {
  if (!authorized(req)) return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });

  let payload: Record<string, unknown>;
  try { payload = await req.json(); } catch { return Response.json({ ok: false, error: "invalid json" }, { status: 400 }); }

  const fromEmail = pick(payload, "from", "sender", "fromAddress", "From");
  const subject = pick(payload, "subject", "Subject");
  // Prefer plain text; fall back to HTML stripped to text.
  let body = pick(payload, "body", "bodyText", "text", "bodyPreview", "Body");
  if (body && /<[a-z][\s\S]*>/i.test(body)) body = body.replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+\n/g, "\n").replace(/[ \t]{2,}/g, " ").trim();

  // First PDF attachment, if any.
  let bytes: Buffer | null = null;
  const atts = payload.attachments;
  if (Array.isArray(atts)) {
    for (const a of atts as Record<string, unknown>[]) {
      const b64 = typeof a?.contentBytes === "string" ? a.contentBytes : typeof a?.content === "string" ? a.content : "";
      const name = typeof a?.name === "string" ? a.name : "";
      const ct = typeof a?.contentType === "string" ? a.contentType : "";
      const looksPdf = /pdf/i.test(ct) || /\.pdf$/i.test(name);
      if (!b64 || !looksPdf) continue;
      try {
        const buf = Buffer.from(b64, "base64");
        if (buf.length > 0 && buf.length <= 15 * 1024 * 1024 && detectFileType(buf) === "application/pdf") { bytes = buf; break; }
      } catch { /* skip bad attachment */ }
    }
  }

  if (!bytes && !(body && body.length >= 8) && !subject) return Response.json({ ok: false, error: "nothing to import" }, { status: 422 });

  try {
    const imp = await db.transaction(async (tx) => createImport(tx, { source: "email", bytes, text: body, subject, fromEmail, createdBy: null }));
    return Response.json({ ok: true, ref: imp.ref, id: imp.id });
  } catch (e) {
    return Response.json({ ok: false, error: e instanceof Error ? e.message : "failed" }, { status: 500 });
  }
}

export async function GET() {
  return Response.json({ ok: true, service: "mada import webhook" });
}
