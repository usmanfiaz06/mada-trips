"use server";
import { revalidatePath } from "next/cache";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { requirePerm } from "@/lib/auth";
import { audit } from "@/lib/audit";
import { toHalalas, sar } from "@/lib/money";
import { riyadhDate } from "@/lib/dates";
import { flash, str, optStr, toState, type ActionState } from "@/lib/actions";
import { getSettings, setSetting } from "@/lib/settings";
import { proposeGovernance } from "@/lib/governance";
import { isIsoDate, isUuid } from "@/lib/security";
import { settleBspClosing } from "@/lib/bsp";
import { accountNames, isValidAccount, primaryAccountKey, uniqueAccountKey } from "@/lib/accounts";
import { proposeCashMove } from "@/lib/cash";
import { cashOnHand, cashPosition } from "@/lib/finance";

/** Validate an optional "which partner did this" id — must be a real partner, or nothing. */
async function validPartner(id: string | null): Promise<string | null> {
  if (!id) return null;
  if (!isUuid(id)) throw new Error("Choose who made the transaction");
  const [p] = await db.select({ id: schema.partners.id }).from(schema.partners).where(eq(schema.partners.id, id));
  if (!p) throw new Error("Choose who made the transaction");
  return p.id;
}

export async function clearPayments(_: ActionState, fd: FormData): Promise<ActionState> {
  const u = await requirePerm("finance.reconcile");
  const ids = fd.getAll("ids").map(String).filter((x) => /^[0-9a-f-]{36}$/.test(x));
  const date = str(fd, "clearedOn");
  if (!ids.length) return { error: "Tick the receipts that appear on the bank statement" };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { error: "Pick the date the funds cleared" };
  if (date > riyadhDate()) return { error: "Funds can't clear in the future" };
  try {
    const n = await db.transaction(async (tx) => {
      // Lock only the payment rows — FOR UPDATE can't be applied across the nullable side of a LEFT JOIN,
      // so booking refs (just for the audit note) are fetched separately below.
      const rows = await tx.select().from(schema.payments)
        .where(and(inArray(schema.payments.id, ids), isNull(schema.payments.clearedOn))).for("update");
      if (!rows.length) return 0;
      // Compare against the real day the money came in (collectedAt), not the business day — a receipt
      // entered after the 10 PM close is booked to the next business day, so businessDate can sit a day
      // ahead of today and would otherwise make the receipt impossible to clear until the calendar catches up.
      if (rows.some((r) => date < riyadhDate(r.collectedAt))) throw new Error("A receipt can't clear before it was collected");
      // Can't clear a receipt whose sale has been voided or refunded — it's off the books.
      const closedIds = new Set((await tx.select({ id: schema.bookings.id }).from(schema.bookings)
        .where(and(inArray(schema.bookings.id, [...new Set(rows.map((r) => r.bookingId).filter((x): x is string => !!x))]), inArray(schema.bookings.status, ["void", "refunded"])))).map((b) => b.id));
      if (closedIds.size && rows.some((r) => r.bookingId && closedIds.has(r.bookingId))) throw new Error("One of these sales has been voided or refunded. Refresh the page and try again");
      await tx.update(schema.payments).set({ clearedOn: date, clearedBy: u.id }).where(and(inArray(schema.payments.id, rows.map((r) => r.id)), isNull(schema.payments.clearedOn)));
      const bookingIds = [...new Set(rows.map((r) => r.bookingId).filter((x): x is string => !!x))];
      const refs = new Map<string, string>();
      if (bookingIds.length) {
        for (const bk of await tx.select({ id: schema.bookings.id, ref: schema.bookings.ref }).from(schema.bookings).where(inArray(schema.bookings.id, bookingIds))) refs.set(bk.id, bk.ref);
      }
      const names = await accountNames();
      for (const r of rows) {
        const ref = r.bookingId ? refs.get(r.bookingId) ?? null : null;
        await audit(tx, { actorId: u.id, action: "payment.cleared", entityType: "booking", entityId: r.bookingId, entityRef: ref, summary: `Marked ${sar(r.amount)} for ${ref ?? "receipt"} as cleared in the ${names[r.account] ?? r.account} account on ${date}` });
      }
      return rows.length;
    });
    revalidatePath("/adminwork/finance");
    return { ok: `${n} receipt${n === 1 ? "" : "s"} marked as cleared on ${date}` };
  } catch (e) { return toState(e); }
}

