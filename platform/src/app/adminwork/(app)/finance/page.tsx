import Link from "next/link";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { Check, Clock, Landmark } from "lucide-react";
import { db, schema } from "@/db";
import { requirePerm, can } from "@/lib/auth";
import { getT } from "@/lib/i18n";
import { bankMovements, cashPosition } from "@/lib/finance";
import { portalBalances } from "@/lib/portals";
import { pendingSupplierRefunds } from "@/lib/refunds";
import { bspClosings } from "@/lib/bsp";
import { getSettings } from "@/lib/settings";
import { METHOD } from "@/lib/labels";
import { accountOptions, accountNames } from "@/lib/accounts";
import { daysBetween, fmtDate, riyadhDate } from "@/lib/dates";
import { amountInput, sar } from "@/lib/money";
import { Card, CardHead, Field, InkCard, Input, PageHeader, Select, cx } from "@/components/ui";
import { ActionForm, SubmitButton } from "@/components/client";
import { SunGauge } from "@/components/charts";
import { ClearTable } from "./clear-table";
import { AccountEditor, MovementsList } from "./finance-ui";
import { ReconcileCard } from "./reconcile-card";
import { ApprovalToggle } from "@/components/approval-toggle";
import { addBankAccount, addBankTxn, depositCash, handCash, settleBsp, transferFunds } from "./actions";

export const metadata = { title: "Banks & cash" };

