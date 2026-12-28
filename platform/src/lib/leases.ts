import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { db, schema, type Tx } from "@/db";
import { audit } from "./audit";
import { nextRef } from "./refs";
import { sar } from "./money";
import { addDays, businessDate, riyadhDate } from "./dates";
import { getSettings } from "./settings";
import { clientExposure } from "./finance";
import { createApproval } from "./approvals";
import { accountNames, isValidAccount } from "./accounts";
import { isUuid } from "./security";

export const LEASE_STATUSES = ["draft", "active", "ended", "terminated"] as const;
export const EVENT_TYPES = ["traffic_ticket", "fine", "repair", "maintenance", "accident", "toll", "other"] as const;

/** Add n whole months to an ISO date (YYYY-MM-DD), clamping the day to the target month's length. */
export function addMonthsIso(iso: string, n: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const base = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + 1, 0)).getUTCDate();
  base.setUTCDate(Math.min(d, last));
  return base.toISOString().slice(0, 10);
}

type Lease = typeof schema.leases.$inferSelect;

/** The next supplier payment that's owed: the first month not yet covered by an advance, and its due date. */
export function nextSupplierDue(l: Pick<Lease, "startDate" | "termMonths" | "supplierBillDay" | "supplierPaidThroughMonth">): { month: number; date: string | null } | null {
  const next = l.supplierPaidThroughMonth + 1;
  if (next > l.termMonths) return null; // fully paid for the term
  if (!l.startDate) return { month: next, date: null };
  // Month 1 is due on the start date; each later month on the bill day.
  const date = next === 1 ? l.startDate : (() => {
    const base = addMonthsIso(l.startDate, next - 1);
    const [y, m] = base.split("-").map(Number);
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return `${base.slice(0, 8)}${String(Math.min(l.supplierBillDay, last)).padStart(2, "0")}`;
  })();
  return { month: next, date };
}

/** The anchor date month N of the client sub-lease falls due on: month 1 on the start date, each later month a month on. */
export function clientMonthAnchor(startDate: string, month: number): string {
  return addMonthsIso(startDate, month - 1);
}

/** How many client months have fallen due (their anchor date reached) but aren't billed yet — catches up if behind. */
export function clientMonthsDue(l: Pick<Lease, "startDate" | "clientId" | "clientMonthly" | "clientTermMonths" | "clientBilledThroughMonth">, today: string): number {
  if (!l.startDate || !l.clientId || l.clientMonthly <= 0) return 0;
  let n = 0;
  for (let m = l.clientBilledThroughMonth + 1; m <= l.clientTermMonths; m++) {
    if (clientMonthAnchor(l.startDate, m) <= today) n++; else break;
  }
  return n;
}

/** The next client month still to bill and the date it falls due, or null when the term is fully billed. */
export function nextClientDue(l: Pick<Lease, "startDate" | "clientTermMonths" | "clientBilledThroughMonth">): { month: number; date: string | null } | null {
  const next = l.clientBilledThroughMonth + 1;
  if (next > l.clientTermMonths) return null;
  return { month: next, date: l.startDate ? clientMonthAnchor(l.startDate, next) : null };
}

export function vehicleLabel(l: Pick<Lease, "make" | "model" | "year" | "plate">): string {
  const name = [l.year, l.make, l.model].filter(Boolean).join(" ").trim();
  return [name || "Vehicle", l.plate ? `(${l.plate})` : ""].filter(Boolean).join(" ");
}

/* ───────────── Lease suppliers (lease-in partners) ───────────── */

export async function leaseSupplierList(includeInactive = false) {
  return db.select().from(schema.leaseSuppliers)
    .where(includeInactive ? sql`true` : eq(schema.leaseSuppliers.active, true))
    .orderBy(asc(schema.leaseSuppliers.name));
}

export async function createLeaseSupplier(input: { name: string; contact?: string | null; phone?: string | null; notes?: string | null }, actorId: string) {
  if (!input.name.trim()) throw new Error("Name the lease partner");
  const [row] = await db.insert(schema.leaseSuppliers).values({
    name: input.name.trim(), contact: input.contact?.trim() || null, phone: input.phone?.trim() || null, notes: input.notes?.trim() || null, createdBy: actorId,
  }).returning();
  await audit(db, { actorId, action: "lease.supplier_added", entityType: "lease_supplier", entityId: row.id, entityRef: row.name, summary: `Added lease partner ${row.name}` });
  return row.id;
}

export async function updateLeaseSupplier(id: string, input: { name?: string; contact?: string | null; phone?: string | null; notes?: string | null; active?: boolean }, actorId: string) {
  if (!isUuid(id)) throw new Error("Partner not found");
  await db.update(schema.leaseSuppliers).set({
    ...(input.name !== undefined ? { name: input.name.trim() } : {}),
    ...(input.contact !== undefined ? { contact: input.contact?.trim() || null } : {}),
    ...(input.phone !== undefined ? { phone: input.phone?.trim() || null } : {}),
    ...(input.notes !== undefined ? { notes: input.notes?.trim() || null } : {}),
    ...(input.active !== undefined ? { active: input.active } : {}),
  }).where(eq(schema.leaseSuppliers.id, id));
  await audit(db, { actorId, action: "lease.supplier_updated", entityType: "lease_supplier", entityId: id, entityRef: input.name ?? id, summary: `Edited lease partner` });
}

/* ───────────── Leases ───────────── */

export type LeaseInput = {
  supplierId: string | null; clientId: string | null; vehicleId: string | null; portalRequestId: string | null;
  make: string | null; model: string | null; year: number | null; color: string | null;
  plate: string | null; istimara: string | null; istimaraExpiry: string | null; vin: string | null;
  insuranceCompany: string | null; insurancePolicyNo: string | null; insuranceExpiry: string | null;
  driverName: string | null; driverPhone: string | null; driverIdNo: string | null;
  supplierMonthly: number; termMonths: number; startDate: string | null; endDate: string | null; supplierBillDay: number;
  clientMonthly: number; clientTermMonths: number; clientBillOffsetDays: number; autoBill: boolean;
  status: string; note: string | null;
};

const optId = (id: string | null) => (id && isUuid(id) ? id : null);
const cleanStatus = (s: string) => ((LEASE_STATUSES as readonly string[]).includes(s) ? s : "active");