export async function addBsp(_: ActionState, fd: FormData): Promise<ActionState> {
  const u = await requirePerm("finance.reconcile");
  try {
    const amount = toHalalas(str(fd, "amount"));
    const period = str(fd, "period").slice(0, 40), dueDate = str(fd, "dueDate");
    if (!period || !isIsoDate(dueDate) || amount <= 0) throw new Error("Fill period, due date and amount");
    const account = (await isValidAccount(str(fd, "account"))) ? str(fd, "account") : await primaryAccountKey();
    await db.transaction(async (tx) => {
      const [b] = await tx.insert(schema.bspObligations).values({ period, dueDate, amount, account, note: optStr(fd, "note"), createdBy: u.id }).returning();
      await audit(tx, { actorId: u.id, action: "bsp.added", entityType: "bsp", entityId: b.id, entityRef: period, summary: `Added BSP debit ${period}: SAR ${sar(amount)} due ${dueDate}` });
    });
  } catch (e) { return toState(e); }
  revalidatePath("/adminwork/finance");
  return { ok: "BSP debit added" };
}

export async function payBsp(_: ActionState, fd: FormData): Promise<ActionState> {
  const u = await requirePerm("finance.reconcile");
  const id = str(fd, "id"), paidOn = str(fd, "paidOn") || riyadhDate();
  if (!isUuid(id)) return { error: "Not found" };
  if (!isIsoDate(paidOn) || paidOn > riyadhDate()) return { error: "Pick the date it was debited (not in the future)" };
  try {
    await db.transaction(async (tx) => {
      const [b] = await tx.select().from(schema.bspObligations).where(eq(schema.bspObligations.id, id)).for("update");
      if (!b || b.status === "paid") throw new Error("Already paid");
      await tx.update(schema.bspObligations).set({ status: "paid", paidOn }).where(eq(schema.bspObligations.id, id));
      // The debit is paid out of the IATA reserve, so what's held goes down by the same amount.
      const s = await getSettings(tx);
      const held = Math.max(0, s.iataReserveHeld - b.amount);
      if (held !== s.iataReserveHeld) await setSetting(tx, "iataReserveHeld", held, u.id);
      await audit(tx, { actorId: u.id, action: "bsp.paid", entityType: "bsp", entityId: id, entityRef: b.period, summary: `BSP ${b.period} debited: SAR ${sar(b.amount)} on ${paidOn}` });
    });
  } catch (e) { return toState(e); }
  await flash("BSP debit recorded");
  revalidatePath("/adminwork", "layout");
  return null;
}

