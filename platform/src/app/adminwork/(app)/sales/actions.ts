"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { and, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/db";
import { requireUser, can } from "@/lib/auth";
import { audit } from "@/lib/audit";
import { nextRef } from "@/lib/refs";
import { toHalalas, sar } from "@/lib/money";
import { addDays, businessDate } from "@/lib/dates";
import { getSettings } from "@/lib/settings";
import { createApproval } from "@/lib/approvals";
import { clientExposure } from "@/lib/finance";
import { issueCheck } from "@/lib/issuance";
import { canViewRecord } from "@/lib/access";
import { isUuid, isIsoDate, safeNext } from "@/lib/security";
import { flash, optStr, str, toState, zodError, type ActionState } from "@/lib/actions";
import { validateItinerary, fullRoute } from "@/lib/itinerary";
import { cleanDetails, cleanTravellers, describeService, type Traveller } from "@/lib/services";
import { riyadhDate } from "@/lib/dates";
import { accountNames, isValidAccount, primaryAccountKey } from "@/lib/accounts";
import { recordSupplierPayment, unpaySupplier, putOnCycle } from "@/lib/suppliers";
import { portalById } from "@/lib/portals";

const money = z.string().transform((v, ctx) => {
  try { return toHalalas(v); } catch { ctx.addIssue({ code: "custom", message: "Enter a valid amount" }); return z.NEVER; }
});

const SaleSchema = z.object({
  clientId: z.string().uuid().optional().or(z.literal("").transform(() => undefined)),
  newClientName: z.string().max(120).optional(),
  newClientPhone: z.string().max(40).optional(),
  newClientType: z.enum(["retail", "noncontracted"]).optional(),
  serviceType: z.enum(["flight", "hotel", "visa", "package", "transport", "event", "other"]),
  passengers: z.string().trim().max(2000).optional(),
  paxCount: z.coerce.number().int().min(1).max(30).catch(1),
  travellers: z.string().max(20000).optional(),
  description: z.string().trim().max(200).optional(),
  supplier: z.string().trim().max(100).optional(),
  pnr: z.string().trim().max(20).optional(),
  travelDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal("").transform(() => undefined)),
  netCost: money.refine((v) => v >= 0, "Net cost can't be negative"), // may be zero: a free/award ticket or a service we provide ourselves (full margin)
  sellPrice: money.refine((v) => v > 0, "Selling price must be more than zero"),
  paidNow: money,
  method: z.enum(["cash", "mada", "card", "transfer"]),
  account: z.string().optional(), // which company bank account received the money (validated against the live bank list)
  payments: z.string().optional(), // split receipt: JSON [{ amount, method, account?, cashHolder?, reference? }]; overrides paidNow/method/account
  supplierPay: z.enum(["unpaid", "bank", "partner", "portal"]).catch("unpaid"), // has the supplier been paid, and how
  supplierAccount: z.string().optional(),
  supplierPartnerId: z.string().optional(),
  supplierPortalId: z.string().optional(), // which B2B portal (TBO, iTrip…) the cost was booked through
  soldBy: z.string().optional(), // which team member made the sale (gets the credit + commission); defaults to preparer
  cashHolder: z.string().optional(), // for a cash payment: who physically received and now holds the cash
  viaBsp: z.string().optional(),
  itinerary: z.string().optional(), // flights: JSON of the multi-leg route { outbound: [...], return?: [...] }
  trip: z.string().optional(),      // flights: "oneway" | "return"

  paymentRef: z.string().trim().max(60).optional(),
  issueNow: z.string().optional(),
  ticketNumbers: z.string().trim().max(200).optional(),
  creditReason: z.string().trim().max(500).optional(),
  note: z.string().trim().max(1000).optional(),
  details: z.string().max(4000).optional(),
});

export type PayLine = { amount: number; method: "cash" | "mada" | "card" | "transfer"; account: string | null; cashHolder: string | null; reference: string | null };
const PAY_METHODS = new Set(["cash", "mada", "card", "transfer"]);
type RawPayLine = { amount?: unknown; method?: unknown; account?: unknown; cashHolder?: unknown; reference?: unknown };

/**
 * Turn the sale form's split-receipt lines (or the legacy single paidNow/method/account) into validated
 * payment lines, all amounts in halalas. Each non-cash line must name a real bank; blank lines are dropped.
 */
async function resolvePayLines(v: { payments?: string; paidNow: number; method: "cash" | "mada" | "card" | "transfer"; account?: string; cashHolder?: string }, paymentRef: string | null)
  : Promise<{ ok: true; lines: PayLine[]; paidNow: number } | { ok: false; error: string; field?: string }> {
  let raw: { amountH: number; method: string; account: string | null; cashHolder: string | null; reference: string | null }[];
  if (v.payments) {
    let arr: unknown;
    try { arr = JSON.parse(v.payments); } catch { return { ok: false, error: "Something went wrong with the payment split. Reload and try again", field: "paidNow" }; }
    if (!Array.isArray(arr)) arr = [];
    raw = [];
    for (const it of arr as RawPayLine[]) {
      let amountH = 0;
      try { amountH = toHalalas(typeof it.amount === "number" ? String(it.amount) : String(it.amount ?? "0")); } catch { return { ok: false, error: "Enter a valid amount for each payment", field: "paidNow" }; }
      if (amountH <= 0) continue; // a blank split line is simply ignored
      raw.push({ amountH, method: String(it.method ?? ""), account: it.account ? String(it.account) : null, cashHolder: it.cashHolder ? String(it.cashHolder) : null, reference: it.reference ? String(it.reference).slice(0, 60) : null });
    }
  } else {
    raw = v.paidNow > 0 ? [{ amountH: v.paidNow, method: v.method, account: v.account ?? null, cashHolder: v.cashHolder ?? null, reference: paymentRef }] : [];
  }
  if (raw.length > 10) return { ok: false, error: "Too many payment splits", field: "paidNow" };
  const lines: PayLine[] = [];
  for (const r of raw) {
    if (!PAY_METHODS.has(r.method)) return { ok: false, error: "Choose a payment method for each receipt", field: "paidNow" };
    const method = r.method as PayLine["method"];
    let account: string | null = null;
    if (method !== "cash") {
      if (!r.account || !(await isValidAccount(r.account))) return { ok: false, error: "Choose which bank received each card/transfer payment", field: "account" };
      account = r.account;
    }
    lines.push({ amount: r.amountH, method, account, cashHolder: method === "cash" ? r.cashHolder : null, reference: r.reference });
  }
  return { ok: true, lines, paidNow: lines.reduce((s, l) => s + l.amount, 0) };
}