export async function createLease(input: LeaseInput, actorId: string) {
  const ref: string = await db.transaction(async (tx) => {
    const r = await nextRef(tx, "LSE");
    const [row] = await tx.insert(schema.leases).values({
      ref: r, status: cleanStatus(input.status),
      supplierId: optId(input.supplierId), clientId: optId(input.clientId), vehicleId: optId(input.vehicleId), portalRequestId: optId(input.portalRequestId),
      make: input.make?.trim() || null, model: input.model?.trim() || null, year: input.year || null, color: input.color?.trim() || null,
      plate: input.plate?.trim() || null, istimara: input.istimara?.trim() || null, istimaraExpiry: input.istimaraExpiry || null, vin: input.vin?.trim() || null,
      insuranceCompany: input.insuranceCompany?.trim() || null, insurancePolicyNo: input.insurancePolicyNo?.trim() || null, insuranceExpiry: input.insuranceExpiry || null,
      driverName: input.driverName?.trim() || null, driverPhone: input.driverPhone?.trim() || null, driverIdNo: input.driverIdNo?.trim() || null,
      supplierMonthly: input.supplierMonthly, termMonths: Math.max(1, input.termMonths), startDate: input.startDate || null, endDate: input.endDate || null,
      supplierBillDay: Math.min(28, Math.max(1, input.supplierBillDay || 1)),
      clientMonthly: input.clientMonthly, clientTermMonths: Math.max(1, input.clientTermMonths), clientBillOffsetDays: Math.max(0, input.clientBillOffsetDays), autoBill: input.autoBill,
      note: input.note?.trim() || null, createdBy: actorId,
    }).returning();
    // Seed the fleet register from the initial fields: the first vehicle (primary) and, if given, the first driver (primary).
    const from = input.startDate || null;
    if (input.plate?.trim() || input.make?.trim() || input.istimara?.trim()) {
      await tx.insert(schema.leaseVehicles).values({
        leaseId: row.id, role: "primary", make: row.make, model: row.model, year: row.year, color: row.color,
        plate: row.plate, istimara: row.istimara, istimaraExpiry: row.istimaraExpiry, vin: row.vin,
        insuranceCompany: row.insuranceCompany, insurancePolicyNo: row.insurancePolicyNo, insuranceExpiry: row.insuranceExpiry,
        assignedFrom: from, createdBy: actorId,
      });
    }
    if (input.driverName?.trim()) {
      await tx.insert(schema.leaseDrivers).values({ leaseId: row.id, name: input.driverName.trim(), phone: row.driverPhone, idNo: row.driverIdNo, assignedFrom: from, isPrimary: true, createdBy: actorId });
    }
    await audit(tx, { actorId, action: "lease.created", entityType: "lease", entityId: row.id, entityRef: r, summary: `Opened lease ${r} · ${vehicleLabel(row)}` });
    return r;
  });
  const [row] = await db.select({ id: schema.leases.id }).from(schema.leases).where(eq(schema.leases.ref, ref));
  return row.id;
}

export async function updateLease(id: string, input: LeaseInput, actorId: string) {
  if (!isUuid(id)) throw new Error("Lease not found");
  await db.transaction(async (tx) => {
    // The car, drivers and insurance are managed in the fleet register (not here), so edit only the commercial
    // terms, links, status and notes — never the vehicle/driver/insurance mirror.
    await tx.update(schema.leases).set({
      status: cleanStatus(input.status),
      supplierId: optId(input.supplierId), clientId: optId(input.clientId), vehicleId: optId(input.vehicleId), portalRequestId: optId(input.portalRequestId),
      supplierMonthly: input.supplierMonthly, termMonths: Math.max(1, input.termMonths), startDate: input.startDate || null, endDate: input.endDate || null,
      supplierBillDay: Math.min(28, Math.max(1, input.supplierBillDay || 1)),
      clientMonthly: input.clientMonthly, clientTermMonths: Math.max(1, input.clientTermMonths), clientBillOffsetDays: Math.max(0, input.clientBillOffsetDays), autoBill: input.autoBill,
      note: input.note?.trim() || null, updatedAt: new Date(),
    }).where(eq(schema.leases.id, id));
    await audit(tx, { actorId, action: "lease.updated", entityType: "lease", entityId: id, entityRef: id, summary: `Edited lease` });
  });
}

/** List view: each lease with supplier/client names and its next supplier-payment due date. */
export async function listLeases(filter: { status?: string; clientId?: string; supplierId?: string } = {}) {
  const where = [sql`true`];
  if (filter.status && (LEASE_STATUSES as readonly string[]).includes(filter.status)) where.push(eq(schema.leases.status, filter.status));
  if (filter.clientId && isUuid(filter.clientId)) where.push(eq(schema.leases.clientId, filter.clientId));
  if (filter.supplierId && isUuid(filter.supplierId)) where.push(eq(schema.leases.supplierId, filter.supplierId));
  const rows = await db.select({ l: schema.leases, supplier: schema.leaseSuppliers.name, client: schema.clients.name })
    .from(schema.leases)
    .leftJoin(schema.leaseSuppliers, eq(schema.leaseSuppliers.id, schema.leases.supplierId))
    .leftJoin(schema.clients, eq(schema.clients.id, schema.leases.clientId))
    .where(and(...where)).orderBy(desc(schema.leases.createdAt));
  const today = riyadhDate();
  return rows.map(({ l, supplier, client }) => {
    const due = nextSupplierDue(l);
    return {
      ...l, supplierName: supplier, clientName: client,
      nextDue: due, overdue: !!(due?.date && due.date < today),
      istimaraSoon: !!(l.istimaraExpiry && l.istimaraExpiry <= addDays(today, 30)),
    };
  });
}

