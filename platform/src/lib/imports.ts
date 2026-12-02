import "server-only";
import { and, desc, eq, ilike } from "drizzle-orm";
import { db, schema, type Tx } from "@/db";
import { audit } from "./audit";
import { nextRef } from "./refs";
import { sar } from "./money";
import { riyadhDate } from "./dates";
import { parseAirlineTicket, type ParsedItinerary } from "./ticket-import";
import { recordSupplierPayment } from "./suppliers";

const toH = (s: string) => Math.round(Number(s.replace(/,/g, "")) * 100);

/**
 * Read the agent's shorthand out of a forwarded email / note. Case-insensitive. Examples it understands:
 *   "COST 2000 SELL 2500 CLIENT KEO"  ·  "buy: 1850.50  sell = 2100  for Al Noor"  ·  "C2000 S2500 KEO"
 */
export function parseImportCode(text: string): { cost: number | null; sell: number | null; clientHint: string | null } {
  const num = "([\\d,]+(?:\\.\\d+)?)";
  const grab = (re: RegExp) => { const m = text.match(re); return m ? toH(m[1]) : null; };
  const cost = grab(new RegExp(`(?:cost|buy|purchase|net|nett)\\s*[:=]?\\s*${num}`, "i")) ?? grab(new RegExp(`\\bC\\s?(\\d[\\d,]*(?:\\.\\d+)?)`, "i"));
  const sell = grab(new RegExp(`(?:sell|sale|selling|price|sp)\\s*[:=]?\\s*${num}`, "i")) ?? grab(new RegExp(`\\bS\\s?(\\d[\\d,]*(?:\\.\\d+)?)`, "i"));
  const cm = text.match(/\b(?:client|customer|cust|for|cl)\b[:=\s]+([A-Za-z0-9][A-Za-z0-9 &._'-]{1,40})/i);
  const clientHint = cm ? cm[1].trim().replace(/\s+/g, " ") : null;
  return { cost: Number.isFinite(cost as number) ? cost : null, sell: Number.isFinite(sell as number) ? sell : null, clientHint };
}

/** Best-effort match of a client-hint to an existing client (name contains the hint). */
export async function matchClient(q: Tx | typeof db, hint: string | null): Promise<string | null> {
  if (!hint || hint.length < 2) return null;
  const [c] = await q.select({ id: schema.clients.id }).from(schema.clients).where(ilike(schema.clients.name, `%${hint}%`)).limit(1);
  return c?.id ?? null;
}

/** Build the booking description/route and travel date from a parsed flight itinerary. */
function itinerarySummary(it: ParsedItinerary): { description: string; travelDate: string | null; supplier: string | null } {
  const flights = it.items.filter((x): x is Extract<typeof x, { kind: "flight" }> => (x as { kind: string }).kind === "flight");
  const first = flights[0];
  const codes = flights.map((f) => f.fromCode).concat(flights.length ? [flights[flights.length - 1].toCode] : []);
  const route = [...new Set(codes.filter(Boolean))].join(" → ");
  return { description: route, travelDate: first?.departDate || null, supplier: first?.airline || null };
}

export type ImportAttachment = { name: string; bytes: Uint8Array };

/**
 * An email often carries several attachments — logos, signatures, an invoice, the e-ticket. We don't trust
 * the filename: we try to PARSE each PDF and keep the one that actually reads as an itinerary (a PNR and
 * flight legs win). The filename only breaks ties. Non-PDFs are ignored by the caller before we get here.
 */
async function pickTicket(cands: ImportAttachment[]): Promise<{ parsed: ParsedItinerary | null; file: string | null; considered: string[] }> {
  const considered = cands.map((c) => c.name).filter(Boolean);
  let best: { parsed: ParsedItinerary | null; file: string | null; score: number } = { parsed: null, file: null, score: -Infinity };
  for (const c of cands) {
    const hintUp = /ticket|itinerary|e-?tkt|etkt|coupon|boarding|pnr/i.test(c.name) ? 2 : 0;
    const hintDown = /invoice|receipt|credit|debit|statement|quotation|payment/i.test(c.name) ? 4 : 0;
    let parsed: ParsedItinerary | null = null;
    try { const r = await parseAirlineTicket(c.bytes); if (r.ok) parsed = r.data; } catch { /* unreadable → score as a non-ticket */ }
    const legs = parsed ? parsed.items.filter((x) => (x as { kind: string }).kind === "flight").length : 0;
    const content = parsed ? (parsed.bookingRef ? 3 : 0) + legs * 3 + (parsed.ticketNumbers ? 2 : 0) + (parsed.passengers.length ? 1 : 0) : 0;
    const score = content + hintUp - hintDown;
    if (score > best.score) best = { parsed: content > 0 ? parsed : null, file: c.name || null, score };
  }
  return { parsed: best.parsed, file: best.file, considered };
}

/** Attribute an inbound email to the agent who sent it: exact email match first, then exact display name. */
export async function matchUser(q: Tx | typeof db, email: string | null, name: string | null): Promise<string | null> {
  if (email) {
    const [u] = await q.select({ id: schema.users.id }).from(schema.users).where(and(eq(schema.users.active, true), ilike(schema.users.email, email))).limit(1);
    if (u) return u.id;
  }
  if (name && name.length >= 2) {
    const [u] = await q.select({ id: schema.users.id }).from(schema.users).where(and(eq(schema.users.active, true), ilike(schema.users.name, name))).limit(1);
    if (u) return u.id;
  }
  return null;
}

/** Create a pending import from one or more attachments and/or a note/email body carrying the code. */
export async function createImport(tx: Tx, input: {
  source: "email" | "upload"; attachments?: ImportAttachment[]; bytes?: Uint8Array | null; text: string | null;
  subject?: string | null; fromEmail?: string | null; fromName?: string | null; createdBy?: string | null;
}) {
  const code = parseImportCode(input.text ?? input.subject ?? "");
  const cands: ImportAttachment[] = [...(input.attachments ?? [])].filter((c) => c?.bytes?.length);
  if (input.bytes && input.bytes.length) cands.push({ name: "upload.pdf", bytes: input.bytes });
  const picked = await pickTicket(cands);
  const parsed = picked.parsed;
  const sum = parsed ? itinerarySummary(parsed) : { description: "", travelDate: null, supplier: null };
  const matchedClientId = await matchClient(tx, code.clientHint);
  // Who it's from → the agent, so the sale is credited to them even when their address isn't a user account.
  const agentId = input.createdBy ?? (input.source === "email" ? await matchUser(tx, input.fromEmail ?? null, input.fromName ?? null) : null);
  const details: Record<string, unknown> = parsed ? { itinerary: parsed } : {};
  if (picked.file) details.sourceFile = picked.file;
  if (picked.considered.length > 1) details.attachmentsConsidered = picked.considered;
  const ref = await nextRef(tx, "IMP");
  const [imp] = await tx.insert(schema.saleImports).values({
    ref, source: input.source, status: "pending",
    fromEmail: input.fromEmail ?? null, fromName: input.fromName ?? null, subject: input.subject ?? null, rawText: input.text?.slice(0, 20000) ?? null,
    serviceType: "flight",
    supplier: sum.supplier, pnr: parsed?.bookingRef || null, ticketNumbers: parsed?.ticketNumbers || null,
    passengers: parsed ? parsed.passengers.map((p) => p.name).join(", ") : null,
    travellers: parsed ? parsed.passengers.map((p) => ({ name: p.name })) : [],
    description: sum.description, travelDate: sum.travelDate,
    details,
    netCost: code.cost, sellPrice: code.sell, clientHint: code.clientHint, matchedClientId,
    createdBy: agentId,
  }).returning();
  const who = input.fromName || input.fromEmail;
  await audit(tx, { actorId: agentId, action: "import.received", entityType: "import", entityId: imp.id, entityRef: ref,
    summary: `Booking import ${ref} from ${input.source}${who ? ` · ${who}` : ""}${sum.description ? ` · ${sum.description}` : ""}${code.sell ? ` · sell ${sar(code.sell)}` : ""}` });
  return imp;
}

export async function listPendingImports(q: Tx | typeof db = db) {
  return q.select().from(schema.saleImports).where(eq(schema.saleImports.status, "pending")).orderBy(desc(schema.saleImports.createdAt));
}

export async function importById(q: Tx | typeof db, id: string) {
  const [imp] = await q.select().from(schema.saleImports).where(eq(schema.saleImports.id, id));
  return imp ?? null;
}

export async function dismissImport(tx: Tx, id: string, actorId: string) {
  await tx.update(schema.saleImports).set({ status: "dismissed", updatedAt: new Date() }).where(and(eq(schema.saleImports.id, id), eq(schema.saleImports.status, "pending")));
  await audit(tx, { actorId, action: "import.dismissed", entityType: "import", entityId: id, entityRef: id, summary: `Dismissed a booking import` });
}

export type ConfirmInput = {
  clientId: string; serviceType: string; sellPrice: number; netCost: number;
  supplier: string | null; pnr: string | null; ticketNumbers: string | null; description: string | null; travelDate: string | null;
  soldBy: string;
  paidNow: number; paymentMethod: string; paymentAccount: string;
  issueNow: boolean;
  supplierPay: "unpaid" | "bank" | "portal"; supplierAccount?: string | null; supplierPortalId?: string | null;
};

/** Turn a reviewed import into a real sale: booking + payment + supplier cost, then mark the import confirmed. */
export async function confirmImport(tx: Tx, id: string, v: ConfirmInput, actorId: string) {
  const imp = await importById(tx, id);
  if (!imp) throw new Error("Import not found");
  if (imp.status !== "pending") throw new Error("This import is already handled");
  const [client] = await tx.select().from(schema.clients).where(eq(schema.clients.id, v.clientId));
  if (!client) throw new Error("Choose a client");
  if (v.sellPrice <= 0) throw new Error("Enter the selling price");
  if (v.netCost < 0) throw new Error("Net cost can't be negative");
  if (v.paidNow < 0 || v.paidNow > v.sellPrice) throw new Error("Amount received can't be more than the selling price");

  const bdate = riyadhDate();
  const unpaid = v.sellPrice - v.paidNow;
  const ref = await nextRef(tx, "S", 10000);
  const travellers = (imp.travellers as { name: string }[] | null) ?? [];
  const [b] = await tx.insert(schema.bookings).values({
    ref, channel: client.type === "retail" ? "retail" : "corporate", account: v.paymentAccount || "retail",
    serviceType: v.serviceType, clientId: client.id, passengers: imp.passengers || (travellers.map((t) => t.name).join(", ") || "—"),
    paxCount: Math.max(1, travellers.length), travellers, description: v.description || imp.description || null,
    details: (imp.details as Record<string, unknown>) ?? null, supplier: v.supplier || null, pnr: v.pnr?.toUpperCase() || null,
    travelDate: v.travelDate || imp.travelDate || null, commissionBps: 0, supplierReviewed: true,
    netCost: v.netCost, sellPrice: v.sellPrice, status: v.issueNow ? "issued" : "pending_issue",
    onCredit: unpaid > 0, dueDate: unpaid > 0 ? riyadhDate() : null, businessDate: bdate, preparedBy: actorId, soldBy: v.soldBy || actorId,
    ticketNumbers: v.ticketNumbers || imp.ticketNumbers || null, issuedBy: v.issueNow ? actorId : null, issuedAt: v.issueNow ? new Date() : null,
  }).returning();
  await audit(tx, { actorId, action: "booking.created", entityType: "booking", entityId: b.id, entityRef: ref,
    summary: `Created ${ref} from import ${imp.ref} · ${b.passengers} · sell ${sar(v.sellPrice)}, margin ${sar(v.sellPrice - v.netCost)}` });

  if (v.paidNow > 0) {
    const isCash = v.paymentMethod === "cash";
    await tx.insert(schema.payments).values({ bookingId: b.id, clientId: client.id, account: isCash ? "cash" : v.paymentAccount, method: v.paymentMethod, amount: v.paidNow, businessDate: bdate, clearedOn: isCash ? bdate : null, cashHolder: isCash ? actorId : null, recordedBy: actorId });
  }
  if (v.supplierPay !== "unpaid" && v.netCost > 0) {
    await recordSupplierPayment(tx, b, { source: v.supplierPay, account: v.supplierAccount ?? v.paymentAccount, portalId: v.supplierPortalId ?? null, recordedBy: actorId, forceApproval: false });
  }
  await tx.update(schema.saleImports).set({ status: "confirmed", bookingId: b.id, matchedClientId: client.id, netCost: v.netCost, sellPrice: v.sellPrice, updatedAt: new Date() }).where(eq(schema.saleImports.id, id));
  await audit(tx, { actorId, action: "import.confirmed", entityType: "import", entityId: id, entityRef: imp.ref, summary: `Import ${imp.ref} confirmed into ${ref}` });
  return b;
}