export async function createSale(_: ActionState, fd: FormData): Promise<ActionState> {
  const u = await requireUser();
  if (!can(u, "sales.create")) return { error: "You can't create sales" };
  const parsed = SaleSchema.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return zodError(parsed.error);
  const v = parsed.data;
  // Travellers: one row per visa, ticket or guest. Names (and passports where needed) are checked here again.
  let travellers: Traveller[];
  {
    let raw: unknown = null;
    try { raw = v.travellers ? JSON.parse(v.travellers) : [{ name: v.passengers ?? "" }]; } catch { return { error: "Something went wrong with the form. Reload and try again" }; }
    const r = cleanTravellers(v.serviceType, raw, riyadhDate());
    if (!r.ok) return { error: r.error, fields: { travellers: "x" } };
    travellers = r.travellers;
  }
  const passengers = travellers.map((x) => x.name).filter(Boolean).join(", ").slice(0, 1000);
  const tickets = ticketsFrom(fd);
  // Payment(s) received now — one receipt, or a split across methods/banks. Each non-cash line names a bank.
  const pay = await resolvePayLines(v, optStr(fd, "paymentRef")?.slice(0, 60) ?? null);
  if (!pay.ok) return { error: pay.error, fields: pay.field ? { [pay.field]: "x" } : undefined };
  const paidNow = pay.paidNow;
  if (paidNow > v.sellPrice) return { error: "Amount received can't be more than the selling price", fields: { paidNow: "x" } };
  if (v.serviceType === "flight" && !v.pnr) return { error: "Flights need a PNR", fields: { pnr: "x" } };
  // Non-flight services: the server builds the description from the structured answers.
  let details: Record<string, unknown> | null = null;
  if (v.serviceType !== "flight") {
    try { details = v.details ? JSON.parse(v.details) : {}; } catch { return { error: "Something went wrong with the form. Reload and try again" }; }
    if (!details || typeof details !== "object" || Array.isArray(details)) details = {};
    const r = describeService(v.serviceType, details);
    if (!r.ok) return { error: r.error, fields: { details: "x" } };
    details = cleanDetails(v.serviceType, details); // only the known answers are stored
    v.description = r.description || undefined;
    if (r.supplier) v.supplier = r.supplier;
    if (r.travelDate) v.travelDate = r.travelDate;
  }
  if (v.serviceType === "flight") {
    // The flight route is now a multi-leg itinerary (each leg has its own airline, flight no. and times, with
    // transit stops in between). The whole route, airline and details are derived from it, not trusted from the client.
    let rawItin: unknown = null;
    try { rawItin = v.itinerary ? JSON.parse(v.itinerary) : null; } catch { return { error: "Something went wrong with the flight route. Reload and try again", fields: { description: "x" } }; }
    const r = validateItinerary(rawItin, v.trip === "return");
    if (!r.ok) return { error: r.error, fields: { description: "x" } };
    v.description = fullRoute(r.itinerary);
    v.supplier = r.itinerary.outbound[0].airline; // primary carrier, for BSP/display
    details = { itinerary: r.itinerary };
    if (!v.travelDate) v.travelDate = undefined;
    // No silent IATA: a flight only lands in the IATA balance when it was explicitly bought through BSP.
    if (v.viaBsp !== "1" && v.viaBsp !== "0") return { error: "Choose how this ticket was bought — IATA (BSP) or direct from the airline", fields: { viaBsp: "x" } };
  }

  let id = "";
  try {
    const s = await getSettings();
    id = await db.transaction(async (tx) => {
      // Client: pick existing or create inline.
      let client: typeof schema.clients.$inferSelect | undefined;
      if (v.clientId) {
        // Locked, so two sales for the same client can't both squeeze under its credit limit.
        [client] = await tx.select().from(schema.clients).where(eq(schema.clients.id, v.clientId)).for("update");
      } else if (v.newClientName?.trim()) {
        [client] = await tx.insert(schema.clients).values({ name: v.newClientName.trim(), phone: v.newClientPhone?.trim() || null, type: v.newClientType ?? "retail", createdBy: u.id }).returning();
        await audit(tx, { actorId: u.id, action: "client.created", entityType: "client", entityId: client.id, entityRef: client.name, summary: `Added client ${client.name}` });
      }
      if (!client) throw new Error("Choose a client or add a new one");

      const channel = client.type === "retail" ? "retail" : "corporate"; // for reporting and issuing scope
      // The booking's account is the first bank a payment landed in (shown as "Received in …"); null when nothing
      // was received, or everything came in as cash. The full set of banks lives on the individual payment rows.
      const receivedAccount = pay.lines.find((l) => l.account)?.account ?? null;
      const acctNames = await accountNames();
      const bdate = businessDate(new Date(), s.closeHour);
      const unpaid = v.sellPrice - paidNow;

      // Governance: who may extend credit for the unpaid part?
      let needsCredit = false;
      let creditReason = v.creditReason || null;
      let exposure = 0;
      if (unpaid > 0) {
        exposure = await clientExposure(tx, client.id);
        if (client.type === "contracted") {
          if (exposure + unpaid > client.creditLimit) {
            needsCredit = true;
            creditReason = `Over contract limit: exposure ${sar(exposure)} + ${sar(unpaid)} > limit ${sar(client.creditLimit)}. ${creditReason ?? ""}`.trim();
          }
        } else {
          needsCredit = true;
          if (!creditReason) throw new Error("Say why this client should pay later. Directors will see it");
        }
      }

      // Who made the sale (gets the credit + commission). The preparer can record it for another active
      // team member; the commission rate is frozen from that salesperson, not whoever typed it in.
      let sellerId = u.id;
      if (v.soldBy && isUuid(v.soldBy) && v.soldBy !== u.id) {
        const [seller] = await tx.select({ id: schema.users.id }).from(schema.users).where(and(eq(schema.users.id, v.soldBy), eq(schema.users.active, true)));
        if (seller) sellerId = seller.id;
      }
      const [{ rate: sellerRate }] = await tx.select({ rate: schema.users.commissionBps }).from(schema.users).where(eq(schema.users.id, sellerId));
      const ref = await nextRef(tx, "S", 10000);
      const [b] = await tx.insert(schema.bookings).values({
        ref, channel, account: receivedAccount, serviceType: v.serviceType, clientId: client.id, passengers, paxCount: travellers.length, travellers,
        description: v.description || null, details, supplier: v.supplier || null, pnr: v.pnr?.toUpperCase() || null, travelDate: v.travelDate || null,
        commissionBps: sellerRate, viaBsp: v.serviceType === "flight" && v.viaBsp === "1", supplierReviewed: true,
        netCost: v.netCost, sellPrice: v.sellPrice, status: needsCredit ? "awaiting_credit" : "pending_issue",
        onCredit: unpaid > 0, dueDate: unpaid > 0 ? addDays(bdate, client.paymentTermsDays || 14) : null,
        businessDate: bdate, preparedBy: u.id, soldBy: sellerId,
      }).returning();
      await audit(tx, { actorId: u.id, action: "booking.created", entityType: "booking", entityId: b.id, entityRef: ref,
        summary: `Created ${ref} · ${travellers.length > 1 ? `${travellers.length} × ` : ""}${passengers}${v.description ? ` · ${v.description}` : ""} · sell ${sar(v.sellPrice)}, margin ${sar(v.sellPrice - v.netCost)}` });

      if (pay.lines.length) {
        // One or more receipts taken now, possibly split across methods/banks. Cash doesn't land in a bank: it's
        // realised on receipt, stored under the sentinel account "cash", cleared at once and held by a staff
        // member; everything else lands in its chosen bank and waits to clear. Each line is its own payment row.
        const parts: string[] = [];
        for (const line of pay.lines) {
          const isCash = line.method === "cash";
          let holder: string | null = null;
          if (isCash) {
            holder = u.id;
            if (line.cashHolder && isUuid(line.cashHolder) && line.cashHolder !== u.id) {
              const [h] = await tx.select({ id: schema.users.id }).from(schema.users).where(and(eq(schema.users.id, line.cashHolder), eq(schema.users.active, true)));
              if (h) holder = h.id;
            }
          }
          const payAccount = isCash ? "cash" : line.account!;
          await tx.insert(schema.payments).values({ bookingId: b.id, clientId: client.id, account: payAccount, method: line.method, amount: line.amount, reference: line.reference, businessDate: bdate, clearedOn: isCash ? bdate : null, cashHolder: holder, recordedBy: u.id });
          const holderName = holder ? (await tx.select({ name: schema.users.name }).from(schema.users).where(eq(schema.users.id, holder)))[0]?.name : null;
          parts.push(isCash ? `${sar(line.amount)} cash${holderName ? ` · ${holderName}` : ""}` : `${sar(line.amount)} ${line.method} → ${acctNames[payAccount] ?? payAccount}`);
        }
        await audit(tx, { actorId: u.id, action: "payment.recorded", entityType: "booking", entityId: b.id, entityRef: ref,
          summary: pay.lines.length === 1 ? `Received ${parts[0]}` : `Received ${sar(paidNow)}: ${parts.join(" + ")}` });
      }
      if (v.note) {
        await tx.insert(schema.remarks).values({ entityType: "booking", entityId: b.id, userId: u.id, body: v.note });
      }

      // Supplier cost: BSP flights roll into the 15-day IATA closing; everything else is a direct supplier payable.
      const viaBsp = v.serviceType === "flight" && v.viaBsp === "1";
      if (!viaBsp && v.supplierPay !== "unpaid" && v.netCost > 0) {
        if (v.supplierPay === "partner" && !u.partnerId) throw new Error("Only a partner can record a partner-paid supplier cost");
        // A portal that settles on a weekly cycle (iTrip) doesn't draw its credit line by default — the cost
        // goes on the cycle, unless the agent explicitly chose to draw credit.
        const portal = v.supplierPay === "portal" && v.supplierPortalId ? await portalById(tx, v.supplierPortalId) : null;
        if (portal && portal.settlement === "cycle" && str(fd, "drawCredit") !== "1") {
          await putOnCycle(tx, b, portal.id, u.id);
        } else {
          await recordSupplierPayment(tx, b, { source: v.supplierPay, account: v.supplierAccount, partnerId: v.supplierPartnerId || null, portalId: v.supplierPortalId || null, recordedBy: u.id, forceApproval: str(fd, "sendForApproval") === "on" });
        }
      }

      if (needsCredit) {
        // The approval route looks at everything this client would owe, so splitting a sale can't dodge the all-directors rule.
        const req = await createApproval(tx, { kind: "credit", entityType: "booking", entityId: b.id, title: `Credit for ${client.name} · ${ref}`, amount: unpaid, routeAmount: exposure + unpaid, reason: creditReason, requestedBy: u.id, forceApproval: str(fd, "sendForApproval") === "on" });
        await tx.update(schema.bookings).set({ creditApprovalId: req.id }).where(eq(schema.bookings.id, b.id));
        await flash(req.status === "approved" ? `${ref} saved · credit approved, ready to issue` : `${ref} saved. Credit request ${req.ref} sent to directors`);
        return b.id;
      }

      if (v.issueNow === "on") {
        const chk = await issueCheck(tx, u, b, { lock: true });
        if (!chk.ok) {
          await flash(`${ref} saved and sent to issuance (${chk.reason})`);
          return b.id;
        }
        const tk = tickets ?? v.ticketNumbers ?? null;
        if (v.serviceType === "flight") assertTickets(tk, travellers.length);
        await tx.update(schema.bookings).set({ status: "issued", issuedBy: u.id, issuedAt: new Date(), ticketNumbers: tk, issuedUnderDelegation: chk.delegationId }).where(eq(schema.bookings.id, b.id));
        await audit(tx, { actorId: u.id, action: "booking.issued", entityType: "booking", entityId: b.id, entityRef: ref,
          summary: `Issued ${ref}${tk ? ` · ticket${travellers.length > 1 ? "s" : ""} ${tk}` : ""}${chk.delegationId ? " (under delegation)" : ""}` });
        await flash(`${ref} issued`);
        return b.id;
      }
      await flash(`${ref} saved and waiting to issue`);
      return b.id;
    });
  } catch (e) { return toState(e); }
  revalidatePath("/adminwork", "layout");
  redirect(`/adminwork/sales/${id}`);
}