export async function getLease(id: string) {
  if (!isUuid(id)) return null;
  const [row] = await db.select({ l: schema.leases, supplier: schema.leaseSuppliers.name, client: schema.clients.name })
    .from(schema.leases)
    .leftJoin(schema.leaseSuppliers, eq(schema.leaseSuppliers.id, schema.leases.supplierId))
    .leftJoin(schema.clients, eq(schema.clients.id, schema.leases.clientId))
    .where(eq(schema.leases.id, id));
  if (!row) return null;
  const [payments, events, files, accNames, invoices, drivers, vehicles] = await Promise.all([
    db.select({ p: schema.leasePayments, by: schema.users.name }).from(schema.leasePayments).leftJoin(schema.users, eq(schema.users.id, schema.leasePayments.paidBy))
      .where(eq(schema.leasePayments.leaseId, id)).orderBy(desc(schema.leasePayments.createdAt)),
    db.select().from(schema.leaseEvents).where(eq(schema.leaseEvents.leaseId, id)).orderBy(desc(schema.leaseEvents.eventDate)),
    db.select({ id: schema.attachments.id, filename: schema.attachments.filename, mime: schema.attachments.mime, size: schema.attachments.size, createdAt: schema.attachments.createdAt })
      .from(schema.attachments).where(and(eq(schema.attachments.entityType, "lease"), eq(schema.attachments.entityId, id))).orderBy(desc(schema.attachments.createdAt)),
    accountNames(),
    db.execute<{ id: string; ref: string; description: string | null; sell_price: number; paid: number; due_date: string | null; status: string; business_date: string }>(sql`
      SELECT b.id, b.ref, b.description, b.sell_price::bigint AS sell_price, coalesce(p.paid,0)::bigint AS paid, b.due_date, b.status, b.business_date
      FROM bookings b LEFT JOIN (SELECT booking_id, SUM(amount) AS paid FROM payments GROUP BY booking_id) p ON p.booking_id = b.id
      WHERE b.lease_id = ${id} ORDER BY b.created_at DESC`),
    db.select().from(schema.leaseDrivers).where(eq(schema.leaseDrivers.leaseId, id))
      .orderBy(desc(schema.leaseDrivers.isPrimary), sql`${schema.leaseDrivers.assignedTo} IS NULL DESC`, desc(schema.leaseDrivers.createdAt)),
    db.select().from(schema.leaseVehicles).where(eq(schema.leaseVehicles.leaseId, id))
      .orderBy(sql`${schema.leaseVehicles.assignedTo} IS NULL DESC`, sql`${schema.leaseVehicles.assignedFrom} DESC NULLS LAST`, desc(schema.leaseVehicles.createdAt)),
  ]);
  // Group split payment lines of one payment together for display.
  const groups = new Map<string, { key: string; date: string | null; months: number; kind: string; total: number; accounts: string[]; by: string | null }>();
  let depositHeld = 0;
  for (const { p, by } of payments) {
    if (p.kind === "deposit") depositHeld += p.amount; else if (p.kind === "refund") depositHeld -= p.amount;
    const key = p.groupId ?? p.id;
    const g = groups.get(key) ?? { key, date: p.paidDate, months: p.months, kind: p.kind, total: 0, accounts: [], by: by ?? null };
    g.total += p.amount; if (p.account && !g.accounts.includes(p.account)) g.accounts.push(p.account);
    groups.set(key, g);
  }
  depositHeld = Math.max(0, depositHeld);
  const today = riyadhDate();
  const inv = invoices.map((b) => ({ ...b, sell_price: Number(b.sell_price), paid: Number(b.paid), owed: Number(b.sell_price) - Number(b.paid), overdue: !!(b.due_date && b.due_date < today && Number(b.sell_price) > Number(b.paid) && b.status !== "void" && b.status !== "refunded") }));
  const billedTotal = inv.reduce((a, b) => a + (b.status === "void" ? 0 : b.sell_price), 0);
  const collectedTotal = inv.reduce((a, b) => a + (b.status === "void" ? 0 : b.paid), 0);
  const soon = addDays(today, 30);
  const currentVehicle = vehicles.find((v) => v.assignedTo === null) ?? null;
  const activeDrivers = drivers.filter((d) => d.assignedTo === null);
  return {
    ...row.l, supplierName: row.supplier, clientName: row.client, events, files, accNames, nextDue: nextSupplierDue(row.l),
    nextClientBill: nextClientDue(row.l), clientDueMonths: clientMonthsDue(row.l, today),
    paymentGroups: [...groups.values()], invoices: inv, billedTotal, collectedTotal, outstandingTotal: billedTotal - collectedTotal,
    drivers, vehicles, currentVehicle, activeDrivers, today, docSoon: soon, depositHeld,
  };
}

/* ───────────── Money out: supplier payments & vendor costs ───────────── */

/** Post a bank outflow (direction out, kind lease) and return its id. Debits the chosen bank; shows in movements. */
async function postBankOut(tx: Tx, account: string, amount: number, kind: string, note: string, date: string, actorId: string): Promise<string> {
  const [row] = await tx.insert(schema.bankTransactions).values({ account, direction: "out", kind, amount, note, txnDate: date, recordedBy: actorId }).returning({ id: schema.bankTransactions.id });
  return row.id;
}

/** Post a bank inflow (money back from the partner). Credits the chosen bank; shows in movements. */
async function postBankIn(tx: Tx, account: string, amount: number, kind: string, note: string, date: string, actorId: string): Promise<string> {
  const [row] = await tx.insert(schema.bankTransactions).values({ account, direction: "in", kind, amount, note, txnDate: date, recordedBy: actorId }).returning({ id: schema.bankTransactions.id });
  return row.id;
}

export const PAYMENT_KINDS = ["rent", "deposit", "penalty", "other"] as const;
const KIND_LABEL: Record<string, string> = { rent: "rent", deposit: "deposit", penalty: "penalty", other: "payment", refund: "refund" };
export type PaySource = { account: string; amount: number };

/**
 * Record a payment to the lease partner, split across one or more bank accounts. `kind` is rent (the default —
 * advances the paid-through schedule by `months`), or a deposit / penalty / other that does NOT consume the term.
 * `paidBy` records who physically made the payment.
 */
