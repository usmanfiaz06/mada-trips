import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import { schema, type Tx } from "@/db";
import { audit } from "./audit";
import { sar } from "./money";
import type { Traveller } from "./services";

type Booking = typeof schema.bookings.$inferSelect;

/** The fields a manager may correct on an issued sale. Only keys present are changed. */
export type SaleEditPatch = {
  netCost?: number;
  sellPrice?: number;
  supplier?: string | null;
  pnr?: string | null;
  ticketNumbers?: string | null;
  travellers?: Traveller[];
  clientId?: string;
  serviceType?: string;
  description?: string | null;
  travelDate?: string | null;
  businessDate?: string;
  soldBy?: string;
  dueDate?: string | null;
  commissionBps?: number;
  viaBsp?: boolean;
  vatAmount?: number;
};

/** How much a patch moves the margin (sell − cost) versus the current booking — drives the approval route. */
export function marginDelta(b: Booking, patch: SaleEditPatch): number {
  const oldMargin = b.sellPrice - b.netCost;
  const newMargin = (patch.sellPrice ?? b.sellPrice) - (patch.netCost ?? b.netCost);
  return newMargin - oldMargin;
}

/** Total already received (cleared or not) on a booking — the selling price can never drop below this. */
export async function receivedOn(tx: Tx, bookingId: string): Promise<number> {
  const [r] = await tx.select({ total: sql<number>`coalesce(sum(${schema.payments.amount}),0)::bigint`.mapWith(Number) })
    .from(schema.payments).where(eq(schema.payments.bookingId, bookingId));
  return r?.total ?? 0;
}

/**
 * Validate a correction against the booking as it stands. Throws a human-readable error if it can't be applied.
 * Re-run at apply time (not only when proposing) so a change that became unsafe meanwhile is rejected.
 */
export async function assertCorrectable(tx: Tx, b: Booking, patch: SaleEditPatch) {
  if (b.status !== "issued") throw new Error("Only an issued sale can be corrected");
  // A sale already inside a signed Day-25 settlement shaped the partners' payout — changing it would rewrite
  // closed books. Record a correcting entry in the next cycle instead.
  if (b.recognizedCycleId) throw new Error("This sale is part of a signed Day-25 settlement and can't be edited. Make a correcting entry in the next cycle");
  const netCost = patch.netCost ?? b.netCost;
  const sellPrice = patch.sellPrice ?? b.sellPrice;
  // Net cost may be zero (a free/award ticket, or a service we provide ourselves — full margin). The selling
  // price still has to be above zero.
  if (netCost < 0) throw new Error("Net cost can't be negative");
  if (sellPrice <= 0) throw new Error("Selling price must be more than zero");
  const received = await receivedOn(tx, b.id);
  if (sellPrice < received) throw new Error(`SAR ${sar(received)} was already received. The selling price can't be lower than that`);
}

/**
 * A supplier payment records the exact cost being settled (its amount is captured from the booking's netCost
 * at payment time). The bank's cash balance sums those amounts, and a partner who fronted the cost is owed
 * that amount back — so when the cost is corrected the payment has to move with it, or the bank statement and
 * partner ledger stay on the stale figure. Keeps every downstream money flow in sync with the corrected cost.
 */
async function syncSupplierCost(tx: Tx, b: Booking, newCost: number, actorId: string | null) {
  // At most one live payment per booking (recordSupplierPayment blocks a second while one is open/settled).
  const [sp] = await tx.select().from(schema.supplierPayments)
    .where(and(eq(schema.supplierPayments.bookingId, b.id), inArray(schema.supplierPayments.status, ["settled", "pending_approval"])));
  if (!sp || sp.amount === newCost) return;
  const old = sp.amount;
  await tx.update(schema.supplierPayments).set({ amount: newCost }).where(eq(schema.supplierPayments.id, sp.id));
  // Partner-fronted cost already posted to that partner's ledger: move the ledger entry too.
  if (sp.source === "partner" && sp.status === "settled") {
    await tx.update(schema.ledgerEntries).set({ amount: newCost })
      .where(and(eq(schema.ledgerEntries.sourceType, "supplier"), eq(schema.ledgerEntries.sourceId, b.id), eq(schema.ledgerEntries.type, "expense")));
  }
  // Still waiting on the other directors: keep the amount they'll approve honest.
  if (sp.status === "pending_approval" && sp.approvalId) {
    await tx.update(schema.approvalRequests).set({ amount: newCost }).where(eq(schema.approvalRequests.id, sp.approvalId));
  }
  await audit(tx, { actorId, action: "supplier.adjusted", entityType: "booking", entityId: b.id, entityRef: b.ref,
    summary: `Supplier payment for ${b.ref} adjusted ${sar(old)}→${sar(newCost)} to match the corrected cost` });
}