/** Ticket numbers typed one per passenger (inputs named "ticket"), joined for storage. */
function ticketsFrom(fd: FormData): string | null {
  const list = fd.getAll("ticket").map((x) => String(x).trim().slice(0, 30)).filter(Boolean);
  return list.length ? list.join(", ").slice(0, 1000) : null;
}

/** Flights: one ticket number for every passenger, no duplicates. */
function assertTickets(joined: string | null, pax: number) {
  const list = (joined ?? "").split(/[,\n]+/).map((x) => x.trim()).filter(Boolean);
  if (!list.length) throw new Error(pax > 1 ? "Enter a ticket number for each passenger" : "Enter the ticket number(s)");
  if (list.length < pax) throw new Error(`Enter a ticket number for each passenger (${list.length} of ${pax})`);
  if (new Set(list).size !== list.length) throw new Error("The same ticket number is entered twice");
}

/** A sale this person may act on: it exists and they can see it (their team's, or everyone's with sales.view_all). */
async function loadScopedBooking(u: Awaited<ReturnType<typeof requireUser>>, id: string) {
  if (!isUuid(id) || !(await canViewRecord(u, "booking", id))) throw new Error("Sale not found");
  const [b] = await db.select().from(schema.bookings).where(eq(schema.bookings.id, id));
  if (!b) throw new Error("Sale not found");
  return b;
}

const paidOn = async (tx: Parameters<Parameters<typeof db.transaction>[0]>[0], id: string) =>
  (await tx.select({ total: sql<number>`coalesce(sum(${schema.payments.amount}),0)::bigint`.mapWith(Number) }).from(schema.payments).where(eq(schema.payments.bookingId, id)))[0].total;

export async function issueBooking(_: ActionState, fd: FormData): Promise<ActionState> {
  const u = await requireUser();
  const id = str(fd, "id");
  const tickets = ticketsFrom(fd) ?? optStr(fd, "ticketNumbers")?.slice(0, 1000) ?? null;
  const pnr = optStr(fd, "pnr")?.slice(0, 20) ?? null;
  try {
    await loadScopedBooking(u, id);
    await db.transaction(async (tx) => {
      const [b] = await tx.select().from(schema.bookings).where(eq(schema.bookings.id, id)).for("update");
      if (!b) throw new Error("Sale not found");
      if (b.status !== "pending_issue") throw new Error("This sale is not waiting to issue");
      const chk = await issueCheck(tx, u, b, { lock: true });
      if (!chk.ok) throw new Error(chk.reason);
      if (b.serviceType === "flight") assertTickets(tickets, b.paxCount);
      await tx.update(schema.bookings).set({ status: "issued", issuedBy: u.id, issuedAt: new Date(), ticketNumbers: tickets ?? b.ticketNumbers, pnr: pnr?.toUpperCase() ?? b.pnr, issuedUnderDelegation: chk.delegationId, returnNote: null, updatedAt: new Date() }).where(eq(schema.bookings.id, id));
      await audit(tx, { actorId: u.id, action: "booking.issued", entityType: "booking", entityId: b.id, entityRef: b.ref, summary: `Issued ${b.ref}${tickets ? ` · ticket ${tickets}` : ""}${chk.delegationId ? " (under delegation)" : ""}` });
      await flash(`${b.ref} issued`);
    });
  } catch (e) { return toState(e); }
  revalidatePath("/adminwork", "layout");
  redirect(safeNext(str(fd, "back"), `/adminwork/sales/${id}`));
}