export async function paySupplier(leaseId: string, input: { kind?: string; months: number; sources: PaySource[]; paidBy?: string | null; date: string; reference?: string | null; note?: string | null }, actorId: string) {
  if (!isUuid(leaseId)) throw new Error("Lease not found");
  const kind = (PAYMENT_KINDS as readonly string[]).includes(input.kind ?? "rent") ? (input.kind ?? "rent") : "rent";
  const sources = input.sources.filter((s) => s.amount > 0);
  if (!sources.length) throw new Error("Enter the amount paid");
  for (const s of sources) if (!(await isValidAccount(s.account))) throw new Error("Choose which bank each payment came from");
  const months = kind === "rent" ? Math.max(1, Math.floor(input.months || 1)) : 0;
  const total = sources.reduce((a, s) => a + s.amount, 0);
  const paidBy = input.paidBy && isUuid(input.paidBy) ? input.paidBy : null;
  await db.transaction(async (tx) => {
    const [l] = await tx.select().from(schema.leases).where(eq(schema.leases.id, leaseId)).for("update");
    if (!l) throw new Error("Lease not found");
    const names = await accountNames();
    const groupId = randomUUID();
    const label = KIND_LABEL[kind] ?? kind;
    const parts: string[] = [];
    for (const s of sources) {
      const note = kind === "rent" ? `Lease ${l.ref} · supplier ${months > 1 ? `${months} months` : "1 month"}` : `Lease ${l.ref} · ${label}`;
      const txnId = await postBankOut(tx, s.account, s.amount, "lease", `${note}${input.reference ? ` · ${input.reference}` : ""}`, input.date, actorId);
      await tx.insert(schema.leasePayments).values({ leaseId, kind, months, amount: s.amount, paidDate: input.date, account: s.account, reference: input.reference ?? null, bankTxnId: txnId, status: "paid", paidBy, groupId, recordedBy: actorId, note: input.note ?? null });
      parts.push(`${sar(s.amount)} ${names[s.account] ?? s.account}`);
    }
    if (months > 0) await tx.update(schema.leases).set({ supplierPaidThroughMonth: l.supplierPaidThroughMonth + months, updatedAt: new Date() }).where(eq(schema.leases.id, leaseId));
    const byName = paidBy ? (await tx.select({ name: schema.users.name }).from(schema.users).where(eq(schema.users.id, paidBy)))[0]?.name : null;
    await audit(tx, { actorId, action: "lease.supplier_paid", entityType: "lease", entityId: leaseId, entityRef: l.ref,
      summary: `Paid SAR ${sar(total)} to the lease partner for ${l.ref} (${kind === "rent" ? `${months} month${months > 1 ? "s" : ""}` : label}): ${parts.join(" + ")}${byName ? ` · by ${byName}` : ""}` });
  });
}

/** Record money BACK from the lease partner (deposit returned, overpayment). Credits the chosen bank. */
export async function recordPartnerRefund(leaseId: string, input: { amount: number; account: string; date: string; reference?: string | null; note?: string | null }, actorId: string) {
  if (!isUuid(leaseId)) throw new Error("Lease not found");
  if (input.amount <= 0) throw new Error("Enter the refund amount");
  if (!(await isValidAccount(input.account))) throw new Error("Choose which bank received the refund");
  await db.transaction(async (tx) => {
    const [l] = await tx.select({ ref: schema.leases.ref }).from(schema.leases).where(eq(schema.leases.id, leaseId));
    if (!l) throw new Error("Lease not found");
    const txnId = await postBankIn(tx, input.account, input.amount, "lease_refund", `Lease ${l.ref} · partner refund${input.reference ? ` · ${input.reference}` : ""}`, input.date, actorId);
    await tx.insert(schema.leasePayments).values({ leaseId, kind: "refund", months: 0, amount: input.amount, paidDate: input.date, account: input.account, reference: input.reference ?? null, bankTxnId: txnId, status: "paid", recordedBy: actorId, note: input.note ?? null });
    const names = await accountNames();
    await audit(tx, { actorId, action: "lease.partner_refund", entityType: "lease", entityId: leaseId, entityRef: l.ref, summary: `Partner refunded SAR ${sar(input.amount)} on ${l.ref} into ${names[input.account] ?? input.account}` });
  });
}

/**
 * End or terminate a lease: set the status and return date, stop auto-billing, close the current car and all
 * active drivers, and optionally refund the deposit still held back to a bank.
 */
export async function endLease(leaseId: string, input: { status: string; returnDate: string; refundDeposit: boolean; refundAccount?: string | null; refundAmount?: number | null; note?: string | null }, actorId: string) {
  if (!isUuid(leaseId)) throw new Error("Lease not found");
  const status = input.status === "terminated" ? "terminated" : "ended";
  await db.transaction(async (tx) => {
    const [l] = await tx.select().from(schema.leases).where(eq(schema.leases.id, leaseId)).for("update");
    if (!l) throw new Error("Lease not found");
    const held = await depositHeldFor(tx, leaseId);
    if (input.refundDeposit) {
      const amount = Math.min(input.refundAmount && input.refundAmount > 0 ? input.refundAmount : held, held);
      if (amount > 0) {
        if (!(await isValidAccount(input.refundAccount ?? ""))) throw new Error("Choose which bank the deposit refund goes to");
        const txnId = await postBankIn(tx, input.refundAccount!, amount, "lease_refund", `Lease ${l.ref} · deposit returned`, input.returnDate, actorId);
        await tx.insert(schema.leasePayments).values({ leaseId, kind: "refund", months: 0, amount, paidDate: input.returnDate, account: input.refundAccount!, bankTxnId: txnId, status: "paid", recordedBy: actorId, note: "deposit returned on end of lease" });
      }
    }
    await tx.update(schema.leaseVehicles).set({ assignedTo: input.returnDate }).where(and(eq(schema.leaseVehicles.leaseId, leaseId), sql`${schema.leaseVehicles.assignedTo} IS NULL`));
    await tx.update(schema.leaseDrivers).set({ assignedTo: input.returnDate }).where(and(eq(schema.leaseDrivers.leaseId, leaseId), sql`${schema.leaseDrivers.assignedTo} IS NULL`));
    await tx.update(schema.leases).set({ status, endDate: input.returnDate, autoBill: false, note: input.note?.trim() ? input.note.trim() : l.note, updatedAt: new Date() }).where(eq(schema.leases.id, leaseId));
    await audit(tx, { actorId, action: "lease.ended", entityType: "lease", entityId: leaseId, entityRef: l.ref, summary: `${status === "terminated" ? "Terminated" : "Ended"} lease ${l.ref} on ${input.returnDate}${input.refundDeposit && held > 0 ? ` · deposit ${sar(held)} returned` : ""}` });
  });
}

/** Net deposit still held with the partner = deposits paid − refunds received. */
async function depositHeldFor(q: Tx | typeof db, leaseId: string): Promise<number> {
  const [r] = await q.execute<{ held: number }>(sql`
    SELECT coalesce(SUM(CASE WHEN kind='deposit' THEN amount WHEN kind='refund' THEN -amount ELSE 0 END),0)::bigint AS held
    FROM lease_payments WHERE lease_id = ${leaseId}`);
  return Math.max(0, Number(r?.held ?? 0));
}

