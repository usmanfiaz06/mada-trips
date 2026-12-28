import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, schema, type Tx } from "@/db";
import { nextRef } from "./refs";
import { audit } from "./audit";
import { sar } from "./money";
import { riyadhDate } from "./dates";
import { getSettings } from "./settings";
import { receivables, payables, collections } from "./finance";
import { pendingSupplierRefunds } from "./refunds";
import { tryAutoConfirm } from "./imports";
import { leaseReminders, billDueClientMonths } from "./leases";

export type OpsSeverity = "urgent" | "warn" | "info";
export type OpsFinding = { kind: string; severity: OpsSeverity; title: string; detail: string; linkType?: string; linkId?: string; amount?: number };
export type OpsRun = typeof schema.opsRuns.$inferSelect;

const CAP = 60; // per category, so one bad day can't produce a ten-thousand-line digest
const COLLECT_MARK = "Collect payment ·"; // title marker so the agent recognises its own tasks

/** Read-only sweep of the whole operation, returning everything that needs a human's attention today. */
export async function buildFindings(q: typeof db | Tx = db): Promise<OpsFinding[]> {
  const s = await getSettings(q);
  const today = riyadhDate();
  const out: OpsFinding[] = [];

  // 1. Overdue collections — money past its due date.
  const coll = await collections(q);
  for (const c of coll.filter((x) => x.overdue).slice(0, CAP)) {
    out.push({ kind: "overdue", severity: "urgent", title: `Overdue payment · ${c.client}`, detail: `${c.ref}: SAR ${sar(c.owed)} overdue (due ${c.due_date})`, linkType: "booking", linkId: c.id, amount: c.owed });
  }

  // 2. Clients past their credit limit.
  const rec = await receivables(q);
  for (const r of rec.filter((x) => x.type === "contracted" && x.credit_limit > 0 && x.owed > x.credit_limit).slice(0, CAP)) {
    out.push({ kind: "over_limit", severity: "urgent", title: `Over credit limit · ${r.name}`, detail: `Owes SAR ${sar(r.owed)} against a SAR ${sar(r.credit_limit)} limit`, linkType: "client", linkId: r.client_id, amount: r.owed - r.credit_limit });
  }

  // 3. Supplier costs we still owe (older ones first).
  const pay = await payables(q);
  for (const p of pay.slice(0, CAP)) {
    const planOverdue = !!p.pay_due && p.pay_due < today;
    const sev: OpsSeverity = p.pending ? "info" : planOverdue ? "urgent" : p.pay_due ? "info" : "warn";
    const when = p.pay_due ? (planOverdue ? ` — planned ${p.pay_due}, now overdue` : ` — planned ${p.pay_due}`) : "";
    out.push({ kind: "supplier_unpaid", severity: sev, title: `Supplier unpaid · ${p.supplier}`, detail: `${p.ref} (${p.client}): SAR ${sar(p.net_cost)}${p.pending ? " — a payment is awaiting approval" : when}`, linkType: "booking", linkId: p.id, amount: p.net_cost });
  }

  // 4. Thin or negative margins on recently issued sales (last 14 days).
  const thin = await q.execute<{ id: string; ref: string; client: string; margin: number; bps: number }>(sql`
    SELECT b.id, b.ref, c.name AS client, (b.sell_price - b.net_cost)::bigint AS margin,
      CASE WHEN b.sell_price > 0 THEN ((b.sell_price - b.net_cost) * 10000 / b.sell_price) ELSE 0 END AS bps
    FROM bookings b JOIN clients c ON c.id = b.client_id
    WHERE b.status = 'issued' AND b.business_date >= (${today}::date - 14)
      AND (b.net_cost > b.sell_price OR (b.sell_price > 0 AND (b.sell_price - b.net_cost) * 10000 / b.sell_price < ${s.targetMarginBps}))
    ORDER BY bps ASC LIMIT ${CAP}`);
  for (const m of thin) {
    const neg = Number(m.margin) < 0;
    out.push({ kind: "thin_margin", severity: neg ? "urgent" : "warn", title: `${neg ? "Negative" : "Thin"} margin · ${m.ref}`, detail: `${m.client}: margin SAR ${sar(Number(m.margin))} (${(Number(m.bps) / 100).toFixed(1)}%, target ${(s.targetMarginBps / 100).toFixed(0)}%)`, linkType: "booking", linkId: m.id, amount: Number(m.margin) });
  }

  // 5. Imports sitting in the inbox for more than 48 hours.
  const stale = await q.select({ id: schema.saleImports.id, ref: schema.saleImports.ref, description: schema.saleImports.description, fromName: schema.saleImports.fromName })
    .from(schema.saleImports)
    .where(and(eq(schema.saleImports.status, "pending"), sql`${schema.saleImports.createdAt} < now() - interval '48 hours'`))
    .limit(CAP);
  for (const i of stale) out.push({ kind: "stale_import", severity: "warn", title: `Import waiting · ${i.ref}`, detail: `${i.description || "Booking"}${i.fromName ? ` from ${i.fromName}` : ""} — pending over 48h`, linkType: "import", linkId: i.id });

  // 6. Daily closes submitted but not yet verified.
  const closes = await q.select({ id: schema.dailyCloses.id, team: schema.dailyCloses.team, businessDate: schema.dailyCloses.businessDate })
    .from(schema.dailyCloses).where(eq(schema.dailyCloses.status, "submitted")).limit(CAP);
  for (const cl of closes) out.push({ kind: "close_unverified", severity: "warn", title: `Daily close to verify · ${cl.team}`, detail: `${cl.businessDate} close is submitted and waiting to be verified`, linkType: "close", linkId: cl.id });

  // 7. Supplier refunds we're still waiting on.
  const refunds = await pendingSupplierRefunds(q);
  for (const rf of refunds.slice(0, CAP)) out.push({ kind: "supplier_refund", severity: rf.overdue ? "warn" : "info", title: `Supplier refund due · ${rf.bookingRef}`, detail: `SAR ${sar(rf.amount)} from ${rf.supplier ?? "supplier"}${rf.dueDate ? ` (due ${rf.dueDate})` : ""}`, linkType: "booking", linkId: rf.bookingId, amount: rf.amount });

  // 8. Vehicle leases: supplier payments due/overdue, client months due but unbilled, and expiring documents on
  //    the current car (istimara, insurance) and active drivers (licence, iqama) — substitutes covered.
  const { supplierDue, clientDue, istimara, insurance, driverDoc, ending } = await leaseReminders(q);
  for (const d of supplierDue.slice(0, CAP)) out.push({ kind: "lease_due", severity: d.overdue ? "urgent" : "warn", title: `Lease payment due · ${d.ref}`, detail: `Pay ${d.supplier ?? "the partner"} SAR ${sar(d.amount)}${d.date ? ` (${d.overdue ? "overdue since" : "due"} ${d.date})` : ""}`, linkType: "lease", linkId: d.id, amount: d.amount });
  for (const c of clientDue.slice(0, CAP)) out.push({ kind: "lease_unbilled", severity: "warn", title: `Lease month to bill · ${c.ref}`, detail: `${c.client ?? "Client"}: ${c.months} month${c.months > 1 ? "s" : ""} due but not billed — SAR ${sar(c.amount)}${c.date ? ` (from ${c.date})` : ""}`, linkType: "lease", linkId: c.id, amount: c.amount });
  for (const i of istimara.slice(0, CAP)) out.push({ kind: "lease_istimara", severity: i.expired ? "urgent" : "warn", title: `Istimara ${i.expired ? "expired" : "expiring"} · ${i.ref}`, detail: `${i.plate ?? "Vehicle"} registration ${i.expired ? "expired" : "expires"} ${i.expiry}`, linkType: "lease", linkId: i.id });
  for (const i of insurance.slice(0, CAP)) out.push({ kind: "lease_insurance", severity: i.expired ? "urgent" : "warn", title: `Insurance ${i.expired ? "expired" : "expiring"} · ${i.ref}`, detail: `${i.plate ?? "Vehicle"} insurance ${i.expired ? "expired" : "expires"} ${i.expiry}`, linkType: "lease", linkId: i.id });
  for (const d of driverDoc.slice(0, CAP)) out.push({ kind: "lease_driverdoc", severity: d.expired ? "urgent" : "warn", title: `Driver ${d.kind} ${d.expired ? "expired" : "expiring"} · ${d.ref}`, detail: `${d.name}'s ${d.kind} ${d.expired ? "expired" : "expires"} ${d.expiry}`, linkType: "lease", linkId: d.id });
  for (const e of ending.slice(0, CAP)) out.push({ kind: "lease_ending", severity: e.past ? "warn" : "info", title: `Lease ${e.past ? "overdue to close" : "ending"} · ${e.ref}`, detail: `${e.client ?? "Lease"} term ${e.past ? "ended" : "ends"} ${e.endDate} — renew, extend or close it`, linkType: "lease", linkId: e.id });

  return out;
}