export async function returnBooking(_: ActionState, fd: FormData): Promise<ActionState> {
  const u = await requireUser();
  const id = str(fd, "id"), note = str(fd, "note");
  if (!note) return { error: "Say what needs fixing so the preparer knows" };
  if (note.length > 1000) return { error: "Keep the note under 1,000 characters" };
  try {
    const b = await loadScopedBooking(u, id);
    // Only someone who could actually issue it sends it back, and never the person who prepared it.
    const chk = await issueCheck(db, u, b);
    if (!chk.ok && !can(u, "issue.delegate")) throw new Error("Only issuers can send a sale back");
    if (b.preparedBy === u.id && !can(u, "issue.unlimited")) throw new Error("You prepared this sale. Void it or ask an issuer");
    await db.transaction(async (tx) => {
      const [cur] = await tx.select().from(schema.bookings).where(eq(schema.bookings.id, id)).for("update");
      if (cur.status !== "pending_issue") throw new Error("Only sales waiting to issue can be sent back");
      await tx.update(schema.bookings).set({ status: "returned", returnNote: note, updatedAt: new Date() }).where(eq(schema.bookings.id, id));
      await tx.insert(schema.remarks).values({ entityType: "booking", entityId: id, userId: u.id, body: note });
      await audit(tx, { actorId: u.id, action: "booking.returned", entityType: "booking", entityId: id, entityRef: b.ref, summary: `Sent ${b.ref} back: "${note}"` });
    });
    await flash(`${b.ref} sent back to the preparer`);
  } catch (e) { return toState(e); }
  revalidatePath("/adminwork", "layout");
  redirect(safeNext(str(fd, "back"), `/adminwork/sales/${id}`));
}

export async function resubmitBooking(_: ActionState, fd: FormData): Promise<ActionState> {
  const u = await requireUser();
  const id = str(fd, "id");
  let outcome = "";
  try {
    await loadScopedBooking(u, id);
    const num = (k: string, fallback: number) => (str(fd, k) ? toHalalas(str(fd, k)) : fallback);
    const { diff } = await import("@/lib/audit");
    outcome = await db.transaction(async (tx) => {
      const [b] = await tx.select().from(schema.bookings).where(eq(schema.bookings.id, id)).for("update");
      if (!b || b.status !== "returned") throw new Error("Only sent-back sales can be resubmitted");
      if (b.preparedBy !== u.id && !can(u, "sales.edit")) throw new Error("Only the preparer can resubmit");
      const patch = { pnr: optStr(fd, "pnr")?.slice(0, 20).toUpperCase() ?? b.pnr, netCost: num("netCost", b.netCost), sellPrice: num("sellPrice", b.sellPrice) };
      if (patch.netCost < 0) throw new Error("Net cost can't be negative");
      if (patch.sellPrice <= 0) throw new Error("Selling price must be more than zero");
      // Lowering the cost raises the margin (and commission), so only managers may do that after a sale was sent back.
      if (patch.netCost < b.netCost && !can(u, "sales.edit")) throw new Error("Only a manager can lower the net cost. Add a remark explaining the right cost");
      const paid = await paidOn(tx, id);
      if (patch.sellPrice < paid) throw new Error(`${sar(paid)} was already received. The price can't be lower than that`);

      // If the client now owes more than before, the credit rules run again, as on a new sale.
      const [client] = await tx.select().from(schema.clients).where(eq(schema.clients.id, b.clientId)).for("update");
      const oldUnpaid = b.sellPrice - paid, newUnpaid = patch.sellPrice - paid;
      let needsCredit = false, reason = "";
      if (newUnpaid > oldUnpaid && newUnpaid > 0) {
        const exposure = await clientExposure(tx, client.id) - oldUnpaid; // everything else this client owes
        if (client.type === "contracted") {
          if (exposure + newUnpaid > client.creditLimit) { needsCredit = true; reason = `Over contract limit after price change: ${sar(exposure)} + ${sar(newUnpaid)} > ${sar(client.creditLimit)}`; }
        } else { needsCredit = true; reason = `Price changed on resubmit: client now owes ${sar(newUnpaid)} instead of ${sar(oldUnpaid)}`; }
        if (needsCredit) {
          await tx.update(schema.approvalRequests).set({ status: "cancelled", decidedAt: new Date() }).where(and(eq(schema.approvalRequests.entityId, id), eq(schema.approvalRequests.status, "pending")));
          const req = await createApproval(tx, { kind: "credit", entityType: "booking", entityId: id, title: `Credit for ${client.name} · ${b.ref}`, amount: newUnpaid, routeAmount: exposure + newUnpaid, reason, requestedBy: u.id, forceApproval: str(fd, "sendForApproval") === "on" });
          await tx.update(schema.bookings).set({ creditApprovalId: req.id }).where(eq(schema.bookings.id, id));
          // A director's credit is granted on the spot, so the sale goes straight to issuing instead of waiting.
          if (req.status === "approved") needsCredit = false;
        }
      }
      const bdate = b.businessDate;
      await tx.update(schema.bookings).set({
        ...patch, status: needsCredit ? "awaiting_credit" : "pending_issue", updatedAt: new Date(),
        onCredit: newUnpaid > 0, dueDate: newUnpaid > 0 ? (b.dueDate ?? addDays(bdate, client.paymentTermsDays || 14)) : null,
      }).where(eq(schema.bookings.id, id));
      await audit(tx, { actorId: u.id, action: "booking.resubmitted", entityType: "booking", entityId: id, entityRef: b.ref, summary: `Fixed and resubmitted ${b.ref}${needsCredit ? " · needs credit approval again" : ""}`, changes: diff(b, patch) });
      return needsCredit ? `${b.ref} resubmitted. The client now owes more, so it needs approval again` : `${b.ref} resubmitted for issuing`;
    });
  } catch (e) { return toState(e); }
  await flash(outcome);
  revalidatePath("/adminwork", "layout");
  redirect(`/adminwork/sales/${id}`);
}