export default async function FinancePage() {
  const u = await requirePerm("finance.view");
  const t = await getT();
  const L = t.locale;
  const today = riyadhDate();
  const [cash, s, uncleared] = await Promise.all([
    cashPosition(), getSettings(),
    db.select({ p: schema.payments, ref: schema.bookings.ref, client: schema.clients.name }).from(schema.payments)
      .leftJoin(schema.bookings, eq(schema.bookings.id, schema.payments.bookingId)).innerJoin(schema.clients, eq(schema.clients.id, schema.payments.clientId))
      // A voided or refunded sale's receipt can't be cleared — it's off the books.
      .where(and(isNull(schema.payments.clearedOn), sql`(${schema.payments.bookingId} IS NULL OR ${schema.bookings.status} NOT IN ('void','refunded'))`)).orderBy(schema.payments.collectedAt),
  ]);
  const movements = await Promise.all(cash.accounts.map(async (a) => ({ key: a.key, rows: await bankMovements(db, a.key, 60) })));
  const canRec = can(u, "finance.reconcile");
  const accOpts = await accountOptions();
  const accName = await accountNames();
  const bspRows = await bspClosings(db, s, 6);
  const partnerList = canRec ? await db.select({ id: schema.partners.id, name: schema.partners.name }).from(schema.partners).orderBy(schema.partners.sort) : [];
  const staff = canRec ? await db.select({ id: schema.users.id, name: schema.users.name }).from(schema.users).where(eq(schema.users.active, true)).orderBy(schema.users.name) : [];
  const portals = await portalBalances();
  const supplierRefunds = await pendingSupplierRefunds();

  return (
    <>
      <PageHeader eyebrow={t("Treasury")} title={t("Banks & cash")} subtitle={t("Each account is tracked separately. Receipts count toward the Day-25 settlement only after they clear in the bank.")} />
      <div className="grid gap-4 lg:grid-cols-3">
        {cash.accounts.map((a, i) => {
          const Tile = i === 0 ? InkCard : Card;
          return (
            <Tile key={a.key} className="flex flex-col">
              <div className="flex items-center justify-between"><span className={cx("text-[13px]", i === 0 ? "text-tile-ink-3" : "text-ink-3")}>{a.name}</span><Landmark className="size-4 opacity-50" /></div>
              <div className="figure mt-8 text-[48px]" dir="ltr">{sar(a.balance, { compact: true })}<span className="figure-unit">SAR</span></div>
              <div className={cx("mt-auto grid grid-cols-2 gap-3 border-t pt-4 text-[12.5px]", i === 0 ? "border-tile-line text-tile-ink-3" : "border-line text-ink-3")}>
                <div>{a.bank ?? "—"}<div className="num mt-0.5 truncate" dir="ltr">{a.iban ?? ""}</div></div>
                <div className="text-end">{t("Not cleared yet")}<div className={cx("num mt-0.5", i === 0 ? "text-tile-ink" : "text-ink")} dir="ltr">{sar(a.uncleared)}</div></div>
              </div>
            </Tile>
          );
        })}
        <Card>
          <CardHead title={t("IATA reserve")} hint={t("Held back for BSP auto-debits")} />
          <SunGauge value={s.iataReserveHeld} max={Math.max(1, cash.upcomingBsp)}>
            <div className="figure text-[34px]" dir="ltr">{sar(s.iataReserveHeld, { compact: true })}</div>
            <div className="text-[12px] text-ink-3">{t("held vs {v} due", { v: sar(cash.upcomingBsp, { compact: true }) })}</div>
          </SunGauge>
        </Card>
      </div>

      {portals.length > 0 && (
        <Card className="mt-4">
          <CardHead title={t("B2B portals")} hint={t("Prepaid funds and credit lines held with supplier platforms (TBO, iTrip).")} action={<Link href="/adminwork/portals" className="text-[13px] text-ink-3 hover:text-ink">{t("Manage")}</Link>} />
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {portals.map((p) => (
              <div key={p.id} className="rounded-2xl bg-surface-2 p-4 ring-1 ring-line">
                <div className="flex items-center justify-between text-[13px]"><span>{p.name}</span>{p.balance < 0 ? <span className="text-[11px] text-warn">{t("credit used")}</span> : null}</div>
                <div className="num mt-1 text-[22px]" dir="ltr">{sar(Math.abs(p.balance))}</div>
                <div className="mt-1 text-[11.5px] text-ink-3">{p.creditLimit ? t("{v} credit line · {h} spendable", { v: sar(p.creditLimit), h: sar(p.headroom) }) : t("prepaid")}{p.pending > 0 ? ` · ${t("{v} pending", { v: sar(p.pending) })}` : ""}</div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {supplierRefunds.length > 0 && (
        <Card className="mt-4">
          <CardHead title={t("Supplier refunds due")} hint={t("Refunds we've paid the customer where the supplier hasn't returned the money yet. Mark each received on its sale once it lands.")} />
          <div className="space-y-2">
            {supplierRefunds.map((r) => (
              <Link key={r.id} href={`/adminwork/sales/${r.bookingId}`} className={cx("flex items-center gap-3 rounded-2xl px-4 py-3 ring-1 transition hover:ring-line-strong", r.overdue ? "bg-bad-soft ring-bad/30" : "bg-surface-2 ring-line")}>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13.5px]">{r.supplier ?? "—"} <span className="text-ink-3">· {r.bookingRef} · {r.client}</span></span>
                  <span className="block text-[12px] text-ink-3">{r.method === "credit" ? t("credit-line reversal") : t("to the bank")}{r.dueDate ? ` · ${r.overdue ? t("overdue since {d}", { d: fmtDate(r.dueDate, L) }) : t("due {d}", { d: fmtDate(r.dueDate, L) })}` : ""}</span>
                </span>
                <span className={cx("num shrink-0 text-[14px]", r.overdue ? "text-bad" : "text-ink")} dir="ltr">{sar(r.amount)}</span>
              </Link>
            ))}
          </div>
        </Card>
      )}

      {(cash.cashOnHand.length > 0 || canRec) && (
        <Card className="mt-4">
          <CardHead title={t("Cash on hand")} hint={t("Physical cash held by staff from cash sales. It's realised money — deposit it into a bank or hand it to someone else.")} />
          {cash.cashOnHand.length > 0 ? (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {cash.cashOnHand.map((h) => (
                <div key={h.userId} className="rounded-2xl bg-surface-2 p-4 ring-1 ring-line">
                  <div className="text-[13px] text-ink-2">{h.name}</div>
                  <div className="num mt-1 text-[22px]" dir="ltr">{sar(h.balance)}</div>
                </div>
              ))}
              <div className="rounded-2xl bg-ink p-4 text-bg">
                <div className="text-[13px] opacity-70">{t("Total cash on hand")}</div>
                <div className="num mt-1 text-[22px]" dir="ltr">{sar(cash.cashOnHandTotal)}</div>
              </div>
            </div>
          ) : (
            <p className="text-[13px] text-ink-3">{t("No cash held right now. Cash taken on a sale shows up here against whoever received it.")}</p>
          )}
          {canRec && staff.length > 0 && (
            <div className="mt-4 grid gap-4 md:grid-cols-2">
              <ActionForm action={handCash} resetOnOk className="space-y-2 rounded-2xl bg-surface-2 p-3.5">
                <div className="text-[13px] font-[450]">{t("Hand cash to someone")}</div>
                <div className="grid grid-cols-2 gap-2">
                  <Select name="fromUser" placeholder={t("From")} options={staff.map((x) => ({ value: x.id, label: x.name }))} />
                  <Select name="toUser" placeholder={t("To")} options={staff.map((x) => ({ value: x.id, label: x.name }))} />
                </div>
                <Input name="amount" inputMode="decimal" placeholder={t("Amount (SAR)")} dir="ltr" />
                <Input name="note" placeholder={t("Note (optional)")} />
                <Input type="date" name="date" defaultValue={today} />
                <SubmitButton size="sm" variant="outline" className="w-full">{t("Record handover")}</SubmitButton>
              </ActionForm>
              <ActionForm action={depositCash} resetOnOk className="space-y-2 rounded-2xl bg-surface-2 p-3.5">
                <div className="text-[13px] font-[450]">{t("Deposit cash into a bank")}</div>
                <div className="grid grid-cols-2 gap-2">
                  <Select name="fromUser" placeholder={t("From")} options={staff.map((x) => ({ value: x.id, label: x.name }))} />
                  <Select name="account" options={accOpts} />
                </div>
                <Input name="amount" inputMode="decimal" placeholder={t("Amount (SAR)")} dir="ltr" />
                <Input name="note" placeholder={t("Note (optional)")} />
                <Input type="date" name="date" defaultValue={today} />
                <SubmitButton size="sm" variant="outline" className="w-full">{t("Record deposit")}</SubmitButton>
              </ActionForm>
            </div>
          )}
        </Card>
      )}

      <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1fr)_420px]">
        <Card pad={false}>
          <div className="p-6 pb-4"><CardHead className="mb-0" title={t("Receipts waiting to clear")} hint={t("Tick what appears on the bank statement. Only cleared funds count toward Day 25.")} /></div>
          {canRec ? (
            <ClearTable today={today} rows={uncleared.map(({ p, ref, client }) => ({
              id: p.id, ref, bookingId: p.bookingId, client, method: p.method, account: p.account, amount: p.amount, date: p.businessDate,
              methodLabel: t(METHOD[p.method]), accountLabel: accName[p.account] ?? p.account, dateLabel: fmtDate(p.businessDate, L),
            }))} accounts={accOpts} />
          ) : <p className="px-6 pb-6 text-[13px] text-ink-3">{t("{n} receipts waiting.", { n: uncleared.length })}</p>}
        </Card>

        <Card id="bsp">
          <CardHead title={t("IATA BSP closings")} hint={t("Every 15 days, flights ticketed through BSP are billed by IATA. Pay within {n} days ({g} grace).", { n: s.bspPaymentDays, g: s.bspGraceDays })} />
          <ul className="space-y-2.5">
            {bspRows.map((c) => {
              const d = daysBetween(today, c.dueDate);
              const settled = c.settlements.find((x) => x.status === "paid");
              const pending = c.settlements.find((x) => x.status === "pending_approval");
              return (
                <li key={c.end} className={cx("rounded-2xl p-3.5 ring-1", c.overdue ? "bg-bad-soft ring-bad/30" : c.inGrace ? "bg-warn-soft ring-warn/30" : "bg-surface-2 ring-transparent")}>
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="text-[14px]">{fmtDate(c.start, L)} → {fmtDate(c.end, L)}</div>
                      <div className={cx("text-[12px]", c.overdue ? "text-bad" : c.inGrace ? "text-warn" : d <= 3 ? "text-warn" : "text-ink-3")}>
                        {c.unsettled > 0 ? (c.overdue ? t("Overdue since {d}", { d: fmtDate(c.graceUntil, L) }) : c.inGrace ? t("Grace until {d}", { d: fmtDate(c.graceUntil, L) }) : d < 0 ? t("{n} days overdue", { n: -d }) : d === 0 ? t("Due today") : t("Due in {n} days", { n: d })) + ` · ${t("{n} tickets", { n: c.count })}` : t("Settled")}
                      </div>
                    </div>
                    <span className="num text-[15px]" dir="ltr">{sar(c.unsettled > 0 ? c.unsettled : settled?.amount ?? pending?.amount ?? 0)}</span>
                  </div>
                  {settled ? (
                    <p className="mt-2 flex items-center gap-1.5 text-[12px] text-ok"><Check className="size-3.5" />{settled.source === "partner" ? t("Paid by {name}", { name: settled.partner ?? "—" }) : t("Paid from {bank}", { bank: settled.account ? (accName[settled.account] ?? settled.account) : t("a company bank") })}</p>
                  ) : pending ? (
                    <p className="mt-2 flex items-center gap-1.5 text-[12px] text-warn"><Clock className="size-3.5" />{t("{name} paid it — waiting for the other directors to approve", { name: pending.partner ?? "—" })}</p>
                  ) : canRec && c.unsettled > 0 ? (
                    <div className="mt-3 grid gap-2 sm:grid-cols-2">
                      <ActionForm action={settleBsp} className="flex flex-col gap-2 rounded-xl bg-surface p-2.5 ring-1 ring-line">
                        <input type="hidden" name="start" value={c.start} /><input type="hidden" name="end" value={c.end} /><input type="hidden" name="source" value="bank" />
                        <select name="account" className="field h-9">{accOpts.map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}</select>
                        <SubmitButton size="sm" variant="outline">{t("Pay IATA")}</SubmitButton>
                      </ActionForm>
                      {u.partnerId && (
                        <ActionForm action={settleBsp} className="flex flex-col gap-2 rounded-xl bg-surface p-2.5 ring-1 ring-line">
                          <input type="hidden" name="start" value={c.start} /><input type="hidden" name="end" value={c.end} /><input type="hidden" name="source" value="partner" />
                          <select name="partnerId" className="field h-9" defaultValue={u.partnerId}>{partnerList.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
                          <SubmitButton size="sm" variant="outline">{t("A partner paid")}</SubmitButton>
                        </ActionForm>
                      )}
                    </div>
                  ) : null}
                </li>
              );
            })}
            {bspRows.length === 0 && <li className="text-[13px] text-ink-3">{t("No BSP tickets yet this period.")}</li>}
          </ul>
        </Card>
      </div>

      {canRec && (
        <Card className="mt-4">
          <CardHead title={t("Move money")} hint={t("Money that isn't a sale or expense. Deposits and withdrawals go to a director to approve; transfers between your own banks apply right away.")} />
          <div className="grid gap-4 md:grid-cols-3">
            <ActionForm action={addBankTxn} resetOnOk className="space-y-2 rounded-2xl bg-surface-2 p-3.5">
              <div className="text-[13px] font-[450]">{t("Deposit")}</div>
              <input type="hidden" name="kind" value="deposit" />
              <Select name="account" options={accOpts} />
              <Input name="amount" inputMode="decimal" placeholder={t("Amount (SAR)")} dir="ltr" />
              <Input name="note" placeholder={t("Note (optional)")} />
              <Input type="date" name="date" defaultValue={today} />
              <Select name="partnerId" defaultValue={u.partnerId ?? ""} placeholder={t("Who made it? (optional)")} options={partnerList.map((p) => ({ value: p.id, label: p.name }))} />
              <label className="flex items-center gap-2 px-0.5 text-[12.5px] text-ink-2">
                <input type="checkbox" name="cashback" className="size-4 accent-[var(--gold)]" />
                {t("This is a cashback (bank reward — counts as income)")}
              </label>
              {u.isDirector && <ApprovalToggle />}
              <SubmitButton size="sm" variant="outline" className="w-full">{t("Record deposit")}</SubmitButton>
            </ActionForm>
            <ActionForm action={addBankTxn} resetOnOk className="space-y-2 rounded-2xl bg-surface-2 p-3.5">
              <div className="text-[13px] font-[450]">{t("Withdrawal")}</div>
              <input type="hidden" name="kind" value="withdrawal" />
              <Select name="account" options={accOpts} />
              <Input name="amount" inputMode="decimal" placeholder={t("Amount (SAR)")} dir="ltr" />
              <Input name="note" placeholder={t("Note (optional)")} />
              <Input type="date" name="date" defaultValue={today} />
              <Select name="partnerId" defaultValue={u.partnerId ?? ""} placeholder={t("Who made it? (optional)")} options={partnerList.map((p) => ({ value: p.id, label: p.name }))} />
              {u.isDirector && <ApprovalToggle />}
              <SubmitButton size="sm" variant="outline" className="w-full">{t("Record withdrawal")}</SubmitButton>
            </ActionForm>
            <ActionForm action={transferFunds} resetOnOk className="space-y-2 rounded-2xl bg-surface-2 p-3.5">
              <div className="text-[13px] font-[450]">{t("Transfer between banks")}</div>
              <div className="grid grid-cols-2 gap-2">
                <Select name="from" options={accOpts} />
                <Select name="to" defaultValue={accOpts[1]?.value} options={accOpts} />
              </div>
              <Input name="amount" inputMode="decimal" placeholder={t("Amount (SAR)")} dir="ltr" />
              <Input name="note" placeholder={t("Note (optional)")} />
              <Input type="date" name="date" defaultValue={today} />
              <Select name="partnerId" defaultValue={u.partnerId ?? ""} placeholder={t("Who made it? (optional)")} options={partnerList.map((p) => ({ value: p.id, label: p.name }))} />
              <SubmitButton size="sm" variant="outline" className="w-full">{t("Record transfer")}</SubmitButton>
            </ActionForm>
          </div>
        </Card>
      )}

      {canRec && <ReconcileCard accounts={cash.accounts.map((a) => ({ key: a.key, name: a.name, balance: a.balance }))} today={today} isDirector={u.isDirector} />}

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        {movements.map(({ key, rows }) => (
          <Card key={key} pad={false}>
            <div className="p-6 pb-3"><CardHead className="mb-0" title={accName[key] ?? key} hint={t("Recent money in and out")} /></div>
            <MovementsList rows={rows.map((m) => ({ positive: m.amount >= 0, kind: m.kind, label: m.label, ref: m.ref, by: m.by, cleared: m.cleared, dateLabel: fmtDate(m.date, L), amount: m.amount }))} />
          </Card>
        ))}
      </div>

      {can(u, "settings.manage") && (
        <Card className="mt-4">
          <CardHead title={t("Account setup")} hint={t("Opening balance is the balance on the day the platform started tracking.")} />
          <div className="grid gap-2.5 md:grid-cols-2">
            {cash.accounts.map((a) => (
              <AccountEditor key={a.key} a={{ key: a.key, name: a.name, bank: a.bank, iban: a.iban, since: fmtDate(a.openingDate, L), openingInput: amountInput(a.openingBalance) }} />
            ))}
          </div>
          <div className="mt-6 border-t border-line pt-6">
            <CardHead title={t("Add a bank account")} hint={t("New accounts appear automatically everywhere money moves — sales, receipts, supplier and IATA payouts, deposits, withdrawals, transfers, expenses, settlement and reports.")} />
            <ActionForm action={addBankAccount} resetOnOk className="grid gap-3 sm:grid-cols-2">
              <Field label={t("Account name")}><Input name="name" placeholder={t("e.g. Alrajhi (B2B)")} /></Field>
              <Field label={t("Bank")}><Input name="bank" placeholder={t("e.g. Al Rajhi Bank")} /></Field>
              <Field label={t("Opening balance")}><Input name="openingBalance" defaultValue="0" dir="ltr" /></Field>
              <Field label={t("Tracking since")}><Input type="date" name="openingDate" defaultValue={today} /></Field>
              <Field label="IBAN" className="sm:col-span-2"><Input name="iban" dir="ltr" placeholder="SA…" /></Field>
              <div className="sm:col-span-2"><SubmitButton variant="primary" size="sm">{t("Add account")}</SubmitButton></div>
            </ActionForm>
          </div>
        </Card>
      )}
    </>
  );
}