export async function updateBank(_: ActionState, fd: FormData): Promise<ActionState> {
  const u = await requirePerm("settings.manage");
  const key = str(fd, "key");
  let proposed = "";
  try {
    const [before] = await db.select().from(schema.bankAccounts).where(eq(schema.bankAccounts.key, key));
    if (!before) throw new Error("Unknown account");
    const bank = optStr(fd, "bank")?.slice(0, 80) ?? null, iban = optStr(fd, "iban")?.replace(/\s/g, "").toUpperCase().slice(0, 34) ?? null;
    if (iban && !/^SA\d{22}$/.test(iban)) throw new Error("Enter a Saudi IBAN (SA followed by 22 digits)");
    if (!str(fd, "openingBalance")) throw new Error("Enter the opening balance");
    const openingBalance = toHalalas(str(fd, "openingBalance"));
    const { diff } = await import("@/lib/audit");
    await db.transaction(async (tx) => {
      const patch = { bank, iban };
      const changes = diff(before, patch);
      if (Object.keys(changes).length) {
        await tx.update(schema.bankAccounts).set(patch).where(eq(schema.bankAccounts.key, key));
        await audit(tx, { actorId: u.id, action: "bank.updated", entityType: "bank", entityRef: before.name, summary: `Updated ${before.name} account details`, changes });
      }
      // The opening balance feeds cash position and the settlement, so it changes only when every other director agrees.
      if (openingBalance !== before.openingBalance) {
        proposed = (await proposeGovernance(tx, u.id, `${before.name}: opening balance SAR ${sar(before.openingBalance)} → SAR ${sar(openingBalance)}`,
          { type: "opening_balance", key, name: before.name, from: before.openingBalance, to: openingBalance })).ref;
      }
    });
  } catch (e) { return toState(e); }
  revalidatePath("/adminwork/finance");
  return { ok: proposed ? `Saved. The opening balance change was sent to the other directors as ${proposed}` : "Saved" };
}

export async function settleBsp(_: ActionState, fd: FormData): Promise<ActionState> {
  const u = await requirePerm("finance.reconcile");
  const source = str(fd, "source") === "partner" ? "partner" : "bank";
  const start = str(fd, "start"), end = str(fd, "end");
  if (!isIsoDate(start) || !isIsoDate(end)) return { error: "Bad BSP period" };
  try {
    if (source === "partner" && !u.partnerId) throw new Error("Only a partner can record a partner-paid BSP settlement");
    await db.transaction(async (tx) => {
      await settleBspClosing(tx, { periodStart: start, periodEnd: end, source, account: str(fd, "account") || "corporate", partnerId: optStr(fd, "partnerId"), reference: optStr(fd, "reference"), settledBy: u.id });
    });
  } catch (e) { return toState(e); }
  revalidatePath("/adminwork", "layout");
  return { ok: source === "partner" ? "Sent to the other directors to approve" : "IATA BSP marked paid" };
}

export async function addBankTxn(_: ActionState, fd: FormData): Promise<ActionState> {
  const u = await requirePerm("finance.reconcile");
  const account = str(fd, "account");
  // A deposit the bank gave us (card/account cashback or reward) is money in, but it's income — not a
  // partner's cash — so it's recorded as its own kind and the partner attribution is dropped.
  const isCashback = str(fd, "kind") === "deposit" && str(fd, "cashback") === "on";
  const kind = isCashback ? "cashback" : str(fd, "kind");
  const date = str(fd, "date") || riyadhDate();
  if (!(await isValidAccount(account))) return { error: "Choose the bank account" };
  if (!["deposit", "withdrawal", "adjustment", "cashback"].includes(kind)) return { error: "Choose deposit or withdrawal" };
  if (!isIsoDate(date) || date > riyadhDate()) return { error: "Pick a valid date (not in the future)" };
  try {
    const amount = toHalalas(str(fd, "amount"));
    if (amount <= 0) return { error: "Enter an amount" };
    const direction = kind === "withdrawal" || kind === "adjustment" ? "out" as const : "in" as const;
    const note = optStr(fd, "note")?.slice(0, 200) ?? null;
    const partnerId = isCashback ? null : await validPartner(optStr(fd, "partnerId"));
    const names = await accountNames();
    const ref = await db.transaction((tx) => proposeCashMove(tx, u.id,
      `${isCashback ? "Cashback into" : kind === "deposit" ? "Deposit into" : "Withdrawal from"} ${names[account] ?? account} · SAR ${sar(amount)}`,
      { op: "txn", account, direction, kind, amount, note, date, partnerId }, amount, str(fd, "sendForApproval") === "on"));
    revalidatePath("/adminwork", "layout");
    return { ok: ref.status === "approved" ? `Recorded (${ref.ref})` : `Sent to the directors to approve (${ref.ref})` };
  } catch (e) { return toState(e); }
}

