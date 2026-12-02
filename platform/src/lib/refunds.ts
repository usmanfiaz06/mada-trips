import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import { db, schema, type Tx } from "@/db";
import { audit } from "./audit";
import { nextRef } from "./refs";
import { sar } from "./money";
import { riyadhDate, addDays } from "./dates";
import { getSettings } from "./settings";

export type SupplierStatus = "received" | "due" | "waived";

export type RefundInput = {
  bookingId: string;
  reason: string | null;
  customer: {
    amount: number; method: "transfer" | "cash" | "card" | "credit_note";
    account?: string | null; holderId?: string | null; date: string; clientFee: number;
  };
  supplier: {
    status: SupplierStatus; method: "bank" | "credit"; amount: number; fee: number;
    account?: string | null; portalId?: string | null; dueDate?: string | null; receivedDate?: string | null;
  };
  createdBy: string;
};

/** Post the money we send back to the client, now — from a bank, a card reversal, cash, or a credit note. */
async function postCustomerRefund(tx: Tx, refRef: string, clientName: string, c: RefundInput["customer"], by: string) {
  if (c.amount <= 0) return;
  if (c.method === "cash") {
    if (!c.holderId) throw new Error("Choose who paid the cash refund out");
    await tx.insert(schema.cashLedger).values({ kind: "adjustment", fromUser: c.holderId, amount: c.amount, note: `Refund to ${clientName} · ${refRef}`, entryDate: c.date, recordedBy: by });
  } else if (c.method === "credit_note") {
    // No cash moves — we owe the client a credit note; it's recorded on the refund for the record.
  } else {
    if (!c.account) throw new Error("Choose which bank the refund was sent from");
    await tx.insert(schema.bankTransactions).values({ account: c.account, direction: "out", kind: "refund_out", amount: c.amount, note: `Refund to ${clientName} · ${refRef}`, txnDate: c.date, recordedBy: by });
  }
}

/** Post what the supplier gives back — to a bank, or as a reversal onto a B2B credit line. */
async function postSupplierReturn(tx: Tx, refRef: string, supplierName: string, bookingId: string, s: RefundInput["supplier"], date: string, by: string) {
  if (s.amount <= 0) return;
  if (s.method === "credit") {
    if (!s.portalId) throw new Error("Choose which portal the credit was reversed to");
    await tx.insert(schema.portalLedger).values({ portalId: s.portalId, kind: "refund", direction: "in", amount: s.amount, bookingId, status: "settled", note: `Credit reversal · ${refRef}`, entryDate: date, recordedBy: by });
  } else {
    if (!s.account) throw new Error("Choose which bank the supplier refunded to");
    await tx.insert(schema.bankTransactions).values({ account: s.account, direction: "in", kind: "supplier_refund", amount: s.amount, note: `Returned by ${supplierName} · ${refRef}`, txnDate: date, recordedBy: by });
  }
}

/** Open a follow-up reminder so a pending supplier refund isn't forgotten. */
async function openReminder(tx: Tx, bookingRef: string, bookingId: string, amount: number, dueDate: string, by: string): Promise<string> {
  const ref = await nextRef(tx, "T");
  const [task] = await tx.insert(schema.tasks).values({
    ref, title: `Chase supplier refund · ${bookingRef}`,
    notes: `SAR ${sar(amount)} is due back from the supplier on ${bookingRef}. Mark it received on the sale once it lands.`,
    status: "open", priority: "normal", assigneeId: by, createdBy: by, dueDate,
    linkType: "booking", linkId: bookingId,
  }).returning();
  return task.id;
}

