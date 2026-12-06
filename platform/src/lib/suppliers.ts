import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import { schema, type Tx } from "@/db";
import { audit } from "./audit";
import { createApproval } from "./approvals";
import { accountNameTx, isValidAccount } from "./accounts";
import { portalById, portalCycleDues, nextCycleDate } from "./portals";
import { sar } from "./money";
import { riyadhDate } from "./dates";

type Booking = typeof schema.bookings.$inferSelect;

/**
 * Reverse a booking's recorded supplier payment, back to "not paid yet". Cancelling the supplier_payments
 * row restores the bank balance (bank costs count only settled rows) and the portal headroom (portal usage
 * counts only non-cancelled rows); a partner-fronted cost also had a ledger entry, which is removed; and a
 * payment still waiting for approval has its approval cancelled. Leaves the booking unpaid.
 */
export async function unpaySupplier(tx: Tx, b: Booking, actorId: string) {
  const [sp] = await tx.select().from(schema.supplierPayments)
    .where(and(eq(schema.supplierPayments.bookingId, b.id), inArray(schema.supplierPayments.status, ["settled", "pending_approval"])));
  if (sp) {
    if (sp.status === "pending_approval" && sp.approvalId) {
      await tx.update(schema.approvalRequests).set({ status: "cancelled", decidedAt: new Date() }).where(eq(schema.approvalRequests.id, sp.approvalId));
    }
    if (sp.source === "partner" && sp.status === "settled") {
      await tx.delete(schema.ledgerEntries).where(and(eq(schema.ledgerEntries.sourceType, "supplier"), eq(schema.ledgerEntries.sourceId, b.id), eq(schema.ledgerEntries.type, "expense")));
    }
    await tx.update(schema.supplierPayments).set({ status: "cancelled" }).where(eq(schema.supplierPayments.id, sp.id));
  }
  await tx.update(schema.bookings).set({ supplierPaid: false, updatedAt: new Date() }).where(eq(schema.bookings.id, b.id));
  await audit(tx, { actorId, action: "supplier.unpaid", entityType: "booking", entityId: b.id, entityRef: b.ref,
    summary: `Reversed the supplier payment on ${b.ref}${sp ? ` (SAR ${sar(sp.amount)} via ${sp.source})` : ""} — now not paid` });
}

/**
 * Record how a booking's supplier cost is being settled.
 *  - bank: paid from a company account now → cash out of that bank, booking marked paid.
 *  - partner: a partner fronted it → the other directors must approve; once they do, it's owed back to that partner.
 *  - portal: drawn from a B2B platform's balance (TBO, iTrip) → a director must approve before it draws the portal.
 */