/**
 * Reconcile / correct a bank account's balance. A director (anyone with finance.reconcile) states what the
 * account REALLY holds — read off the bank app/statement — or posts a direct correction; we book the
 * difference as a dated "adjustment" so the computed balance matches reality. It runs through the cash-approval
 * route, so a director's own correction applies at once and is fully recorded (approval AP-… + audit entry +
 * an adjustment line in the account's movements); anyone else's waits for a director. A large correction needs
 * an explicit confirmation tick — the one caution we insist on before money on the books is changed by hand.
 */
export async function reconcileBank(_: ActionState, fd: FormData): Promise<ActionState> {
  const u = await requirePerm("finance.reconcile");
  const account = str(fd, "account");
  const mode = str(fd, "mode") === "adjust" ? "adjust" : "balance";
  const date = str(fd, "date") || riyadhDate();
  const reason = optStr(fd, "reason")?.slice(0, 200) ?? null;
  if (!(await isValidAccount(account))) return { error: "Choose the bank account" };
  if (!isIsoDate(date) || date > riyadhDate()) return { error: "Pick a valid date (not in the future)" };
  if (!reason || reason.trim().length < 3) return { error: "Add a short reason so the correction is on record" };
  try {
    const acctName = (await accountNames())[account] ?? account;
    const current = (await cashPosition()).accounts.find((a) => a.key === account)?.balance ?? 0;
    let direction: "in" | "out"; let amount: number; let note: string; let title: string;
    if (mode === "balance") {
      const rawTarget = str(fd, "target");
      if (!rawTarget) return { error: "Enter the actual balance shown by the bank" };
      const target = toHalalas(rawTarget);
      const delta = target - current;
      if (delta === 0) return { error: `${acctName} already shows SAR ${sar(current)} — nothing to reconcile` };
      direction = delta > 0 ? "in" : "out";
      amount = Math.abs(delta);
      note = `Reconciled to SAR ${sar(target)} (was SAR ${sar(current)}) — ${reason.trim()}`;
      title = `Reconcile ${acctName} to SAR ${sar(target)}`;
    } else {
      const dir = str(fd, "direction");
      if (dir !== "in" && dir !== "out") return { error: "Choose whether to increase or decrease the balance" };
      amount = toHalalas(str(fd, "amount"));
      if (amount <= 0) return { error: "Enter the adjustment amount" };
      direction = dir;
      note = `Adjustment ${direction === "in" ? "+" : "−"}SAR ${sar(amount)} — ${reason.trim()}`;
      title = `Adjust ${acctName} ${direction === "in" ? "up" : "down"} by SAR ${sar(amount)}`;
    }
    // The one caution: a large correction (≥ SAR 5,000, or ≥ 25% of the current balance) needs a confirm tick.
    const big = amount >= 500_000 || (current > 0 && amount >= current * 0.25);
    if (big && str(fd, "confirm") !== "on") {
      return { error: `This changes ${acctName} by SAR ${sar(amount)}. Tick “I've checked the bank” to confirm.` };
    }
    const ref = await db.transaction((tx) => proposeCashMove(tx, u.id, title,
      { op: "txn", account, direction, kind: "adjustment", amount, note, date, partnerId: null }, amount, str(fd, "sendForApproval") === "on"));
    revalidatePath("/adminwork", "layout");
    return { ok: ref.status === "approved" ? `${acctName} reconciled · ${ref.ref}` : `Sent to the directors to approve · ${ref.ref}` };
  } catch (e) { return toState(e); }
}

/** Validate a "which staff member" id — must be a real, active user. */
async function validUser(id: string | null): Promise<string> {
  if (!id || !isUuid(id)) throw new Error("Choose the staff member");
  const [uu] = await db.select({ id: schema.users.id }).from(schema.users).where(and(eq(schema.users.id, id), eq(schema.users.active, true)));
  if (!uu) throw new Error("Choose the staff member");
  return uu.id;
}

