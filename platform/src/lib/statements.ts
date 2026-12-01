import "server-only";
import { and, asc, desc, eq, gte, inArray, isNull, lte } from "drizzle-orm";
import { db, schema, type Tx } from "@/db";
import { audit } from "./audit";
import { nextRef } from "./refs";
import { sar } from "./money";

type Q = Tx | typeof db;

export type StatementLine = {
  id: string; ref: string; date: string; reference: string; passenger: string; description: string;
  service: string; sell: number; cost: number;
};

/** The client's issued tickets that haven't been put on a statement yet, newest first, within an optional range. */
export async function billableBookings(q: Q, clientId: string, range: { from?: string; to?: string } = {}): Promise<StatementLine[]> {
  const rows = await q.select({
    id: schema.bookings.id, ref: schema.bookings.ref, businessDate: schema.bookings.businessDate,
    travelDate: schema.bookings.travelDate, pnr: schema.bookings.pnr, ticketNumbers: schema.bookings.ticketNumbers,
    passengers: schema.bookings.passengers, description: schema.bookings.description, serviceType: schema.bookings.serviceType,
    sellPrice: schema.bookings.sellPrice, netCost: schema.bookings.netCost, issuedAt: schema.bookings.issuedAt,
  }).from(schema.bookings)
    .where(and(
      eq(schema.bookings.clientId, clientId),
      eq(schema.bookings.status, "issued"),
      isNull(schema.bookings.invoiceId),
      range.from ? gte(schema.bookings.businessDate, range.from) : undefined,
      range.to ? lte(schema.bookings.businessDate, range.to) : undefined,
    ))
    .orderBy(desc(schema.bookings.businessDate), desc(schema.bookings.ref));
  return rows.map(toLine);
}

function toLine(b: {
  id: string; ref: string; businessDate: string; travelDate: string | null; pnr: string | null; ticketNumbers: string | null;
  passengers: string; description: string | null; serviceType: string; sellPrice: number; netCost: number;
}): StatementLine {
  return {
    id: b.id, ref: b.ref, date: b.travelDate || b.businessDate,
    reference: b.ticketNumbers || b.pnr || b.ref,
    passenger: b.passengers, description: b.description ?? "", service: b.serviceType,
    sell: b.sellPrice, cost: b.netCost,
  };
}

/** Create a statement from a set of the client's uninvoiced issued bookings, tagging each so it can't be billed twice. */
export async function createStatement(tx: Tx, input: {
  clientId: string; bookingIds: string[]; title: string; showCost: boolean; note: string | null;
  periodStart: string | null; periodEnd: string | null; createdBy: string;
}) {
  const [client] = await tx.select().from(schema.clients).where(eq(schema.clients.id, input.clientId));
  if (!client) throw new Error("Client not found");
  const ids = [...new Set(input.bookingIds)];
  if (!ids.length) throw new Error("Pick at least one ticket to put on the statement");
  // Only this client's own issued, not-yet-invoiced bookings are eligible — locked so two statements can't grab the same ticket.
  const bookings = await tx.select().from(schema.bookings)
    .where(and(inArray(schema.bookings.id, ids), eq(schema.bookings.clientId, input.clientId), eq(schema.bookings.status, "issued"), isNull(schema.bookings.invoiceId)))
    .for("update");
  if (bookings.length !== ids.length) throw new Error("Some of those tickets are no longer available to bill (already on a statement, voided, or not issued). Reload and try again");

  const subtotal = bookings.reduce((s, b) => s + b.sellPrice, 0);
  const costTotal = bookings.reduce((s, b) => s + b.netCost, 0);
  const ref = await nextRef(tx, "STMT");
  const [st] = await tx.insert(schema.clientStatements).values({
    ref, clientId: input.clientId, title: input.title.slice(0, 120) || "Statement of Account",
    periodStart: input.periodStart, periodEnd: input.periodEnd, showCost: input.showCost,
    note: input.note?.slice(0, 1000) || null, subtotal, costTotal, ticketCount: bookings.length, createdBy: input.createdBy,
  }).returning();
  await tx.update(schema.bookings).set({ invoiceId: st.id, updatedAt: new Date() }).where(inArray(schema.bookings.id, bookings.map((b) => b.id)));
  await audit(tx, { actorId: input.createdBy, action: "statement.created", entityType: "statement", entityId: st.id, entityRef: ref,
    summary: `Statement ${ref} for ${client.name}: ${bookings.length} ticket${bookings.length > 1 ? "s" : ""} · SAR ${sar(subtotal)}` });
  return st;
}

/** A statement with its client and line items, for rendering/printing. */
export async function statementData(q: Q, id: string) {
  const [st] = await q.select().from(schema.clientStatements).where(eq(schema.clientStatements.id, id));
  if (!st) return null;
  const [client] = await q.select().from(schema.clients).where(eq(schema.clients.id, st.clientId));
  const rows = await q.select({
    id: schema.bookings.id, ref: schema.bookings.ref, businessDate: schema.bookings.businessDate,
    travelDate: schema.bookings.travelDate, pnr: schema.bookings.pnr, ticketNumbers: schema.bookings.ticketNumbers,
    passengers: schema.bookings.passengers, description: schema.bookings.description, serviceType: schema.bookings.serviceType,
    sellPrice: schema.bookings.sellPrice, netCost: schema.bookings.netCost, issuedAt: schema.bookings.issuedAt,
  }).from(schema.bookings).where(eq(schema.bookings.invoiceId, id))
    .orderBy(asc(schema.bookings.businessDate), asc(schema.bookings.ref));
  return { statement: st, client, lines: rows.map(toLine) };
}

/** Past statements for a client, newest first. */
export async function listStatements(q: Q, clientId: string) {
  return q.select().from(schema.clientStatements)
    .where(eq(schema.clientStatements.clientId, clientId))
    .orderBy(desc(schema.clientStatements.createdAt));
}

/** Cancel a statement and release its tickets so they can be billed again. */
export async function cancelStatement(tx: Tx, id: string, actorId: string) {
  const [st] = await tx.select().from(schema.clientStatements).where(eq(schema.clientStatements.id, id)).for("update");
  if (!st) throw new Error("Statement not found");
  if (st.status === "cancelled") return st;
  await tx.update(schema.clientStatements).set({ status: "cancelled" }).where(eq(schema.clientStatements.id, id));
  await tx.update(schema.bookings).set({ invoiceId: null, updatedAt: new Date() }).where(eq(schema.bookings.invoiceId, id));
  await audit(tx, { actorId, action: "statement.cancelled", entityType: "statement", entityId: id, entityRef: st.ref,
    summary: `Cancelled statement ${st.ref}; its tickets can be billed again` });
  return st;
}