export async function recordSupplierPayment(tx: Tx, b: Booking, opts: {
  source: "bank" | "partner" | "portal"; account?: string | null; partnerId?: string | null; portalId?: string | null; method?: string; reference?: string | null; recordedBy: string; forceApproval?: boolean;
}) {
  if (b.netCost <= 0) throw new Error("This booking has no supplier cost to pay");
  if (b.supplierPaid) throw new Error("The supplier is already paid for this booking");
  const [openSp] = await tx.select().from(schema.supplierPayments).where(and(eq(schema.supplierPayments.bookingId, b.id), eq(schema.supplierPayments.status, "pending_approval")));
  if (openSp) throw new Error("A supplier payment for this booking is already waiting for approval");
  const amount = b.netCost;
  const method = opts.method === "cash" ? "cash" : "transfer";

  if (opts.source === "portal") {
    const portal = opts.portalId ? await portalById(tx, opts.portalId) : undefined;
    if (!portal || !portal.active) throw new Error("Choose which portal the cost was booked through");
    const [sp] = await tx.insert(schema.supplierPayments).values({ bookingId: b.id, supplier: b.supplier ?? "—", amount, source: "portal", portalId: portal.id, method, reference: opts.reference ?? null, status: "pending_approval", paidOn: riyadhDate(), recordedBy: opts.recordedBy }).returning();
    const req = await createApproval(tx, { kind: "supplier", entityType: "booking", entityId: b.id, title: `Pay supplier ${b.supplier ?? ""} from ${portal.name} · ${b.ref}`, amount, reason: `Supplier cost for ${b.ref} drawn from ${portal.name}`, requestedBy: opts.recordedBy, payload: { portalId: portal.id }, forceApproval: opts.forceApproval });
    await tx.update(schema.supplierPayments).set({ approvalId: req.id }).where(eq(schema.supplierPayments.id, sp.id));
    const pending = req.status !== "approved";
    await audit(tx, { actorId: opts.recordedBy, action: "supplier.requested", entityType: "booking", entityId: b.id, entityRef: b.ref, summary: `Recorded that ${b.ref} was booked through ${portal.name} (SAR ${sar(amount)})${pending ? "; sent for approval" : "; drawn on director authority"}` });
    return { pending };
  }

  if (opts.source === "bank") {
    if (!opts.account || !(await isValidAccount(opts.account))) throw new Error("Choose which bank paid the supplier");
    await tx.insert(schema.supplierPayments).values({ bookingId: b.id, supplier: b.supplier ?? "—", amount, source: "bank", account: opts.account, method, reference: opts.reference ?? null, status: "settled", paidOn: riyadhDate(), recordedBy: opts.recordedBy });
    await tx.update(schema.bookings).set({ supplierPaid: true, updatedAt: new Date() }).where(eq(schema.bookings.id, b.id));
    await audit(tx, { actorId: opts.recordedBy, action: "supplier.paid", entityType: "booking", entityId: b.id, entityRef: b.ref, summary: `Paid supplier ${b.supplier ?? ""} SAR ${sar(amount)} for ${b.ref} from ${await accountNameTx(tx, opts.account)}` });
    return { pending: false };
  }

  // Partner fronted it: needs the other directors' approval before it lands on their ledger.
  if (!opts.partnerId) throw new Error("Choose which partner paid");
  const [p] = await tx.select().from(schema.partners).where(eq(schema.partners.id, opts.partnerId));
  if (!p) throw new Error("Choose which partner paid");
  const [sp] = await tx.insert(schema.supplierPayments).values({ bookingId: b.id, supplier: b.supplier ?? "—", amount, source: "partner", partnerId: p.id, method: "cash", reference: opts.reference ?? null, status: "pending_approval", paidOn: riyadhDate(), recordedBy: opts.recordedBy }).returning();
  const req = await createApproval(tx, { kind: "supplier", entityType: "booking", entityId: b.id, title: `${p.name} paid supplier ${b.supplier ?? ""} · ${b.ref}`, amount, reason: `Supplier cost for ${b.ref} fronted by ${p.name}`, requestedBy: opts.recordedBy, payload: { partnerId: p.id }, forceApproval: opts.forceApproval });
  await tx.update(schema.supplierPayments).set({ approvalId: req.id }).where(eq(schema.supplierPayments.id, sp.id));
  const pending = req.status !== "approved";
  await audit(tx, { actorId: opts.recordedBy, action: "supplier.requested", entityType: "booking", entityId: b.id, entityRef: b.ref, summary: `Recorded that ${p.name} paid supplier ${b.supplier ?? ""} SAR ${sar(amount)} for ${b.ref}${pending ? "; sent to the other directors" : "; applied on director authority"}` });
  return { pending };
}

type Req = typeof schema.approvalRequests.$inferSelect;