/** Hand physical cash from one staff member to another. Realised money just changes hands; fully logged. */
export async function handCash(_: ActionState, fd: FormData): Promise<ActionState> {
  const u = await requirePerm("finance.reconcile");
  const date = str(fd, "date") || riyadhDate();
  if (!isIsoDate(date) || date > riyadhDate()) return { error: "Pick a valid date (not in the future)" };
  try {
    const fromUser = await validUser(str(fd, "fromUser"));
    const toUser = await validUser(str(fd, "toUser"));
    if (fromUser === toUser) return { error: "Hand the cash to a different person" };
    const amount = toHalalas(str(fd, "amount"));
    if (amount <= 0) return { error: "Enter the amount handed over" };
    const note = optStr(fd, "note")?.slice(0, 200) ?? null;
    await db.transaction(async (tx) => {
      const held = (await cashOnHand(tx)).find((h) => h.userId === fromUser)?.balance ?? 0;
      if (amount > held) throw new Error(`They only hold ${sar(held)} in cash`);
      const names = Object.fromEntries((await tx.select({ id: schema.users.id, name: schema.users.name }).from(schema.users).where(inArray(schema.users.id, [fromUser, toUser]))).map((x) => [x.id, x.name]));
      await tx.insert(schema.cashLedger).values({ kind: "handover", fromUser, toUser, amount, note, entryDate: date, recordedBy: u.id });
      await audit(tx, { actorId: u.id, action: "cash.handover", entityType: "cash", entityRef: names[fromUser] ?? fromUser,
        summary: `Cash handover · SAR ${sar(amount)} from ${names[fromUser]} to ${names[toUser]}${note ? ` · ${note}` : ""}` });
    });
    revalidatePath("/adminwork", "layout");
    return { ok: "Cash handover recorded" };
  } catch (e) { return toState(e); }
}

/** Deposit a staff member's physical cash into a company bank. Moves it from cash-on-hand into the bank. */
export async function depositCash(_: ActionState, fd: FormData): Promise<ActionState> {
  const u = await requirePerm("finance.reconcile");
  const account = str(fd, "account");
  const date = str(fd, "date") || riyadhDate();
  if (!(await isValidAccount(account))) return { error: "Choose the bank account" };
  if (!isIsoDate(date) || date > riyadhDate()) return { error: "Pick a valid date (not in the future)" };
  try {
    const fromUser = await validUser(str(fd, "fromUser"));
    const amount = toHalalas(str(fd, "amount"));
    if (amount <= 0) return { error: "Enter the amount deposited" };
    const note = optStr(fd, "note")?.slice(0, 200) ?? null;
    const names = await accountNames();
    await db.transaction(async (tx) => {
      const held = (await cashOnHand(tx)).find((h) => h.userId === fromUser)?.balance ?? 0;
      if (amount > held) throw new Error(`They only hold ${sar(held)} in cash`);
      const [who] = await tx.select({ name: schema.users.name }).from(schema.users).where(eq(schema.users.id, fromUser));
      await tx.insert(schema.cashLedger).values({ kind: "deposit", fromUser, toAccount: account, amount, note, entryDate: date, recordedBy: u.id });
      await audit(tx, { actorId: u.id, action: "cash.deposit", entityType: "cash", entityRef: names[account] ?? account,
        summary: `Cash deposit · SAR ${sar(amount)} from ${who?.name ?? "staff"} into ${names[account] ?? account}${note ? ` · ${note}` : ""}` });
    });
    revalidatePath("/adminwork", "layout");
    return { ok: "Cash deposit recorded" };
  } catch (e) { return toState(e); }
}

