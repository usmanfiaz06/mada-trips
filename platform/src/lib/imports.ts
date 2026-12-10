import "server-only";
import { and, desc, eq, ilike, notInArray, sql } from "drizzle-orm";
import { db, schema, type Tx } from "@/db";
import { audit } from "./audit";
import { nextRef } from "./refs";
import { sar } from "./money";
import { riyadhDate, addDays } from "./dates";
import { getSettings } from "./settings";
import { parseAirlineTicket, sniffItinerary, pdfTextOf, type ParsedItinerary, type LooseItinerary } from "./ticket-import";
import { recordSupplierPayment } from "./suppliers";

const toH = (s: string) => Math.round(Number(s.replace(/,/g, "")) * 100);
// pdf.js transfers (detaches) the ArrayBuffer it parses, so give each parse its own copy of the bytes.
const copyBytes = (b: Uint8Array) => Uint8Array.from(b);

// B2B portals / consolidators we recognise by name so "from akbar travel" maps to the right supplier.
const KNOWN_SUPPLIERS = ["Akbar Travel", "Akbar Travels", "TBO", "iTrip", "Amadeus", "Sabre", "Galileo", "Travelport", "Riya"];
// A money amount, tolerant of a currency word before or after: "SAR 1,070", "1070 SAR", "1070.50".
const AMT = "(?:SAR|SR|ر\\.?\\s?س|ريال|﷼)?\\s*([\\d][\\d,]*(?:\\.\\d+)?)\\s*(?:SAR|SR|ريال|﷼)?";

/**
 * Read prices, supplier and client out of a forwarded email / note — in plain language, not just a rigid code.
 * Understands e.g. "from Akbar Travel purchased at SAR 1070 for KEO sold at 1123", "buy 1850 sell 2100 for Al
 * Noor", "COST 2000 SELL 2500 CLIENT KEO", and the compact "C2000 S2500".
 */
export function parseImportCode(text: string): { cost: number | null; sell: number | null; supplier: string | null; clientHint: string | null } {
  const t = (text || "").replace(/ /g, " ");
  const grab = (res: RegExp[]) => { for (const re of res) { const m = t.match(re); if (m) { const h = toH(m[1]); if (Number.isFinite(h)) return h; } } return null; };
  const sell = grab([
    new RegExp(`\\bsold\\s+(?:at|for)\\s+${AMT}`, "i"),
    new RegExp(`\\bsell(?:ing)?\\s+(?:at|for|price)?\\s*[:=]?\\s*${AMT}`, "i"),
    new RegExp(`\\bsale\\s*(?:price)?\\s*[:=]?\\s*${AMT}`, "i"),
    new RegExp(`\\b(?:selling|customer|client)\\s*price\\s*[:=]?\\s*${AMT}`, "i"),
    new RegExp(`\\bSP\\b\\s*[:=]?\\s*${AMT}`, "i"),
    new RegExp(`\\bprice\\s*[:=]?\\s*${AMT}`, "i"),
    /\bS(\d[\d,]*(?:\.\d+)?)\b/,
  ]);
  const cost = grab([
    new RegExp(`\\b(?:purchas(?:e|ed)|bought)\\s+(?:at|for)\\s+${AMT}`, "i"),
    new RegExp(`\\bbuy\\s+(?:at|for)?\\s*[:=]?\\s*${AMT}`, "i"),
    new RegExp(`\\b(?:net(?:t)?|cost|purchase)\\s*(?:cost|price)?\\s*[:=]?\\s*${AMT}`, "i"),
    new RegExp(`\\bfrom\\s+[A-Za-z][A-Za-z.&'-]*(?:\\s+[A-Za-z][A-Za-z.&'-]*){0,2}\\s+at\\s+${AMT}`, "i"),
    /\bC(\d[\d,]*(?:\.\d+)?)\b/,
  ]);
  // Supplier: "from <name>" or "supplier: <name>", stopping before a price word / number, then normalised.
  let supplier: string | null = null;
  const stop = `(?=\\s+(?:at|for|purchas|bought|buy|sold|sell|selling|net|cost|price|pnr|ticket|ref|booking|@)\\b|\\s*[,;.\\-]|\\s*[\\r\\n]|\\s*\\d|$)`;
  const fm = t.match(new RegExp(`\\b(?:from|supplier|via|thru|through)\\s*[:=]?\\s*([A-Za-z][A-Za-z .&'-]{1,30}?)${stop}`, "i"));
  if (fm) supplier = fm[1].trim().replace(/\s+/g, " ");
  if (supplier) { const k = KNOWN_SUPPLIERS.find((s) => supplier!.toLowerCase().includes(s.toLowerCase()) || s.toLowerCase().includes(supplier!.toLowerCase())); if (k) supplier = k === "Akbar Travels" ? "Akbar Travel" : k; }
  // Client: "for <name>" / "client <name>", but only up to the next keyword / number (not the whole sentence).
  const cm = t.match(new RegExp(`\\b(?:client|customer|cust|for)\\b\\s*[:=]?\\s*([A-Za-z0-9][A-Za-z0-9 &._'-]*?)${stop}`, "i"));
  const clientHint = cm ? cm[1].trim().replace(/\s+/g, " ") : null;
  return { cost, sell, supplier, clientHint };
}