/* ───────────── Client billing (raise a sale) ───────────── */

type ClientRow = typeof schema.clients.$inferSelect;

/**
 * Raise ONE client month for an already-locked lease row `l`, advancing its billed-through counter both in the
 * database and on the passed-in object (so a caller can loop to catch up several months). Returns the sale ref.
 */
async function raiseClientMonth(tx: Tx, l: Lease, client: ClientRow, rate: number, closeHour: number, actorId: string): Promise<{ ref: string; approvalRef: string | null }> {
  const month = l.clientBilledThroughMonth + 1;
  const vat = Math.round(l.clientMonthly * 0.15);
  const sellPrice = l.clientMonthly + vat;
  const netCost = l.supplierMonthly + Math.round(l.supplierMonthly * 0.15);
  const bdate = businessDate(new Date(), closeHour);
  const exposure = await clientExposure(tx, client.id);
  const needsCredit = client.type !== "contracted" || exposure + sellPrice > client.creditLimit;
  const ref = await nextRef(tx, "S", 10000);
  const [b] = await tx.insert(schema.bookings).values({
    ref, channel: "corporate", account: null, serviceType: "transport", clientId: client.id,
    passengers: client.name, paxCount: 1, travellers: [],
    description: `Lease ${l.ref} · month ${month} of ${l.clientTermMonths} · ${vehicleLabel(l)}`.slice(0, 200),
    supplier: l.supplierId ? "lease partner" : null, supplierReviewed: true, supplierPaid: true, commissionBps: rate,
    netCost, sellPrice, vatAmount: vat, status: needsCredit ? "awaiting_credit" : "pending_issue",
    onCredit: true, dueDate: addDays(bdate, l.clientBillOffsetDays || client.paymentTermsDays || 30), businessDate: bdate, preparedBy: actorId, leaseId: l.id,
  }).returning();
  await tx.update(schema.leases).set({ clientBilledThroughMonth: month, updatedAt: new Date() }).where(eq(schema.leases.id, l.id));
  l.clientBilledThroughMonth = month; // keep the in-memory row in step for a catch-up loop
  await audit(tx, { actorId, action: "booking.created", entityType: "booking", entityId: b.id, entityRef: ref,
    summary: `Billed lease ${l.ref} month ${month}/${l.clientTermMonths} as ${ref} · sell ${sar(sellPrice)} incl. VAT` });
  let approvalRef: string | null = null;
  if (needsCredit) {
    const reason = client.type === "contracted"
      ? `Over contract limit: exposure ${sar(exposure)} + ${sar(sellPrice)} > limit ${sar(client.creditLimit)}`
      : `Lease billed on credit for a client without a contract`;
    const req = await createApproval(tx, { kind: "credit", entityType: "booking", entityId: b.id, title: `Credit for ${client.name} · ${ref}`, amount: sellPrice, routeAmount: exposure + sellPrice, reason, requestedBy: actorId });
    await tx.update(schema.bookings).set({ creditApprovalId: req.id }).where(eq(schema.bookings.id, b.id));
    approvalRef = req.ref;
  }
  return { ref, approvalRef };
}

/** Raise the next month of the lease to the client as a corporate sale, through the usual credit rules. */
export async function billClientMonth(leaseId: string, actorId: string) {
  if (!isUuid(leaseId)) throw new Error("Lease not found");
  return db.transaction(async (tx) => {
    const [l] = await tx.select().from(schema.leases).where(eq(schema.leases.id, leaseId)).for("update");
    if (!l) throw new Error("Lease not found");
    if (!l.clientId) throw new Error("Assign a client to this lease before billing");
    if (l.clientMonthly <= 0) throw new Error("Set the client's monthly price first");
    if (l.clientBilledThroughMonth >= l.clientTermMonths) throw new Error("Every month of this lease is already billed to the client");
    const [client] = await tx.select().from(schema.clients).where(eq(schema.clients.id, l.clientId)).for("update");
    const s = await getSettings(tx);
    const [{ rate }] = await tx.select({ rate: schema.users.commissionBps }).from(schema.users).where(eq(schema.users.id, actorId));
    return raiseClientMonth(tx, l, client, rate, s.closeHour, actorId);
  });
}

/**
 * Unattended monthly billing: for every active lease whose auto-bill is on, raise each client month that has
 * fallen due but isn't billed yet (catching up if several are owed). Attributed to the lease's creator unless an
 * actor is given. Honours the global `autoBillLeases` setting. Each lease bills in its own transaction, so one
 * bad lease never blocks the rest. Returns the sale refs raised.
 */
export async function billDueClientMonths(opts: { actorId?: string | null } = {}): Promise<{ billed: number; refs: string[]; leases: number }> {
  const s0 = await getSettings(db);
  if (!s0.autoBillLeases) return { billed: 0, refs: [], leases: 0 };
  const today = riyadhDate();
  const candidates = await db.select({ id: schema.leases.id }).from(schema.leases).where(and(
    eq(schema.leases.status, "active"), eq(schema.leases.autoBill, true),
    sql`${schema.leases.clientId} IS NOT NULL`, sql`${schema.leases.clientMonthly} > 0`,
    sql`${schema.leases.startDate} IS NOT NULL`, sql`${schema.leases.clientBilledThroughMonth} < ${schema.leases.clientTermMonths}`,
  ));
  const refs: string[] = [];
  let leasesBilled = 0;
  for (const c of candidates) {
    try {
      const raised = await db.transaction(async (tx) => {
        const [l] = await tx.select().from(schema.leases).where(eq(schema.leases.id, c.id)).for("update");
        if (!l || l.status !== "active" || !l.autoBill || !l.clientId || l.clientMonthly <= 0 || !l.startDate) return 0;
        const actor = opts.actorId && isUuid(opts.actorId) ? opts.actorId : l.createdBy;
        if (!actor) return 0; // no one to attribute the sale to — leave it for a manual bill
        const [client] = await tx.select().from(schema.clients).where(eq(schema.clients.id, l.clientId)).for("update");
        if (!client) return 0;
        const s = await getSettings(tx);
        const [u] = await tx.select({ rate: schema.users.commissionBps }).from(schema.users).where(eq(schema.users.id, actor));
        if (!u) return 0;
        let n = 0;
        while (l.clientBilledThroughMonth < l.clientTermMonths && clientMonthAnchor(l.startDate, l.clientBilledThroughMonth + 1) <= today && n < 240) {
          const r = await raiseClientMonth(tx, l, client, u.rate, s.closeHour, actor);
          refs.push(r.ref); n++;
        }
        return n;
      });
      if (raised > 0) leasesBilled++;
    } catch { /* skip this lease; the next run retries it */ }
  }
  return { billed: refs.length, refs, leases: leasesBilled };
}