/** Apply a validated correction to a booking and write an audit entry describing exactly what changed. */
export async function applySaleEdit(tx: Tx, b: Booking, patch: SaleEditPatch, actorId: string | null, via: "direct" | "approved") {
  const set: Partial<Booking> & { updatedAt: Date } = { updatedAt: new Date() };
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  const note: string[] = [];
  if (patch.netCost !== undefined && patch.netCost !== b.netCost) { set.netCost = patch.netCost; changes.netCost = { from: b.netCost, to: patch.netCost }; note.push(`cost ${sar(b.netCost)}→${sar(patch.netCost)}`); }
  if (patch.sellPrice !== undefined && patch.sellPrice !== b.sellPrice) { set.sellPrice = patch.sellPrice; changes.sellPrice = { from: b.sellPrice, to: patch.sellPrice }; note.push(`sell ${sar(b.sellPrice)}→${sar(patch.sellPrice)}`); }
  if (patch.supplier !== undefined && patch.supplier !== b.supplier) { set.supplier = patch.supplier; changes.supplier = { from: b.supplier, to: patch.supplier }; }
  if (patch.pnr !== undefined && patch.pnr !== b.pnr) { set.pnr = patch.pnr; changes.pnr = { from: b.pnr, to: patch.pnr }; }
  if (patch.ticketNumbers !== undefined && patch.ticketNumbers !== b.ticketNumbers) { set.ticketNumbers = patch.ticketNumbers; changes.ticketNumbers = { from: b.ticketNumbers, to: patch.ticketNumbers }; }
  if (patch.travellers !== undefined && JSON.stringify(patch.travellers) !== JSON.stringify(b.travellers)) {
    set.travellers = patch.travellers;
    set.passengers = patch.travellers.map((x) => x.name).filter(Boolean).join(", ").slice(0, 1000);
    set.paxCount = patch.travellers.length;
    changes.travellers = { from: b.passengers, to: set.passengers };
  }
  if (patch.serviceType !== undefined && patch.serviceType !== b.serviceType) { set.serviceType = patch.serviceType; changes.serviceType = { from: b.serviceType, to: patch.serviceType }; }
  if (patch.description !== undefined && patch.description !== b.description) { set.description = patch.description; changes.description = { from: b.description, to: patch.description }; }
  if (patch.travelDate !== undefined && patch.travelDate !== b.travelDate) { set.travelDate = patch.travelDate; changes.travelDate = { from: b.travelDate, to: patch.travelDate }; }
  if (patch.businessDate !== undefined && patch.businessDate !== b.businessDate) { set.businessDate = patch.businessDate; changes.businessDate = { from: b.businessDate, to: patch.businessDate }; }
  if (patch.soldBy !== undefined && patch.soldBy !== b.soldBy) { set.soldBy = patch.soldBy; changes.soldBy = { from: b.soldBy, to: patch.soldBy }; note.push("sold-by changed"); }
  if (patch.dueDate !== undefined && patch.dueDate !== b.dueDate) { set.dueDate = patch.dueDate; changes.dueDate = { from: b.dueDate, to: patch.dueDate }; note.push(`due ${b.dueDate ?? "—"}→${patch.dueDate ?? "—"}`); }
  if (patch.commissionBps !== undefined && patch.commissionBps !== b.commissionBps) { set.commissionBps = patch.commissionBps; changes.commissionBps = { from: b.commissionBps, to: patch.commissionBps }; note.push(`commission ${(b.commissionBps / 100).toFixed(2)}%→${(patch.commissionBps / 100).toFixed(2)}%`); }
  if (patch.vatAmount !== undefined && patch.vatAmount !== b.vatAmount) { set.vatAmount = patch.vatAmount; changes.vatAmount = { from: b.vatAmount, to: patch.vatAmount }; }
  if (patch.viaBsp !== undefined && patch.viaBsp !== b.viaBsp) {
    if (b.bspClosingId) throw new Error("This ticket is already in a BSP closing — remove it there before changing its BSP flag");
    set.viaBsp = patch.viaBsp; changes.viaBsp = { from: b.viaBsp, to: patch.viaBsp };
  }
  // Moving the sale to a different client also moves which channel (retail/corporate) it reports under.
  if (patch.clientId !== undefined && patch.clientId !== b.clientId) {
    const [nc] = await tx.select({ id: schema.clients.id, type: schema.clients.type, name: schema.clients.name }).from(schema.clients).where(eq(schema.clients.id, patch.clientId));
    if (!nc) throw new Error("Choose a valid client");
    set.clientId = nc.id;
    set.channel = nc.type === "retail" ? "retail" : "corporate";
    changes.clientId = { from: b.clientId, to: nc.id };
    note.push(`client → ${nc.name}`);
    // Any cleared client payments follow the sale to the new client, so receivables and statements stay right.
    await tx.update(schema.payments).set({ clientId: nc.id }).where(eq(schema.payments.bookingId, b.id));
  }
  if (Object.keys(changes).length === 0) return false;
  await tx.update(schema.bookings).set(set).where(eq(schema.bookings.id, b.id));
  // A changed cost has to flow to the supplier payment (bank cash) and any partner who fronted it.
  if (set.netCost !== undefined) await syncSupplierCost(tx, b, set.netCost, actorId);
  await audit(tx, { actorId, action: "booking.corrected", entityType: "booking", entityId: b.id, entityRef: b.ref,
    summary: `Corrected ${b.ref}${note.length ? ` · ${note.join(", ")}` : ""}${via === "approved" ? " (director-approved)" : ""}`, changes });
  return true;
}

/** Re-fetch and apply a correction stored on an approval payload, once directors approve it. */
export async function applySaleEditApproval(tx: Tx, bookingId: string, patch: SaleEditPatch, actorId: string) {
  const [b] = await tx.select().from(schema.bookings).where(eq(schema.bookings.id, bookingId));
  if (!b) return;
  await assertCorrectable(tx, b, patch); // re-validate at apply time
  await applySaleEdit(tx, b, patch, actorId, "approved");
}