/** Applied when a supplier payment's approval is decided (by a director's vote, or auto on their own authority). */
export async function finalizeSupplierPayment(tx: Tx, req: Req, ok: boolean, actorId: string) {
  // Find the pending payment by its booking, not by approval_id: on a director's auto-approval, createApproval
  // runs this the instant the request is approved — BEFORE recordSupplierPayment has linked approval_id onto the
  // row — so an approval_id lookup would miss it and strand the payment at "pending_approval" forever. Only ever
  // one payment is pending per booking (recordSupplierPayment refuses a second), so the booking identifies it.
  const [sp] = await tx.select().from(schema.supplierPayments).where(and(eq(schema.supplierPayments.bookingId, req.entityId), eq(schema.supplierPayments.status, "pending_approval")));
  if (!sp) return;
  const [b] = await tx.select().from(schema.bookings).where(eq(schema.bookings.id, sp.bookingId));
  if (!ok) {
    await tx.update(schema.supplierPayments).set({ status: "cancelled" }).where(eq(schema.supplierPayments.id, sp.id));
    await audit(tx, { actorId: null, action: "supplier.rejected", entityType: "booking", entityId: sp.bookingId, entityRef: b?.ref ?? null, summary: `${req.ref} rejected: supplier payment not recorded` });
    return;
  }
  await tx.update(schema.supplierPayments).set({ status: "settled" }).where(eq(schema.supplierPayments.id, sp.id));
  await tx.update(schema.bookings).set({ supplierPaid: true, updatedAt: new Date() }).where(eq(schema.bookings.id, sp.bookingId));
  if (sp.partnerId) {
    await tx.insert(schema.ledgerEntries).values({ partnerId: sp.partnerId, type: "expense", amount: sp.amount, description: `Supplier cost for ${b?.ref ?? "booking"} · ${sp.supplier}`, sourceType: "supplier", sourceId: sp.bookingId, entryDate: riyadhDate(), createdBy: actorId });
    await audit(tx, { actorId: null, action: "ledger.credited", entityType: "booking", entityId: sp.bookingId, entityRef: b?.ref ?? null, summary: `SAR ${sar(sp.amount)} added to partner ledger: supplier cost for ${b?.ref ?? ""}` });
  }
}

/**
 * Put a booking's supplier cost on a portal's weekly cycle (iTrip-style) instead of drawing its credit line.
 * The cost stays unpaid and owed to the portal, due on the next cycle day; it's settled later in a batch.
 */
export async function putOnCycle(tx: Tx, b: Booking, portalId: string, actorId: string) {
  if (b.supplierPaid) throw new Error("The supplier is already paid for this booking");
  if (b.netCost <= 0) throw new Error("This booking has no supplier cost");
  const [openSp] = await tx.select().from(schema.supplierPayments).where(and(eq(schema.supplierPayments.bookingId, b.id), inArray(schema.supplierPayments.status, ["settled", "pending_approval"])));
  if (openSp) throw new Error("A supplier payment for this booking is already recorded");
  const portal = await portalById(tx, portalId);
  if (!portal || !portal.active) throw new Error("Choose which portal this was booked through");
  const due = nextCycleDate(portal.cycleDay);
  await tx.update(schema.bookings).set({ cyclePortalId: portal.id, supplierPayDue: due, supplierReviewed: true, updatedAt: new Date() }).where(eq(schema.bookings.id, b.id));
  await audit(tx, { actorId, action: "supplier.on_cycle", entityType: "booking", entityId: b.id, entityRef: b.ref,
    summary: `Added ${b.ref} to the ${portal.name} cycle (SAR ${sar(b.netCost)}) — due ${due}` });
}

/** Pay a post-paid portal its whole cycle from a company bank: marks every due sale paid and debits the bank. */
export async function settlePortalCycle(tx: Tx, portalId: string, account: string, actorId: string): Promise<{ count: number; total: number }> {
  const portal = await portalById(tx, portalId);
  if (!portal) throw new Error("Portal not found");
  if (!(await isValidAccount(account))) throw new Error("Choose which bank is paying");
  const dues = await portalCycleDues(tx, portalId);
  if (!dues.count) throw new Error(`Nothing is due to ${portal.name} right now`);
  let count = 0, total = 0;
  for (const d of dues.bookings) {
    const [b] = await tx.select().from(schema.bookings).where(eq(schema.bookings.id, d.id)).for("update");
    if (!b || b.supplierPaid || b.netCost <= 0) continue;
    await recordSupplierPayment(tx, b, { source: "bank", account, recordedBy: actorId });
    count++; total += b.netCost;
  }
  await audit(tx, { actorId, action: "portal.cycle_paid", entityType: "portal", entityId: portal.id, entityRef: portal.name,
    summary: `Paid ${portal.name} SAR ${sar(total)} for ${count} booking${count === 1 ? "" : "s"} from ${await accountNameTx(tx, account)}` });
  return { count, total };
}