/** Record a refund: mark the sale refunded, send the client's money back now, and settle or schedule the supplier side. */
export async function createRefund(tx: Tx, input: RefundInput) {
  const [b] = await tx.select().from(schema.bookings).where(eq(schema.bookings.id, input.bookingId));
  if (!b) throw new Error("Sale not found");
  const [client] = await tx.select({ name: schema.clients.name }).from(schema.clients).where(eq(schema.clients.id, b.clientId));
  const clientName = client?.name ?? "client";
  const supplierName = b.supplier ?? "supplier";

  const ref = await nextRef(tx, "RF");
  const s = input.supplier;
  const dueDate = s.status === "due" ? (s.dueDate || addDays(riyadhDate(), (await getSettings(tx)).supplierRefundDays)) : null;

  await tx.update(schema.bookings).set({ status: "refunded", updatedAt: new Date() }).where(eq(schema.bookings.id, b.id));
  // Any still-pending approvals on this sale (e.g. an unpaid supplier cost) are moot once it's refunded.
  await tx.update(schema.approvalRequests).set({ status: "cancelled", decidedAt: new Date() })
    .where(and(eq(schema.approvalRequests.entityId, b.id), eq(schema.approvalRequests.status, "pending"), sql`${schema.approvalRequests.kind} <> 'refund'`));

  await postCustomerRefund(tx, ref, clientName, input.customer, input.createdBy);
  if (s.status === "received") {
    await postSupplierReturn(tx, ref, supplierName, b.id, s, s.receivedDate || input.customer.date, input.createdBy);
  }
  const reminderTaskId = s.status === "due" && s.amount > 0 && dueDate ? await openReminder(tx, b.ref, b.id, s.amount, dueDate, input.createdBy) : null;

  const [rf] = await tx.insert(schema.refunds).values({
    ref, bookingId: b.id, reason: input.reason,
    customerAmount: input.customer.amount, customerMethod: input.customer.method, customerAccount: input.customer.account ?? null,
    customerHolder: input.customer.method === "cash" ? (input.customer.holderId ?? null) : null, customerDate: input.customer.date, clientFee: input.customer.clientFee,
    supplierStatus: s.status, supplierMethod: s.method, supplierAmount: s.amount, supplierFee: s.fee,
    supplierAccount: s.method === "bank" ? (s.account ?? null) : null, supplierPortalId: s.method === "credit" ? (s.portalId ?? null) : null,
    supplierDueDate: dueDate, supplierReceivedDate: s.status === "received" ? (s.receivedDate || input.customer.date) : null,
    reminderTaskId, createdBy: input.createdBy,
  }).returning();

  await audit(tx, { actorId: input.createdBy, action: "refund.recorded", entityType: "booking", entityId: b.id, entityRef: b.ref,
    summary: `${ref}: refunded SAR ${sar(input.customer.amount)} to ${clientName}; supplier ${s.status === "received" ? `returned SAR ${sar(s.amount)}` : s.status === "due" ? `owes SAR ${sar(s.amount)} (due ${dueDate})` : "kept everything"}` });
  return rf;
}

/** Mark a pending supplier refund as received: post the money back (bank or credit line) and close the reminder. */
export async function markSupplierReceived(tx: Tx, refundId: string, patch: { method: "bank" | "credit"; amount: number; account?: string | null; portalId?: string | null; date: string }, actorId: string) {
  const [rf] = await tx.select().from(schema.refunds).where(eq(schema.refunds.id, refundId)).for("update");
  if (!rf) throw new Error("Refund not found");
  if (rf.supplierStatus === "received") throw new Error("This supplier refund is already marked received");
  const [b] = await tx.select({ ref: schema.bookings.ref, supplier: schema.bookings.supplier }).from(schema.bookings).where(eq(schema.bookings.id, rf.bookingId));
  const amount = Math.max(0, Math.round(patch.amount));
  await postSupplierReturn(tx, rf.ref, b?.supplier ?? "supplier", rf.bookingId, { status: "received", method: patch.method, amount, fee: rf.supplierFee, account: patch.account, portalId: patch.portalId }, patch.date, actorId);
  await tx.update(schema.refunds).set({
    supplierStatus: "received", supplierMethod: patch.method, supplierAmount: amount,
    supplierAccount: patch.method === "bank" ? (patch.account ?? null) : null, supplierPortalId: patch.method === "credit" ? (patch.portalId ?? null) : null,
    supplierReceivedDate: patch.date, updatedAt: new Date(),
  }).where(eq(schema.refunds.id, refundId));
  if (rf.reminderTaskId) {
    await tx.update(schema.tasks).set({ status: "done", completedAt: new Date(), completedBy: actorId, updatedAt: new Date() }).where(eq(schema.tasks.id, rf.reminderTaskId));
  }
  await audit(tx, { actorId, action: "refund.supplier_received", entityType: "booking", entityId: rf.bookingId, entityRef: b?.ref ?? rf.ref,
    summary: `${rf.ref}: supplier returned SAR ${sar(amount)} ${patch.method === "credit" ? "to the credit line" : "to the bank"}` });
  return rf;
}

/** The refund on a sale (if any), for the sale page. */
export async function refundForBooking(q: Tx | typeof db, bookingId: string) {
  const [rf] = await q.select().from(schema.refunds).where(eq(schema.refunds.bookingId, bookingId)).orderBy(desc(schema.refunds.createdAt)).limit(1);
  return rf ?? null;
}

/** Pending supplier refunds across all sales, soonest due first, overdue flagged — for the Finance list. */
export async function pendingSupplierRefunds(q: Tx | typeof db = db) {
  const today = riyadhDate();
  const rows = await q.select({
    id: schema.refunds.id, ref: schema.refunds.ref, amount: schema.refunds.supplierAmount, method: schema.refunds.supplierMethod,
    dueDate: schema.refunds.supplierDueDate, bookingId: schema.refunds.bookingId, bookingRef: schema.bookings.ref,
    supplier: schema.bookings.supplier, client: schema.clients.name,
  }).from(schema.refunds)
    .innerJoin(schema.bookings, eq(schema.bookings.id, schema.refunds.bookingId))
    .innerJoin(schema.clients, eq(schema.clients.id, schema.bookings.clientId))
    .where(eq(schema.refunds.supplierStatus, "due"))
    .orderBy(sql`${schema.refunds.supplierDueDate} ASC NULLS LAST`);
  return rows.map((r) => ({ ...r, overdue: !!r.dueDate && r.dueDate < today }));
}