export async function recordPayment(_: ActionState, fd: FormData): Promise<ActionState> {
  const u = await requireUser();
  if (!can(u, "sales.create")) return { error: "You can't record payments" };
  const id = str(fd, "id");
  try {
    await loadScopedBooking(u, id);
    const amount = toHalalas(str(fd, "amount"));
    const method = str(fd, "method");
    if (amount <= 0) throw new Error("Enter the amount received");
    if (!["cash", "mada", "card", "transfer"].includes(method)) throw new Error("Choose how they paid");
    const s = await getSettings();
    await db.transaction(async (tx) => {
      const [b] = await tx.select().from(schema.bookings).where(eq(schema.bookings.id, id)).for("update");
      if (!b) throw new Error("Sale not found");
      if (["void", "refunded"].includes(b.status)) throw new Error("This sale is closed");
      if (b.status === "awaiting_credit") throw new Error("Wait for the credit decision before taking more payments");
      const paid = await paidOn(tx, id);
      if (paid + amount > b.sellPrice) throw new Error(`Only ${sar(b.sellPrice - paid)} is still owed`);
      const isCash = method === "cash";
      let cashHolder: string | null = null;
      if (isCash) {
        cashHolder = u.id;
        const picked = optStr(fd, "cashHolder");
        if (picked && isUuid(picked) && picked !== u.id) {
          const [h] = await tx.select({ id: schema.users.id }).from(schema.users).where(and(eq(schema.users.id, picked), eq(schema.users.active, true)));
          if (h) cashHolder = h.id;
        }
      }
      const bdate = businessDate(new Date(), s.closeHour);
      const acct = isCash ? "cash" : ((await isValidAccount(str(fd, "account"))) ? str(fd, "account") : (b.account ?? await primaryAccountKey()));
      await tx.insert(schema.payments).values({ bookingId: id, clientId: b.clientId, account: acct, method, amount, reference: optStr(fd, "reference")?.slice(0, 60) ?? null, businessDate: bdate, clearedOn: isCash ? bdate : null, cashHolder, recordedBy: u.id });
      const acctNames = await accountNames();
      const holderName = cashHolder ? (await tx.select({ name: schema.users.name }).from(schema.users).where(eq(schema.users.id, cashHolder)))[0]?.name : null;
      await audit(tx, { actorId: u.id, action: "payment.recorded", entityType: "booking", entityId: id, entityRef: b.ref, summary: isCash ? `Received ${sar(amount)} in cash for ${b.ref}${holderName ? ` · held by ${holderName}` : ""}` : `Received ${sar(amount)} by ${method} for ${b.ref} into ${acctNames[acct] ?? acct}` });
    });
  } catch (e) { return toState(e); }
  await flash("Payment recorded");
  revalidatePath(`/adminwork/sales/${id}`);
  return null;
}

/** Correct a recorded payment — amount, method, bank account, and whether it has cleared. Finance-only (it moves cash). */
export async function editPayment(_: ActionState, fd: FormData): Promise<ActionState> {
  const u = await requireUser();
  if (!can(u, "finance.reconcile")) return { error: "Only finance can edit a payment" };
  const paymentId = str(fd, "paymentId"), bookingId = str(fd, "bookingId");
  if (!isUuid(paymentId)) return { error: "Payment not found" };
  const remove = str(fd, "remove") === "1";
  const method = str(fd, "method");
  try {
    await db.transaction(async (tx) => {
      const [pay] = await tx.select().from(schema.payments).where(eq(schema.payments.id, paymentId)).for("update");
      if (!pay || !pay.bookingId) throw new Error("Payment not found");
      const [b] = await tx.select().from(schema.bookings).where(eq(schema.bookings.id, pay.bookingId)).for("update");
      if (!b) throw new Error("Sale not found");
      if (["void", "refunded"].includes(b.status)) throw new Error("This sale is closed");
      const acctNames = await accountNames();
      if (remove) {
        await tx.delete(schema.payments).where(eq(schema.payments.id, paymentId));
        await audit(tx, { actorId: u.id, action: "payment.removed", entityType: "booking", entityId: b.id, entityRef: b.ref, summary: `Removed a ${sar(pay.amount)} ${pay.method} payment from ${b.ref}` });
        return;
      }
      if (!["cash", "mada", "card", "transfer"].includes(method)) throw new Error("Choose how they paid");
      const amount = toHalalas(str(fd, "amount"));
      if (amount <= 0) throw new Error("Enter the amount");
      // The sale can't show more collected than its selling price.
      const others = (await tx.select({ total: sql<number>`coalesce(sum(${schema.payments.amount}),0)::bigint`.mapWith(Number) }).from(schema.payments).where(and(eq(schema.payments.bookingId, b.id), ne(schema.payments.id, paymentId))))[0].total;
      if (others + amount > b.sellPrice) throw new Error(`That would collect more than the SAR ${sar(b.sellPrice)} selling price`);
      const isCash = method === "cash";
      const acct = isCash ? "cash" : ((await isValidAccount(str(fd, "account"))) ? str(fd, "account") : pay.account);
      const clearedOn = isCash ? pay.clearedOn ?? b.businessDate : (str(fd, "cleared") === "on" ? (isIsoDate(str(fd, "clearedOn")) ? str(fd, "clearedOn") : riyadhDate()) : null);
      let cashHolder = pay.cashHolder;
      if (isCash && !cashHolder) cashHolder = u.id;
      if (!isCash) cashHolder = null;
      await tx.update(schema.payments).set({ amount, method, account: acct, reference: optStr(fd, "reference")?.slice(0, 60) ?? pay.reference, clearedOn, cashHolder }).where(eq(schema.payments.id, paymentId));
      await audit(tx, { actorId: u.id, action: "payment.edited", entityType: "booking", entityId: b.id, entityRef: b.ref,
        summary: `Corrected a payment on ${b.ref}: ${sar(amount)} by ${method}${isCash ? "" : ` into ${acctNames[acct] ?? acct}`}${clearedOn ? ` · cleared ${clearedOn}` : " · not cleared"}`,
        changes: { amount: { from: pay.amount, to: amount }, method: { from: pay.method, to: method }, account: { from: pay.account, to: acct }, clearedOn: { from: pay.clearedOn, to: clearedOn } } });
    });
    await flash(remove ? "Payment removed" : "Payment corrected");
  } catch (e) { return toState(e); }
  revalidatePath("/adminwork", "layout");
  if (isUuid(bookingId)) redirect(`/adminwork/sales/${bookingId}`);
  return null;
}

/**
 * Ask a director to void (delete) a sale. The record is kept but, once one director approves, the sale
 * leaves the books: it drops out of receivables, payables and the IATA balance, and any money received
 * on it comes back out of the bank balance. For issued tickets, use a refund instead.
 */
export async function requestVoid(_: ActionState, fd: FormData): Promise<ActionState> {
  const u = await requireUser();
  if (!can(u, "sales.create") && !can(u, "sales.edit")) return { error: "You can't void sales" };
  const id = str(fd, "id"), reason = str(fd, "reason");
  if (!reason) return { error: "Give a reason so the director can decide" };
  if (reason.length > 1000) return { error: "Keep the reason under 1,000 characters" };
  try {
    await loadScopedBooking(u, id);
    const s = await getSettings();
    await db.transaction(async (tx) => {
      const [b] = await tx.select().from(schema.bookings).where(eq(schema.bookings.id, id)).for("update");
      if (!b) throw new Error("Sale not found");
      if (["void", "refunded"].includes(b.status)) throw new Error("This sale is already closed");
      if (b.recognizedCycleId) throw new Error("This sale is part of a signed Day-25 settlement. Request a refund instead");
      if (b.status === "issued" && (!b.issuedAt || businessDate(b.issuedAt, s.closeHour) !== businessDate(new Date(), s.closeHour)))
        throw new Error("Issued tickets can only be voided on the day they were issued. Request a refund instead");
      const [open] = await tx.select().from(schema.approvalRequests).where(and(eq(schema.approvalRequests.entityId, id), eq(schema.approvalRequests.kind, "void"), eq(schema.approvalRequests.status, "pending")));
      if (open) throw new Error(`A void request (${open.ref}) is already open`);
      const r = await createApproval(tx, { kind: "void", entityType: "booking", entityId: id, title: `Void ${b.ref} · ${b.passengers}`, amount: b.sellPrice, reason, requestedBy: u.id, forceApproval: str(fd, "sendForApproval") === "on" });
      await flash(r.status === "approved" ? `${b.ref} voided` : `Void request ${r.ref} sent to a director`);
    });
  } catch (e) { return toState(e); }
  revalidatePath("/adminwork", "layout");
  redirect(`/adminwork/sales/${id}`);
}