/* ───────────── Incidents (tickets, repairs, maintenance) ───────────── */

export type EventInput = {
  type: string; eventDate: string; description: string; ticketNo: string | null; included: boolean;
  supplierCost: number; supplierPaid: boolean; supplierAccount: string | null;
  clientCharge: number; note: string | null; leaseDriverId: string | null; leaseVehicleId: string | null;
};

/**
 * Record an incident. If we paid a vendor (supplierPaid), post a bank outflow. If we charge the client
 * (clientCharge > 0), raise a transport sale so it lands in receivables. Both are optional and independent.
 */
export async function recordEvent(leaseId: string, input: EventInput, actorId: string) {
  if (!isUuid(leaseId)) throw new Error("Lease not found");
  if (!input.description.trim()) throw new Error("Describe what happened");
  if (!(EVENT_TYPES as readonly string[]).includes(input.type)) throw new Error("Choose the incident type");
  if (input.supplierPaid && input.supplierCost > 0 && !(await isValidAccount(input.supplierAccount ?? ""))) throw new Error("Choose which bank paid the vendor");
  return db.transaction(async (tx) => {
    const [l] = await tx.select().from(schema.leases).where(eq(schema.leases.id, leaseId)).for("update");
    if (!l) throw new Error("Lease not found");
    let supplierBankTxnId: string | null = null;
    if (input.supplierPaid && input.supplierCost > 0) {
      supplierBankTxnId = await postBankOut(tx, input.supplierAccount!, input.supplierCost, "lease_cost", `Lease ${l.ref} · ${input.type} · ${input.description.slice(0, 60)}`, input.eventDate, actorId);
    }
    let clientBookingId: string | null = null;
    if (input.clientCharge > 0) {
      if (!l.clientId) throw new Error("Assign a client before charging them for an incident");
      const [client] = await tx.select().from(schema.clients).where(eq(schema.clients.id, l.clientId));
      const [{ rate }] = await tx.select({ rate: schema.users.commissionBps }).from(schema.users).where(eq(schema.users.id, actorId));
      const bdate = businessDate(new Date(), (await getSettings(tx)).closeHour);
      const ref = await nextRef(tx, "S", 10000);
      const [b] = await tx.insert(schema.bookings).values({
        ref, channel: "corporate", account: null, serviceType: "transport", clientId: client.id, passengers: client.name, paxCount: 1, travellers: [],
        description: `Lease ${l.ref} · ${input.type.replace("_", " ")} · ${input.description}`.slice(0, 200),
        supplier: "lease partner", supplierReviewed: true, supplierPaid: true, commissionBps: rate,
        netCost: input.included ? 0 : input.supplierCost, sellPrice: input.clientCharge, status: "pending_issue",
        onCredit: true, dueDate: addDays(bdate, l.clientBillOffsetDays || client.paymentTermsDays || 30), businessDate: bdate, preparedBy: actorId, leaseId,
      }).returning();
      clientBookingId = b.id;
      await audit(tx, { actorId, action: "booking.created", entityType: "booking", entityId: b.id, entityRef: ref, summary: `Charged lease ${l.ref} ${input.type.replace("_", " ")} to ${client.name} as ${ref} · ${sar(input.clientCharge)}` });
    }
    const [ev] = await tx.insert(schema.leaseEvents).values({
      leaseId, type: input.type, eventDate: input.eventDate, description: input.description.trim(), ticketNo: input.ticketNo?.trim() || null,
      included: input.included, supplierCost: input.supplierCost, supplierPaid: input.supplierPaid && input.supplierCost > 0,
      supplierAccount: supplierBankTxnId ? input.supplierAccount : null, supplierBankTxnId,
      clientCharge: input.clientCharge, clientBookingId,
      leaseDriverId: input.leaseDriverId && isUuid(input.leaseDriverId) ? input.leaseDriverId : null,
      leaseVehicleId: input.leaseVehicleId && isUuid(input.leaseVehicleId) ? input.leaseVehicleId : null,
      recordedBy: actorId, note: input.note?.trim() || null,
    }).returning();
    await audit(tx, { actorId, action: "lease.event_added", entityType: "lease", entityId: leaseId, entityRef: l.ref,
      summary: `${input.type.replace("_", " ")} on ${l.ref}: ${input.description.slice(0, 80)}${input.clientCharge > 0 ? ` · charged ${sar(input.clientCharge)}` : input.included ? " · included" : ""}` });
    return ev.id;
  });
}

/** Active staff for the "who paid" picker. */
export async function leaseStaff() {
  return db.select({ id: schema.users.id, name: schema.users.name }).from(schema.users)
    .where(and(eq(schema.users.active, true), sql`${schema.users.clientId} IS NULL`)).orderBy(asc(schema.users.name));
}

/* ───────────── Fleet register: drivers ───────────── */

/** Copy the current primary (or, failing that, any active) driver's details onto the lease for the list view. */
async function mirrorPrimaryDriver(tx: Tx, leaseId: string) {
  const rows = await tx.select().from(schema.leaseDrivers)
    .where(and(eq(schema.leaseDrivers.leaseId, leaseId), sql`${schema.leaseDrivers.assignedTo} IS NULL`))
    .orderBy(desc(schema.leaseDrivers.isPrimary), desc(schema.leaseDrivers.createdAt));
  const d = rows[0] ?? null;
  await tx.update(schema.leases).set({ driverName: d?.name ?? null, driverPhone: d?.phone ?? null, driverIdNo: d?.idNo ?? null, updatedAt: new Date() }).where(eq(schema.leases.id, leaseId));
}

export type DriverInput = { name: string; phone: string | null; idNo: string | null; idExpiry: string | null; licenseNo: string | null; licenseExpiry: string | null; assignedFrom: string | null; isPrimary: boolean; note: string | null };