/** How a free-text client hint is stored and compared as a learned alias: lowercased, spaces collapsed. */
export function normalizeHint(hint: string | null): string | null {
  const h = (hint ?? "").toLowerCase().replace(/\s+/g, " ").replace(/^[\s.,;:'"-]+|[\s.,;:'"-]+$/g, "").trim();
  return h.length >= 2 ? h : null;
}

/**
 * Match a client-hint to an existing client. A LEARNED alias wins first — a hint a human has already confirmed
 * to a specific client ("KEO" → "Khalid Est.") — so that mapping no longer needs the name to literally contain
 * the hint. Falls back to the original "client name contains the hint" search.
 */
export async function matchClient(q: Tx | typeof db, hint: string | null): Promise<string | null> {
  const norm = normalizeHint(hint);
  if (!norm) return null;
  const [alias] = await q.select({ clientId: schema.clientAliases.clientId }).from(schema.clientAliases)
    .where(eq(schema.clientAliases.hint, norm)).limit(1);
  if (alias) {
    // The FK cascades on client delete, so an alias row always points to a live client — but guard anyway.
    const [c] = await q.select({ id: schema.clients.id }).from(schema.clients).where(eq(schema.clients.id, alias.clientId)).limit(1);
    if (c) return c.id;
  }
  const [c] = await q.select({ id: schema.clients.id }).from(schema.clients).where(ilike(schema.clients.name, `%${hint!.trim()}%`)).limit(1);
  return c?.id ?? null;
}

/**
 * Remember that a free-text hint was confirmed to a client, so the next import carrying the same hint
 * auto-matches (and can auto-confirm). The latest confirmation wins; repeat confirmations bump times_seen.
 */
export async function learnClientAlias(tx: Tx, hint: string | null, clientId: string, actorId: string | null): Promise<void> {
  const norm = normalizeHint(hint);
  if (!norm) return;
  await tx.insert(schema.clientAliases).values({ hint: norm, clientId, createdBy: actorId })
    .onConflictDoUpdate({
      target: schema.clientAliases.hint,
      set: { clientId, createdBy: actorId, timesSeen: sql`${schema.clientAliases.timesSeen} + 1`, updatedAt: new Date() },
    });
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
async function pickTicket(cands: ImportAttachment[]): Promise<{ parsed: ParsedItinerary | null; file: string | null; bytes: Uint8Array | null; considered: string[] }> {
  const considered = cands.map((c) => c.name).filter(Boolean);
  let best: { parsed: ParsedItinerary | null; file: string | null; bytes: Uint8Array | null; score: number } = { parsed: null, file: null, bytes: null, score: -Infinity };
  for (const c of cands) {
    const hintUp = /ticket|itinerary|e-?tkt|etkt|coupon|boarding|pnr/i.test(c.name) ? 2 : 0;
    const hintDown = /invoice|receipt|credit|debit|statement|quotation|payment/i.test(c.name) ? 4 : 0;
    let parsed: ParsedItinerary | null = null;
    try { const r = await parseAirlineTicket(copyBytes(c.bytes)); if (r.ok) parsed = r.data; } catch { /* unreadable → score as a non-ticket */ }
    const legs = parsed ? parsed.items.filter((x) => (x as { kind: string }).kind === "flight").length : 0;
    const content = parsed ? (parsed.bookingRef ? 3 : 0) + legs * 3 + (parsed.ticketNumbers ? 2 : 0) + (parsed.passengers.length ? 1 : 0) : 0;
    const score = content + hintUp - hintDown;
    if (score > best.score) best = { parsed: content > 0 ? parsed : null, file: c.name || null, bytes: c.bytes, score };
  }
  return { parsed: best.parsed, file: best.file, bytes: best.bytes, considered };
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
  // Always sniff PNR/route/tickets/date loosely from the chosen PDF's raw text plus the note, and use it to
  // BACKFILL whatever the structured parse missed (e.g. an e-ticket we read the PNR from but not the legs).
  const pf = parsed ? itinerarySummary(parsed) : { description: "", travelDate: null as string | null, supplier: null as string | null };
  let looseTxt = input.text ?? input.subject ?? "";
  // pdf.js detaches the buffer it reads, so hand parse/sniff their own copies and keep the original intact.
  if (picked.bytes) { const pt = await pdfTextOf(copyBytes(picked.bytes)); if (pt) looseTxt = `${pt}\n${looseTxt}`; }
  const loose = sniffItinerary(looseTxt);
  const description = pf.description || loose.route || "";
  const travelDate = pf.travelDate || loose.travelDate || null;
  const pnr = parsed?.bookingRef || loose.bookingRef || null;
  const ticketNos = parsed?.ticketNumbers || loose.ticketNumbers || null;
  // Supplier = who we bought from (a portal/consolidator named in the note) before the carrier we read off the ticket.
  const supplier = code.supplier ?? pf.supplier ?? (loose.airline || null);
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
    supplier, pnr, ticketNumbers: ticketNos,
    passengers: parsed ? parsed.passengers.map((p) => p.name).join(", ") : null,
    travellers: parsed ? parsed.passengers.map((p) => ({ name: p.name })) : [],
    description, travelDate,
    details,
    netCost: code.cost, sellPrice: code.sell, clientHint: code.clientHint, matchedClientId,
    createdBy: agentId,
  }).returning();
  const who = input.fromName || input.fromEmail;
  await audit(tx, { actorId: agentId, action: "import.received", entityType: "import", entityId: imp.id, entityRef: ref,
    summary: `Booking import ${ref} from ${input.source}${who ? ` · ${who}` : ""}${description ? ` · ${description}` : ""}${code.sell ? ` · sell ${sar(code.sell)}` : ""}` });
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
  // Record the receiving bank only when a non-cash payment is actually taken now; pay-later keeps no account.
  const receivedAccount = v.paidNow > 0 && v.paymentMethod !== "cash" ? (v.paymentAccount || null) : null;
  const [b] = await tx.insert(schema.bookings).values({
    ref, channel: client.type === "retail" ? "retail" : "corporate", account: receivedAccount,
    serviceType: v.serviceType, clientId: client.id, passengers: imp.passengers || (travellers.map((t) => t.name).join(", ") || "—"),
    paxCount: Math.max(1, travellers.length), travellers, description: v.description || imp.description || null,
    details: (imp.details as Record<string, unknown>) ?? null, supplier: v.supplier || null, pnr: v.pnr?.toUpperCase() || null,
    travelDate: v.travelDate || imp.travelDate || null, commissionBps: 0, supplierReviewed: true,
    netCost: v.netCost, sellPrice: v.sellPrice, status: v.issueNow ? "issued" : "pending_issue",
    onCredit: unpaid > 0, dueDate: unpaid > 0 ? addDays(bdate, client.paymentTermsDays || 14) : null, businessDate: bdate, preparedBy: actorId, soldBy: v.soldBy || actorId,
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
  // Learn the hint → client mapping so the next import with the same hint auto-matches (and can auto-confirm).
  await learnClientAlias(tx, imp.clientHint, client.id, actorId);
  await audit(tx, { actorId, action: "import.confirmed", entityType: "import", entityId: id, entityRef: imp.ref, summary: `Import ${imp.ref} confirmed into ${ref}` });
  return b;
}

type SaleImport = typeof schema.saleImports.$inferSelect;

/** Does this pending import have everything needed to become a correct sale with no human review? */
export async function qualifiesForAuto(q: Tx | typeof db, imp: SaleImport): Promise<{ ok: boolean; reason?: string }> {
  if (imp.status !== "pending") return { ok: false, reason: "not pending" };
  if (!imp.matchedClientId) return { ok: false, reason: "client not matched" };
  if (!imp.createdBy) return { ok: false, reason: "sender not a known agent" };
  if (imp.sellPrice == null || Number(imp.sellPrice) <= 0) return { ok: false, reason: "no selling price" };
  if (imp.netCost == null || Number(imp.netCost) < 0) return { ok: false, reason: "no net cost" };
  if (Number(imp.sellPrice) < Number(imp.netCost)) return { ok: false, reason: "negative margin" };
  if (imp.pnr) {
    const [dup] = await q.select({ id: schema.bookings.id }).from(schema.bookings)
      .where(and(eq(schema.bookings.pnr, imp.pnr.toUpperCase()), notInArray(schema.bookings.status, ["void", "refunded"]))).limit(1);
    if (dup) return { ok: false, reason: "duplicate PNR" };
  }
  return { ok: true };
}

/**
 * Best-effort auto-confirm of one import into a sale — used both the moment an import arrives and by the ops
 * sweep. It never throws into the caller: if the setting is off, the import doesn't qualify, or confirming
 * fails for any reason, the import simply stays pending for a human. `force` bypasses the setting check.
 * Auto-confirmed sales book on credit with the supplier left unpaid — no money is moved without review.
 */
export async function tryAutoConfirm(importId: string, opts: { force?: boolean } = {}): Promise<{ confirmed: boolean; bookingId?: string; reason?: string }> {
  try {
    let imp = await importById(db, importId);
    if (!imp) return { confirmed: false, reason: "not found" };
    if (!opts.force) { const s = await getSettings(db); if (!s.autoConfirmImports) return { confirmed: false, reason: "auto-confirm off" }; }
    // Learning is retroactive: an import that couldn't be matched when it arrived may match now that a human has
    // taught the hint. Re-try the hint and persist the match so this (and the ops sweep) can auto-confirm it.
    if (!imp.matchedClientId && imp.status === "pending" && imp.clientHint) {
      const late = await matchClient(db, imp.clientHint);
      if (late) {
        await db.update(schema.saleImports).set({ matchedClientId: late, updatedAt: new Date() }).where(eq(schema.saleImports.id, imp.id));
        imp = { ...imp, matchedClientId: late };
      }
    }
    const q = await qualifiesForAuto(db, imp);
    if (!q.ok) return { confirmed: false, reason: q.reason };
    const actor = imp.createdBy as string;
    const b = await db.transaction((tx) => confirmImport(tx, imp.id, {
      clientId: imp.matchedClientId as string, serviceType: imp.serviceType || "flight",
      sellPrice: Number(imp.sellPrice), netCost: Number(imp.netCost ?? 0),
      supplier: imp.supplier, pnr: imp.pnr, ticketNumbers: imp.ticketNumbers, description: imp.description, travelDate: imp.travelDate,
      soldBy: actor, paidNow: 0, paymentMethod: "transfer", paymentAccount: "", issueNow: true,
      supplierPay: "unpaid", supplierAccount: null, supplierPortalId: null,
    }, actor));
    return { confirmed: true, bookingId: b.id };
  } catch (e) {
    return { confirmed: false, reason: e instanceof Error ? e.message : "failed" };
  }
}