export async function voidBooking(_: ActionState, fd: FormData): Promise<ActionState> {
  const u = await requireUser();
  const id = str(fd, "id"), reason = str(fd, "reason");
  if (!reason) return { error: "Give a reason for voiding" };
  if (reason.length > 1000) return { error: "Keep the reason under 1,000 characters" };
  try {
    await loadScopedBooking(u, id);
    const s = await getSettings();
    const ref = await db.transaction(async (tx) => {
      // Locked and checked inside one transaction, so a payment can't land on it mid-void.
      const [b] = await tx.select().from(schema.bookings).where(eq(schema.bookings.id, id)).for("update");
      if (!b) throw new Error("Sale not found");
      const own = b.preparedBy === u.id && b.status !== "issued";
      if (!own && !can(u, "sales.edit")) throw new Error("You can't void this sale");
      if (["void", "refunded"].includes(b.status)) throw new Error("Already closed");
      if (b.recognizedCycleId) throw new Error("This sale is part of a signed Day-25 settlement. Request a refund instead");
      // An issued ticket can only be voided on the day it was issued (the airline void window). After that it's a refund, which directors approve.
      if (b.status === "issued" && (!b.issuedAt || businessDate(b.issuedAt, s.closeHour) !== businessDate(new Date(), s.closeHour))) throw new Error("Issued sales can only be voided on the day they were issued. Request a refund instead");
      if ((await paidOn(tx, id)) > 0) throw new Error("Money was received for this sale. Request a refund instead");
      await tx.update(schema.bookings).set({ status: "void", returnNote: reason, updatedAt: new Date() }).where(eq(schema.bookings.id, id));
      await tx.update(schema.approvalRequests).set({ status: "cancelled", decidedAt: new Date() }).where(and(eq(schema.approvalRequests.entityId, id), eq(schema.approvalRequests.status, "pending")));
      await audit(tx, { actorId: u.id, action: "booking.voided", entityType: "booking", entityId: id, entityRef: b.ref, summary: `Voided ${b.ref}: "${reason}"` });
      return b.ref;
    });
    await flash(`${ref} voided`);
  } catch (e) { return toState(e); }
  revalidatePath("/adminwork", "layout");
  redirect(`/adminwork/sales/${id}`);
}

export async function requestRefund(_: ActionState, fd: FormData): Promise<ActionState> {
  const u = await requireUser();
  if (!can(u, "sales.create") && !can(u, "sales.edit")) return { error: "You can't request refunds" };
  const id = str(fd, "id"), reason = str(fd, "reason");
  if (!reason) return { error: "Explain the refund so directors can decide" };
  if (reason.length > 1000) return { error: "Keep the reason under 1,000 characters" };
  const custMethod = (["transfer", "cash", "card", "credit_note"].includes(str(fd, "custMethod")) ? str(fd, "custMethod") : "transfer") as "transfer" | "cash" | "card" | "credit_note";
  const supStatus = (["received", "due", "waived"].includes(str(fd, "supStatus")) ? str(fd, "supStatus") : "due") as "received" | "due" | "waived";
  const supMethod = (str(fd, "supMethod") === "credit" ? "credit" : "bank") as "bank" | "credit";
  let clientFee: number, supplierFee: number;
  try { clientFee = Math.max(0, toHalalas(optStr(fd, "clientFee") ?? "")); supplierFee = Math.max(0, toHalalas(optStr(fd, "supplierFee") ?? "")); }
  catch { return { error: "Enter the fees as plain amounts, e.g. 150 or 150.00" }; }
  const today = riyadhDate();
  const custDate = isIsoDate(str(fd, "custDate")) ? str(fd, "custDate") : today;
  try {
    await loadScopedBooking(u, id);
    await db.transaction(async (tx) => {
      const [b] = await tx.select().from(schema.bookings).where(eq(schema.bookings.id, id)).for("update");
      if (b.status !== "issued") throw new Error("Only issued sales can be refunded");
      const [open] = await tx.select().from(schema.approvalRequests).where(and(eq(schema.approvalRequests.entityId, id), eq(schema.approvalRequests.kind, "refund"), eq(schema.approvalRequests.status, "pending")));
      if (open) throw new Error(`A refund request (${open.ref}) is already open`);
      const [sp] = await tx.select().from(schema.supplierPayments).where(and(eq(schema.supplierPayments.bookingId, id), eq(schema.supplierPayments.status, "settled")));
      const supplierPaid = sp?.amount ?? 0;
      const clearedReceived = (await tx.select({ total: sql<number>`coalesce(sum(${schema.payments.amount}),0)::bigint`.mapWith(Number) }).from(schema.payments).where(and(eq(schema.payments.bookingId, id), isNotNull(schema.payments.clearedOn))))[0].total;
      if (clientFee > clearedReceived) throw new Error(`The fee you keep can't be more than the SAR ${sar(clearedReceived)} the client paid`);
      if (supplierFee > supplierPaid) throw new Error(`The supplier's penalty can't be more than the SAR ${sar(supplierPaid)} paid to the supplier`);
      // The customer leg is money out now; the supplier leg is what we get back (possibly later).
      const customerAmount = Math.max(0, clearedReceived - clientFee);
      const supplierAmount = supStatus === "waived" ? 0 : Math.max(0, supplierPaid - supplierFee);
      const defAcct = b.account ?? await primaryAccountKey(); // the sale may carry no account (pay-later); fall back to the primary bank
      const payload = {
        reason,
        customer: { amount: customerAmount, method: custMethod, account: custMethod === "transfer" || custMethod === "card" ? (optStr(fd, "custAccount") ?? defAcct) : null,
          holderId: custMethod === "cash" ? optStr(fd, "custHolder") : null, date: custDate, clientFee },
        supplier: { status: supStatus, method: supMethod, amount: supplierAmount, fee: supStatus === "waived" ? supplierPaid : supplierFee,
          account: supMethod === "bank" ? (optStr(fd, "supAccount") ?? defAcct) : null, portalId: supMethod === "credit" ? (optStr(fd, "supPortal") ?? sp?.portalId ?? null) : null,
          dueDate: supStatus === "due" ? (isIsoDate(str(fd, "supDueDate")) ? str(fd, "supDueDate") : null) : null,
          receivedDate: supStatus === "received" ? (isIsoDate(str(fd, "supReceivedDate")) ? str(fd, "supReceivedDate") : custDate) : null },
      };
      const r = await createApproval(tx, { kind: "refund", entityType: "booking", entityId: id, title: `Refund ${b.ref} · ${b.passengers}`, amount: b.sellPrice, reason, requestedBy: u.id, payload, forceApproval: str(fd, "sendForApproval") === "on" });
      await flash(r.status === "approved" ? `${b.ref} refunded` : `Refund request ${r.ref} sent`);
    });
  } catch (e) { return toState(e); }
  revalidatePath("/adminwork", "layout");
  redirect(`/adminwork/sales/${id}`);
}