/** Add a driver to a lease. Several can be active at once; the primary one is mirrored onto the lease. */
export async function addDriver(leaseId: string, input: DriverInput, actorId: string) {
  if (!isUuid(leaseId)) throw new Error("Lease not found");
  if (!input.name.trim()) throw new Error("Name the driver");
  await db.transaction(async (tx) => {
    const [l] = await tx.select({ ref: schema.leases.ref }).from(schema.leases).where(eq(schema.leases.id, leaseId));
    if (!l) throw new Error("Lease not found");
    const existing = await tx.select({ id: schema.leaseDrivers.id }).from(schema.leaseDrivers).where(eq(schema.leaseDrivers.leaseId, leaseId));
    const makePrimary = input.isPrimary || existing.length === 0;
    if (makePrimary) await tx.update(schema.leaseDrivers).set({ isPrimary: false }).where(eq(schema.leaseDrivers.leaseId, leaseId));
    await tx.insert(schema.leaseDrivers).values({
      leaseId, name: input.name.trim(), phone: input.phone?.trim() || null, idNo: input.idNo?.trim() || null, idExpiry: input.idExpiry || null,
      licenseNo: input.licenseNo?.trim() || null, licenseExpiry: input.licenseExpiry || null, assignedFrom: input.assignedFrom || null, isPrimary: makePrimary, note: input.note?.trim() || null, createdBy: actorId,
    });
    await mirrorPrimaryDriver(tx, leaseId);
    await audit(tx, { actorId, action: "lease.driver_added", entityType: "lease", entityId: leaseId, entityRef: l.ref, summary: `Assigned driver ${input.name.trim()} to ${l.ref}${makePrimary ? " (primary)" : ""}` });
  });
}

/** End a driver's assignment (they left this car). Promotes another active driver to primary if needed. */
export async function endDriver(driverId: string, actorId: string) {
  if (!isUuid(driverId)) throw new Error("Driver not found");
  await db.transaction(async (tx) => {
    const [d] = await tx.select().from(schema.leaseDrivers).where(eq(schema.leaseDrivers.id, driverId));
    if (!d) throw new Error("Driver not found");
    await tx.update(schema.leaseDrivers).set({ assignedTo: riyadhDate(), isPrimary: false }).where(eq(schema.leaseDrivers.id, driverId));
    if (d.isPrimary) {
      const [next] = await tx.select({ id: schema.leaseDrivers.id }).from(schema.leaseDrivers)
        .where(and(eq(schema.leaseDrivers.leaseId, d.leaseId), sql`${schema.leaseDrivers.assignedTo} IS NULL`)).orderBy(desc(schema.leaseDrivers.createdAt));
      if (next) await tx.update(schema.leaseDrivers).set({ isPrimary: true }).where(eq(schema.leaseDrivers.id, next.id));
    }
    await mirrorPrimaryDriver(tx, d.leaseId);
    await audit(tx, { actorId, action: "lease.driver_ended", entityType: "lease", entityId: d.leaseId, entityRef: d.name, summary: `Ended driver ${d.name}'s assignment` });
  });
}

/** Make a driver the primary one (mirrored onto the lease). */
export async function setPrimaryDriver(driverId: string, actorId: string) {
  if (!isUuid(driverId)) throw new Error("Driver not found");
  await db.transaction(async (tx) => {
    const [d] = await tx.select().from(schema.leaseDrivers).where(eq(schema.leaseDrivers.id, driverId));
    if (!d) throw new Error("Driver not found");
    await tx.update(schema.leaseDrivers).set({ isPrimary: false }).where(eq(schema.leaseDrivers.leaseId, d.leaseId));
    await tx.update(schema.leaseDrivers).set({ isPrimary: true, assignedTo: null }).where(eq(schema.leaseDrivers.id, driverId));
    await mirrorPrimaryDriver(tx, d.leaseId);
    await audit(tx, { actorId, action: "lease.driver_primary", entityType: "lease", entityId: d.leaseId, entityRef: d.name, summary: `Made ${d.name} the primary driver` });
  });
}

/* ───────────── Fleet register: vehicles (incl. substitutes & replacements) ───────────── */

/** Copy the current vehicle's details onto the lease for the list view. */
async function mirrorCurrentVehicle(tx: Tx, leaseId: string) {
  const [v] = await tx.select().from(schema.leaseVehicles)
    .where(and(eq(schema.leaseVehicles.leaseId, leaseId), sql`${schema.leaseVehicles.assignedTo} IS NULL`))
    .orderBy(sql`${schema.leaseVehicles.assignedFrom} DESC NULLS LAST`, desc(schema.leaseVehicles.createdAt));
  if (!v) return;
  await tx.update(schema.leases).set({
    make: v.make, model: v.model, year: v.year, color: v.color, plate: v.plate, istimara: v.istimara, istimaraExpiry: v.istimaraExpiry, vin: v.vin,
    insuranceCompany: v.insuranceCompany, insurancePolicyNo: v.insurancePolicyNo, insuranceExpiry: v.insuranceExpiry, updatedAt: new Date(),
  }).where(eq(schema.leases.id, leaseId));
}

export const VEHICLE_ROLES = ["primary", "substitute", "replacement"] as const;
export type VehicleInput = {
  role: string; make: string | null; model: string | null; year: number | null; color: string | null;
  plate: string | null; istimara: string | null; istimaraExpiry: string | null; vin: string | null;
  insuranceCompany: string | null; insurancePolicyNo: string | null; insuranceExpiry: string | null;
  assignedFrom: string | null; reason: string | null; note: string | null;
};

/**
 * Put a different car on a lease — a temporary **substitute** (e.g. while the original is in repair after an
 * accident), a permanent **replacement**, or a corrected **primary**. Ends the current car's period and makes this
 * one current, keeping the full timeline on record. The commercial terms and client are untouched.
 */