export async function transferFunds(_: ActionState, fd: FormData): Promise<ActionState> {
  const u = await requirePerm("finance.reconcile");
  const from = str(fd, "from"), to = str(fd, "to");
  const date = str(fd, "date") || riyadhDate();
  if (!(await isValidAccount(from)) || !(await isValidAccount(to))) return { error: "Choose both accounts" };
  if (from === to) return { error: "Choose two different accounts" };
  if (!isIsoDate(date) || date > riyadhDate()) return { error: "Pick a valid date (not in the future)" };
  try {
    const amount = toHalalas(str(fd, "amount"));
    if (amount <= 0) return { error: "Enter an amount" };
    const note = optStr(fd, "note")?.slice(0, 200) ?? null;
    const partnerId = await validPartner(optStr(fd, "partnerId"));
    const names = await accountNames();
    const fromName = names[from] ?? from, toName = names[to] ?? to;
    // A transfer only moves money between the company's own banks — total cash is unchanged and no outside
    // party is involved — so it applies immediately. (Deposits and withdrawals bring money in or out, so those
    // still go through a director's approval.) Recorded as two matching bank movements, out of one and into
    // the other, and audited.
    await db.transaction(async (tx) => {
      await tx.insert(schema.bankTransactions).values([
        { account: from, direction: "out", kind: "transfer", amount, counterparty: to, note, partnerId, txnDate: date, recordedBy: u.id },
        { account: to, direction: "in", kind: "transfer", amount, counterparty: from, note, partnerId, txnDate: date, recordedBy: u.id },
      ]);
      await audit(tx, { actorId: u.id, action: "bank.transfer", entityType: "bank", entityRef: `${fromName} → ${toName}`,
        summary: `Transferred SAR ${sar(amount)} from ${fromName} to ${toName}${note ? ` · ${note}` : ""}` });
    });
    revalidatePath("/adminwork/finance");
    return { ok: `Transferred SAR ${sar(amount)} from ${fromName} to ${toName}` };
  } catch (e) { return toState(e); }
}

/**
 * Add a new company bank account. Directors can do this from Banks & cash — the account then flows
 * automatically to every money surface (sales, receipts, supplier/BSP payouts, deposits, withdrawals,
 * transfers, expenses, settlement and reports) with no code change. A stable internal key is derived
 * from the name, and the account sorts after the existing ones.
 */
export async function addBankAccount(_: ActionState, fd: FormData): Promise<ActionState> {
  const u = await requirePerm("settings.manage");
  const name = str(fd, "name").slice(0, 80).trim();
  if (!name) return { error: "Name the account", fields: { name: "x" } };
  const bank = optStr(fd, "bank")?.slice(0, 80) ?? null;
  const iban = optStr(fd, "iban")?.replace(/\s/g, "").toUpperCase().slice(0, 34) ?? null;
  if (iban && !/^SA\d{22}$/.test(iban)) return { error: "Enter a Saudi IBAN (SA followed by 22 digits)", fields: { iban: "x" } };
  const openingDate = str(fd, "openingDate") && isIsoDate(str(fd, "openingDate")) ? str(fd, "openingDate") : riyadhDate();
  try {
    let openingBalance = 0;
    if (str(fd, "openingBalance")) openingBalance = toHalalas(str(fd, "openingBalance"));
    const key = await uniqueAccountKey(name);
    await db.transaction(async (tx) => {
      const [{ max }] = await tx.select({ max: sql<number>`coalesce(max(${schema.bankAccounts.sort}),0)::int`.mapWith(Number) }).from(schema.bankAccounts);
      await tx.insert(schema.bankAccounts).values({ key, name, bank, iban, openingBalance, openingDate, sort: max + 1 });
      await audit(tx, { actorId: u.id, action: "bank.added", entityType: "bank", entityRef: name,
        summary: `Added bank account ${name}${bank ? ` · ${bank}` : ""}${openingBalance ? ` · opening balance SAR ${sar(openingBalance)}` : ""}` });
    });
  } catch (e) { return toState(e); }
  revalidatePath("/adminwork", "layout");
  return { ok: `${name} added. It's now available everywhere money moves` };
}