/** Mark a pending supplier refund as received — posts the money back (bank or credit line) and closes the reminder. */
export async function supplierRefundReceived(_: ActionState, fd: FormData): Promise<ActionState> {
  const u = await requireUser();
  if (!can(u, "finance.reconcile")) return { error: "Only finance can settle a supplier refund" };
  const refundId = str(fd, "refundId"), bookingId = str(fd, "bookingId");
  if (!isUuid(refundId)) return { error: "Refund not found" };
  const method = (str(fd, "method") === "credit" ? "credit" : "bank") as "bank" | "credit";
  const date = isIsoDate(str(fd, "date")) ? str(fd, "date") : riyadhDate();
  try {
    const amount = Math.max(0, toHalalas(optStr(fd, "amount") ?? "0"));
    const { markSupplierReceived } = await import("@/lib/refunds");
    await db.transaction((tx) => markSupplierReceived(tx, refundId, {
      method, amount, account: method === "bank" ? optStr(fd, "account") : null, portalId: method === "credit" ? optStr(fd, "portalId") : null, date,
    }, u.id));
    await flash("Supplier refund recorded");
  } catch (e) { return toState(e); }
  revalidatePath("/adminwork", "layout");
  if (isUuid(bookingId)) redirect(`/adminwork/sales/${bookingId}`);
  return null;
}

/**
 * Confirm or correct how an older flight ticket was bought. Tickets recorded before the IATA/Direct
 * choice existed were all marked "via BSP"; a director reviews each and either confirms it really is
 * IATA, or switches it to a direct supplier cost so it leaves the IATA balance and can be paid.
 */
export async function reviewFlightSettlement(_: ActionState, fd: FormData): Promise<ActionState> {
  const u = await requireUser();
  if (!can(u, "finance.reconcile")) return { error: "Only a director can change how a ticket was settled" };
  const id = str(fd, "id"), choice = str(fd, "choice");
  if (choice !== "bsp" && choice !== "direct") return { error: "Choose IATA (BSP) or direct" };
  try {
    await loadScopedBooking(u, id);
    await db.transaction(async (tx) => {
      const [b] = await tx.select().from(schema.bookings).where(eq(schema.bookings.id, id)).for("update");
      if (!b) throw new Error("Sale not found");
      if (b.serviceType !== "flight") throw new Error("This only applies to flight tickets");
      if (b.bspClosingId) throw new Error("This ticket is already locked into a BSP closing and can't be re-routed");
      const [sp] = await tx.select().from(schema.supplierPayments).where(and(eq(schema.supplierPayments.bookingId, id), inArray(schema.supplierPayments.status, ["settled", "pending_approval"])));
      if (sp) throw new Error("This ticket already has a supplier payment — undo it before changing the route");
      const viaBsp = choice === "bsp";
      if (b.viaBsp === viaBsp && b.supplierReviewed) return;
      await tx.update(schema.bookings).set({ viaBsp, supplierPaid: false, supplierReviewed: true, updatedAt: new Date() }).where(eq(schema.bookings.id, id));
      await audit(tx, { actorId: u.id, action: "booking.settlement", entityType: "booking", entityId: id, entityRef: b.ref,
        summary: viaBsp ? `Confirmed ${b.ref} is bought through IATA (BSP)` : `Moved ${b.ref} off IATA — ${b.supplier ?? "supplier"} cost to settle directly` });
    });
    await flash(choice === "bsp" ? "Confirmed — stays in the IATA closing" : "Moved to a direct supplier cost");
  } catch (e) { return toState(e); }
  revalidatePath("/adminwork", "layout");
  redirect(`/adminwork/sales/${id}`);
}

/** Director/finance: change the supplier, revert a payment to "not paid", and/or schedule "pay in N days". */
export async function editSupplierCost(_: ActionState, fd: FormData): Promise<ActionState> {
  const u = await requireUser();
  if (!can(u, "finance.reconcile")) return { error: "You can't edit the supplier cost" };
  const id = str(fd, "id");
  try {
    await loadScopedBooking(u, id);
    await db.transaction(async (tx) => {
      const [b] = await tx.select().from(schema.bookings).where(eq(schema.bookings.id, id)).for("update");
      if (!b) throw new Error("Sale not found");
      if (b.netCost <= 0) throw new Error("This sale has no supplier cost to edit");
      if (b.viaBsp) throw new Error("A BSP ticket is settled through the IATA closing, not here");

      // 1. Supplier name — keep a live payment's label in sync.
      const newSup = optStr(fd, "supplierName")?.slice(0, 100) ?? null;
      if (newSup !== b.supplier) {
        await tx.update(schema.bookings).set({ supplier: newSup, updatedAt: new Date() }).where(eq(schema.bookings.id, id));
        await tx.update(schema.supplierPayments).set({ supplier: newSup ?? "—" }).where(and(eq(schema.supplierPayments.bookingId, id), inArray(schema.supplierPayments.status, ["settled", "pending_approval"])));
        await audit(tx, { actorId: u.id, action: "booking.corrected", entityType: "booking", entityId: id, entityRef: b.ref, summary: `Changed supplier on ${b.ref}: ${b.supplier ?? "—"} → ${newSup ?? "—"}`, changes: { supplier: { from: b.supplier, to: newSup } } });
      }

      // 2. Revert a recorded payment to "not paid" (director only; restores bank/portal/partner).
      const [openSp] = await tx.select().from(schema.supplierPayments).where(and(eq(schema.supplierPayments.bookingId, id), inArray(schema.supplierPayments.status, ["settled", "pending_approval"])));
      const wasPaidOrPending = b.supplierPaid || !!openSp;
      const markUnpaid = str(fd, "markUnpaid") === "1";
      if (markUnpaid && wasPaidOrPending) {
        if (!u.isDirector) throw new Error("Only a director can mark a paid supplier cost as unpaid");
        const [fresh] = await tx.select().from(schema.bookings).where(eq(schema.bookings.id, id)).for("update");
        await unpaySupplier(tx, fresh, u.id);
      }

      // 3. "Pay in N days" schedule — only meaningful while unpaid.
      const nowUnpaid = (markUnpaid && wasPaidOrPending) || !wasPaidOrPending;
      if (nowUnpaid) {
        const days = Number(str(fd, "payInDays"));
        let due: string | null | undefined;
        if (str(fd, "clearSchedule") === "1") due = null;
        else if (Number.isFinite(days) && days > 0) due = addDays(riyadhDate(), Math.min(Math.round(days), 365));
        if (due !== undefined && due !== b.supplierPayDue) {
          await tx.update(schema.bookings).set({ supplierPayDue: due, updatedAt: new Date() }).where(eq(schema.bookings.id, id));
          await audit(tx, { actorId: u.id, action: "supplier.scheduled", entityType: "booking", entityId: id, entityRef: b.ref, summary: due ? `Scheduled supplier payment on ${b.ref} for ${due}` : `Cleared the supplier payment schedule on ${b.ref}` });
        }
      } else if (b.supplierPayDue) {
        await tx.update(schema.bookings).set({ supplierPayDue: null }).where(eq(schema.bookings.id, id));
      }
    });
    await flash("Supplier cost updated");
  } catch (e) { return toState(e); }
  revalidatePath("/adminwork", "layout");
  redirect(`/adminwork/sales/${id}`);
}