export async function changeVehicle(leaseId: string, input: VehicleInput, actorId: string) {
  if (!isUuid(leaseId)) throw new Error("Lease not found");
  const role = (VEHICLE_ROLES as readonly string[]).includes(input.role) ? input.role : "substitute";
  if (!(input.plate?.trim() || input.make?.trim() || input.istimara?.trim())) throw new Error("Enter at least the new car's plate or make");
  await db.transaction(async (tx) => {
    const [l] = await tx.select({ ref: schema.leases.ref }).from(schema.leases).where(eq(schema.leases.id, leaseId)).for("update");
    if (!l) throw new Error("Lease not found");
    const from = input.assignedFrom || riyadhDate();
    // End the car currently on the road.
    await tx.update(schema.leaseVehicles).set({ assignedTo: from }).where(and(eq(schema.leaseVehicles.leaseId, leaseId), sql`${schema.leaseVehicles.assignedTo} IS NULL`));
    await tx.insert(schema.leaseVehicles).values({
      leaseId, role, make: input.make?.trim() || null, model: input.model?.trim() || null, year: input.year || null, color: input.color?.trim() || null,
      plate: input.plate?.trim() || null, istimara: input.istimara?.trim() || null, istimaraExpiry: input.istimaraExpiry || null, vin: input.vin?.trim() || null,
      insuranceCompany: input.insuranceCompany?.trim() || null, insurancePolicyNo: input.insurancePolicyNo?.trim() || null, insuranceExpiry: input.insuranceExpiry || null,
      assignedFrom: from, reason: input.reason?.trim() || null, note: input.note?.trim() || null, createdBy: actorId,
    });
    await mirrorCurrentVehicle(tx, leaseId);
    await audit(tx, { actorId, action: "lease.vehicle_changed", entityType: "lease", entityId: leaseId, entityRef: l.ref,
      summary: `${role === "substitute" ? "Substitute" : role === "replacement" ? "Replacement" : "Vehicle"} on ${l.ref}: ${input.plate?.trim() || input.make?.trim()}${input.reason?.trim() ? ` · ${input.reason.trim()}` : ""}` });
  });
}

/** Reminders for the ops agent: supplier payments due/overdue, client months due but unbilled, and the current
 *  car's istimara/insurance and active drivers' licence/iqama expiring (so a substitute car is covered too). */
export async function leaseReminders(q: typeof db | Tx = db) {
  const today = riyadhDate();
  const soon7 = addDays(today, 7);
  const soon30 = addDays(today, 30);
  const active = await q.select({ l: schema.leases, supplier: schema.leaseSuppliers.name, client: schema.clients.name }).from(schema.leases)
    .leftJoin(schema.leaseSuppliers, eq(schema.leaseSuppliers.id, schema.leases.supplierId))
    .leftJoin(schema.clients, eq(schema.clients.id, schema.leases.clientId))
    .where(eq(schema.leases.status, "active"));
  const supplierDue: { id: string; ref: string; supplier: string | null; amount: number; date: string | null; overdue: boolean }[] = [];
  const clientDue: { id: string; ref: string; client: string | null; months: number; amount: number; date: string | null }[] = [];
  const ending: { id: string; ref: string; client: string | null; endDate: string; past: boolean }[] = [];
  for (const { l, supplier, client } of active) {
    const due = nextSupplierDue(l);
    if (due?.date && due.date <= soon7) supplierDue.push({ id: l.id, ref: l.ref, supplier, amount: l.supplierMonthly, date: due.date, overdue: due.date < today });
    const cDue = clientMonthsDue(l, today);
    if (cDue > 0) clientDue.push({ id: l.id, ref: l.ref, client, months: cDue, amount: l.clientMonthly * cDue, date: nextClientDue(l)?.date ?? null });
    // Nearing the end of its term — prompt a renewal. Use the explicit end date, else the start + term.
    const end = l.endDate || (l.startDate ? addMonthsIso(l.startDate, l.termMonths) : null);
    if (end && end <= soon30) ending.push({ id: l.id, ref: l.ref, client, endDate: end, past: end < today });
  }
  // Current car's documents on active leases.
  const veh = await q.execute<{ lease_id: string; ref: string; plate: string | null; istimara_expiry: string | null; insurance_expiry: string | null }>(sql`
    SELECT lv.lease_id, l.ref, lv.plate, lv.istimara_expiry::text, lv.insurance_expiry::text
    FROM lease_vehicles lv JOIN leases l ON l.id = lv.lease_id
    WHERE l.status = 'active' AND lv.assigned_to IS NULL
      AND ((lv.istimara_expiry IS NOT NULL AND lv.istimara_expiry <= ${soon30}) OR (lv.insurance_expiry IS NOT NULL AND lv.insurance_expiry <= ${soon30}))`);
  const istimara: { id: string; ref: string; plate: string | null; expiry: string; expired: boolean }[] = [];
  const insurance: { id: string; ref: string; plate: string | null; expiry: string; expired: boolean }[] = [];
  for (const v of veh) {
    if (v.istimara_expiry && v.istimara_expiry <= soon30) istimara.push({ id: v.lease_id, ref: v.ref, plate: v.plate, expiry: v.istimara_expiry, expired: v.istimara_expiry < today });
    if (v.insurance_expiry && v.insurance_expiry <= soon30) insurance.push({ id: v.lease_id, ref: v.ref, plate: v.plate, expiry: v.insurance_expiry, expired: v.insurance_expiry < today });
  }
  // Active drivers' documents on active leases.
  const drv = await q.execute<{ lease_id: string; ref: string; name: string; license_expiry: string | null; id_expiry: string | null }>(sql`
    SELECT ld.lease_id, l.ref, ld.name, ld.license_expiry::text, ld.id_expiry::text
    FROM lease_drivers ld JOIN leases l ON l.id = ld.lease_id
    WHERE l.status = 'active' AND ld.assigned_to IS NULL
      AND ((ld.license_expiry IS NOT NULL AND ld.license_expiry <= ${soon30}) OR (ld.id_expiry IS NOT NULL AND ld.id_expiry <= ${soon30}))`);
  const driverDoc: { id: string; ref: string; name: string; kind: "licence" | "iqama"; expiry: string; expired: boolean }[] = [];
  for (const d of drv) {
    if (d.license_expiry && d.license_expiry <= soon30) driverDoc.push({ id: d.lease_id, ref: d.ref, name: d.name, kind: "licence", expiry: d.license_expiry, expired: d.license_expiry < today });
    if (d.id_expiry && d.id_expiry <= soon30) driverDoc.push({ id: d.lease_id, ref: d.ref, name: d.name, kind: "iqama", expiry: d.id_expiry, expired: d.id_expiry < today });
  }
  return { supplierDue, clientDue, istimara, insurance, driverDoc, ending };
}

/** Clients + lease partners for the pickers. */
export async function leasePickers() {
  const [clients, suppliers] = await Promise.all([
    db.select({ id: schema.clients.id, name: schema.clients.name, type: schema.clients.type }).from(schema.clients).orderBy(asc(schema.clients.name)),
    leaseSupplierList(),
  ]);
  return { clients, suppliers };
}