/** Open a "Collect payment" task for each overdue sale that doesn't already have one, assigned to its preparer. */
async function ensureOverdueTasks(tx: Tx, actorId: string | null): Promise<number> {
  const today = riyadhDate();
  const overdue = await tx.execute<{ id: string; ref: string; client: string; owed: number; due_date: string; prepared_by: string }>(sql`
    SELECT b.id, b.ref, c.name AS client, (b.sell_price - coalesce(p.paid,0))::bigint AS owed, b.due_date::text, b.prepared_by
    FROM bookings b JOIN clients c ON c.id = b.client_id
    LEFT JOIN (SELECT booking_id, SUM(amount) AS paid FROM payments GROUP BY booking_id) p ON p.booking_id = b.id
    WHERE b.status IN ('issued','pending_issue') AND b.sell_price > coalesce(p.paid,0)
      AND b.due_date IS NOT NULL AND b.due_date < ${today}::date
    ORDER BY b.due_date ASC LIMIT 100`);
  if (!overdue.length) return 0;
  const ids = overdue.map((o) => o.id);
  // Skip any sale that already has an open collection task (idempotent across runs).
  const existing = await tx.select({ linkId: schema.tasks.linkId }).from(schema.tasks)
    .where(and(eq(schema.tasks.linkType, "booking"), inArray(schema.tasks.linkId, ids), inArray(schema.tasks.status, ["open", "in_progress", "waiting"]), sql`${schema.tasks.title} LIKE ${COLLECT_MARK + "%"}`));
  const have = new Set(existing.map((e) => e.linkId));
  let created = 0;
  for (const o of overdue) {
    if (have.has(o.id)) continue;
    const ref = await nextRef(tx, "T");
    await tx.insert(schema.tasks).values({
      ref, title: `${COLLECT_MARK} ${o.client} · ${o.ref}`,
      notes: `SAR ${sar(Number(o.owed))} is overdue (was due ${o.due_date}). Follow up with the client and record the payment on the sale.`,
      status: "open", priority: "high", assigneeId: o.prepared_by, createdBy: actorId ?? o.prepared_by, dueDate: today,
      linkType: "booking", linkId: o.id,
    });
    created++;
  }
  return created;
}