/** Put a booking's supplier cost on a portal's weekly cycle (iTrip) instead of paying/drawing credit now. */
export async function addSupplierToCycle(_: ActionState, fd: FormData): Promise<ActionState> {
  const u = await requireUser();
  if (!can(u, "finance.reconcile")) return { error: "You can't record supplier costs" };
  const id = str(fd, "id"), portalId = str(fd, "portalId");
  if (!isUuid(portalId)) return { error: "Choose which portal" };
  try {
    await loadScopedBooking(u, id);
    await db.transaction(async (tx) => {
      const [b] = await tx.select().from(schema.bookings).where(eq(schema.bookings.id, id)).for("update");
      if (!b) throw new Error("Sale not found");
      await putOnCycle(tx, b, portalId, u.id);
    });
    await flash("Added to the portal's weekly cycle");
  } catch (e) { return toState(e); }
  revalidatePath("/adminwork", "layout");
  redirect(`/adminwork/sales/${id}`);
}

export async function paySupplier(_: ActionState, fd: FormData): Promise<ActionState> {
  const u = await requireUser();
  if (!can(u, "finance.reconcile")) return { error: "You can't record supplier payments" };
  const id = str(fd, "id"), source = str(fd, "source");
  try {
    await loadScopedBooking(u, id);
    if (source === "partner" && !u.partnerId) throw new Error("Only a partner can record a partner-paid supplier cost");
    const normSource = source === "partner" ? "partner" : source === "portal" ? "portal" : "bank";
    let pending = false;
    await db.transaction(async (tx) => {
      const [b] = await tx.select().from(schema.bookings).where(eq(schema.bookings.id, id)).for("update");
      if (!b) throw new Error("Sale not found");
      const r = await recordSupplierPayment(tx, b, { source: normSource, account: str(fd, "account") || "retail", partnerId: optStr(fd, "partnerId"), portalId: optStr(fd, "portalId"), method: str(fd, "method") || "transfer", reference: optStr(fd, "reference"), recordedBy: u.id, forceApproval: str(fd, "sendForApproval") === "on" });
      pending = r.pending;
    });
    await flash(!pending ? "Supplier marked paid" : "Sent to the directors to approve");
  } catch (e) { return toState(e); }
  revalidatePath("/adminwork", "layout");
  redirect(`/adminwork/sales/${id}`);
}

/**
 * Correct an issued sale's figures and details (net cost, selling price, supplier, PNR, ticket numbers,
 * traveller names/passports) without a full refund. Manager-only. A small change (margin moves less than the
 * settings limit) applies immediately and is audited; a bigger change is proposed to a director to approve.
 * Blocked once the sale is inside a signed Day-25 settlement.
 */
export async function correctSale(_: ActionState, fd: FormData): Promise<ActionState> {
  const u = await requireUser();
  if (!can(u, "sales.edit")) return { error: "Only a manager can correct an issued sale" };
  const id = str(fd, "id");
  const { assertCorrectable, applySaleEdit, marginDelta } = await import("@/lib/sale-edit");
  try {
    await loadScopedBooking(u, id);
    const s = await getSettings();
    // Build the patch from whichever fields were submitted. A money field left blank means "leave it".
    const patch: import("@/lib/sale-edit").SaleEditPatch = {};
    if (optStr(fd, "netCost")) patch.netCost = toHalalas(str(fd, "netCost"));
    if (optStr(fd, "sellPrice")) patch.sellPrice = toHalalas(str(fd, "sellPrice"));
    if (fd.has("supplier")) patch.supplier = optStr(fd, "supplier")?.slice(0, 100) ?? null;
    if (fd.has("pnr")) patch.pnr = optStr(fd, "pnr")?.slice(0, 20).toUpperCase() ?? null;
    if (fd.has("ticketNumbers")) patch.ticketNumbers = optStr(fd, "ticketNumbers")?.slice(0, 1000) ?? null;
    // Broader corrections: who it's for, what it is, the dates, and who's credited with it.
    if (optStr(fd, "clientId") && isUuid(str(fd, "clientId"))) patch.clientId = str(fd, "clientId");
    if (optStr(fd, "serviceType") && ["flight", "hotel", "visa", "package", "transport", "event", "other"].includes(str(fd, "serviceType"))) patch.serviceType = str(fd, "serviceType");
    if (fd.has("description")) patch.description = optStr(fd, "description")?.slice(0, 1000) ?? null;
    if (fd.has("travelDate")) patch.travelDate = isIsoDate(str(fd, "travelDate")) ? str(fd, "travelDate") : null;
    if (optStr(fd, "businessDate") && isIsoDate(str(fd, "businessDate"))) patch.businessDate = str(fd, "businessDate");
    if (optStr(fd, "soldBy") && isUuid(str(fd, "soldBy"))) {
      const [seller] = await db.select({ id: schema.users.id }).from(schema.users).where(and(eq(schema.users.id, str(fd, "soldBy")), eq(schema.users.active, true)));
      if (seller) patch.soldBy = seller.id;
    }
    if (fd.has("dueDate")) patch.dueDate = isIsoDate(str(fd, "dueDate")) ? str(fd, "dueDate") : null;
    if (optStr(fd, "commissionPct") !== null) { const pctNum = Number(str(fd, "commissionPct")); if (Number.isFinite(pctNum) && pctNum >= 0 && pctNum <= 100) patch.commissionBps = Math.round(pctNum * 100); }
    if (optStr(fd, "vatAmount") !== null) patch.vatAmount = toHalalas(str(fd, "vatAmount"));
    if (fd.has("viaBsp")) patch.viaBsp = str(fd, "viaBsp") === "1" || str(fd, "viaBsp") === "on";
    const reason = optStr(fd, "reason")?.slice(0, 1000) ?? "";

    let outcome = "";
    await db.transaction(async (tx) => {
      const [b] = await tx.select().from(schema.bookings).where(eq(schema.bookings.id, id)).for("update");
      if (!b) throw new Error("Sale not found");
      // Traveller edits (names/passports) use the same validation as a new sale.
      if (optStr(fd, "travellers")) {
        let raw: unknown = null;
        try { raw = JSON.parse(str(fd, "travellers")); } catch { throw new Error("Something went wrong with the traveller details. Reload and try again"); }
        const r = cleanTravellers(patch.serviceType ?? b.serviceType, raw, riyadhDate());
        if (!r.ok) throw new Error(r.error);
        patch.travellers = r.travellers;
      }
      await assertCorrectable(tx, b, patch);
      const delta = Math.abs(marginDelta(b, patch));
      const touchesMoney = patch.netCost !== undefined || patch.sellPrice !== undefined;
      if (touchesMoney && delta >= s.saleEditMarginLimit) {
        // Big change: a director signs off before it lands. The sale keeps its current figures until then.
        const r = await createApproval(tx, { kind: "sale_edit", entityType: "booking", entityId: b.id,
          title: `Correct ${b.ref} · margin ${sar(b.sellPrice - b.netCost)} → ${sar((patch.sellPrice ?? b.sellPrice) - (patch.netCost ?? b.netCost))}`,
          amount: patch.sellPrice ?? b.sellPrice, reason: reason || `Correction to ${b.ref}`, requestedBy: u.id, payload: patch, forceApproval: str(fd, "sendForApproval") === "on" });
        outcome = r.status === "approved" ? "Sale corrected" : `Correction sent to a director to approve (${r.ref})`;
        return;
      }
      const changed = await applySaleEdit(tx, b, patch, u.id, "direct");
      outcome = changed ? "Sale corrected" : "Nothing to change";
    });
    await flash(outcome);
  } catch (e) { return toState(e); }
  revalidatePath("/adminwork", "layout");
  redirect(`/adminwork/sales/${id}`);
}
