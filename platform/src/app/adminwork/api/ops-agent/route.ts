import { timingSafeEqual } from "node:crypto";
import { runOpsAgent } from "@/lib/ops-agent";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Triggered by Vercel Cron (a GET carrying `Authorization: Bearer $CRON_SECRET`). Also accepts ?key=.
function authorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const got = (req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") || new URL(req.url).searchParams.get("key") || "").trim();
  if (!got) return false;
  const a = Buffer.from(got), b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function GET(req: Request) {
  if (!authorized(req)) return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
  try {
    const run = await runOpsAgent({ trigger: "cron" });
    return Response.json({ ok: true, ref: run.ref, findings: (run.findings as unknown[]).length, tasksCreated: run.tasksCreated });
  } catch (e) {
    return Response.json({ ok: false, error: e instanceof Error ? e.message : "failed" }, { status: 500 });
  }
}