/** Catch-up pass: auto-confirm any clean imports still pending (honours the autoConfirmImports setting). */
async function autoConfirmPending(): Promise<number> {
  const s = await getSettings(db);
  if (!s.autoConfirmImports) return 0;
  const pending = await db.select({ id: schema.saleImports.id }).from(schema.saleImports).where(eq(schema.saleImports.status, "pending")).limit(200);
  let n = 0;
  for (const p of pending) { const r = await tryAutoConfirm(p.id); if (r.confirmed) n++; }
  return n;
}

/** Run the full sweep: auto-confirm clean imports, build the digest, open follow-up tasks, record the run. */
export async function runOpsAgent(opts: { trigger: "manual" | "cron"; actorId?: string | null }): Promise<OpsRun> {
  const autoConfirmed = await autoConfirmPending();
  const leasesBilled = await billDueClientMonths({ actorId: opts.actorId ?? null });
  const findings = await buildFindings(db);
  const stats: Record<string, number> = {};
  for (const f of findings) stats[f.kind] = (stats[f.kind] ?? 0) + 1;
  if (autoConfirmed) stats.auto_confirmed = autoConfirmed;
  if (leasesBilled.billed) stats.leases_billed = leasesBilled.billed;
  return db.transaction(async (tx) => {
    const tasksCreated = await ensureOverdueTasks(tx, opts.actorId ?? null);
    const ref = await nextRef(tx, "OPS");
    const [run] = await tx.insert(schema.opsRuns).values({
      ref, trigger: opts.trigger, findings, stats, tasksCreated, createdBy: opts.actorId ?? null, finishedAt: new Date(),
    }).returning();
    await audit(tx, { actorId: opts.actorId ?? null, action: "ops.run", entityType: "ops", entityId: run.id, entityRef: ref,
      summary: `Ops sweep ${ref} (${opts.trigger}): ${autoConfirmed} import${autoConfirmed === 1 ? "" : "s"} auto-confirmed, ${leasesBilled.billed} lease month${leasesBilled.billed === 1 ? "" : "s"} billed, ${findings.length} findings, ${tasksCreated} task${tasksCreated === 1 ? "" : "s"} opened` });
    return run;
  });
}

export async function latestRun(q: typeof db | Tx = db): Promise<OpsRun | null> {
  const [r] = await q.select().from(schema.opsRuns).orderBy(sql`${schema.opsRuns.createdAt} DESC`).limit(1);
  return r ?? null;
}

export async function recentRuns(q: typeof db | Tx = db, limit = 20): Promise<OpsRun[]> {
  return q.select().from(schema.opsRuns).orderBy(sql`${schema.opsRuns.createdAt} DESC`).limit(limit);
}
