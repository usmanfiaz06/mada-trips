import Link from "next/link";
import { notFound } from "next/navigation";
import { desc, eq } from "drizzle-orm";
import { ArrowLeft, Ban, Building2, Check, Clock, CornerUpLeft, Landmark, Receipt, RotateCcw, ShieldCheck, Ticket } from "lucide-react";
import { db, schema } from "@/db";
import { requireUser, can, isOversight } from "@/lib/auth";
import { getT } from "@/lib/i18n";
import { issueCheck } from "@/lib/issuance";
import { BOOKING_STATUS, CLIENT_TYPE, METHOD, SERVICE } from "@/lib/labels";
import { layoverMinutes, fmtDuration, type Itinerary, type FlightLeg } from "@/lib/itinerary";
import { Plane } from "lucide-react";
import { accountNames, accountOptions } from "@/lib/accounts";
import { portalBalances } from "@/lib/portals";
import { fmtDate, riyadhDate } from "@/lib/dates";
import { amountInput, sar } from "@/lib/money";
import { Badge, Card, CardHead, InkCard, KV, Money, Table, Td, Th, cx } from "@/components/ui";
import { ActionForm, SubmitButton } from "@/components/client";
import { Journey, type JourneyStep } from "@/components/journey";
import { Attachments, Timeline } from "@/components/record";
import { issueBooking, paySupplier, addSupplierToCycle, requestVoid, resubmitBooking, returnBooking, reviewFlightSettlement, supplierRefundReceived } from "../actions";
import { CorrectSaleForm } from "./correct-sale";
import { SupplierCostEdit } from "./supplier-cost-edit";
import { PayForm } from "./pay-form";
import { PaymentEdit } from "./payment-edit";
import { RefundForm } from "./refund-form";
import { ApprovalToggle } from "@/components/approval-toggle";
import { refundForBooking } from "@/lib/refunds";
import { addDays } from "@/lib/dates";
import { getSettings } from "@/lib/settings";
import { LinkedTasks } from "@/components/tasks";
import { TicketInputs } from "@/components/tickets";
import { NATIONALITIES, expiresSoon, type Traveller } from "@/lib/services";

export default async function SalePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const u = await requireUser();
  const t = await getT();
  const L = t.locale;
  const [row] = await db.select({ b: schema.bookings, c: schema.clients }).from(schema.bookings)
    .innerJoin(schema.clients, eq(schema.clients.id, schema.bookings.clientId)).where(eq(schema.bookings.id, id));
  if (!row) notFound();
  const { b, c } = row;

  const [payments, people, approvals, cycle] = await Promise.all([
    db.select({ p: schema.payments, name: schema.users.name }).from(schema.payments).innerJoin(schema.users, eq(schema.users.id, schema.payments.recordedBy)).where(eq(schema.payments.bookingId, id)).orderBy(schema.payments.collectedAt),
    db.select({ id: schema.users.id, name: schema.users.name, team: schema.users.team }).from(schema.users),
    db.select().from(schema.approvalRequests).where(eq(schema.approvalRequests.entityId, id)).orderBy(desc(schema.approvalRequests.createdAt)),
    b.recognizedCycleId ? db.select().from(schema.settlementCycles).where(eq(schema.settlementCycles.id, b.recognizedCycleId)).then((r) => r[0]) : Promise.resolve(undefined),
  ]);
  const [supplierPay] = await db.select({ sp: schema.supplierPayments, partner: schema.partners.name, portal: schema.portals.name }).from(schema.supplierPayments).leftJoin(schema.partners, eq(schema.partners.id, schema.supplierPayments.partnerId)).leftJoin(schema.portals, eq(schema.portals.id, schema.supplierPayments.portalId)).where(eq(schema.supplierPayments.bookingId, id)).orderBy(desc(schema.supplierPayments.createdAt)).limit(1);
  const partnerList = can(u, "finance.reconcile") ? await db.select({ id: schema.partners.id, name: schema.partners.name }).from(schema.partners).orderBy(schema.partners.sort) : [];
  const portalList = can(u, "finance.reconcile") ? (await portalBalances()).filter((p) => p.active) : [];
  const cyclePortal = b.cyclePortalId ? portalList.find((p) => p.id === b.cyclePortalId) : undefined;
  const cyclePortalsList = portalList.filter((p) => p.settlement === "cycle");
  const staff = await db.select({ id: schema.users.id, name: schema.users.name }).from(schema.users).where(eq(schema.users.active, true)).orderBy(schema.users.name);
  const clientOpts = can(u, "sales.edit") ? await db.select({ id: schema.clients.id, name: schema.clients.name }).from(schema.clients).orderBy(schema.clients.name).limit(1000) : [];
  const who = (uid: string | null) => people.find((p) => p.id === uid)?.name ?? "—";
  const preparer = people.find((p) => p.id === b.preparedBy);
  if (!can(u, "sales.view_all") && preparer?.team !== u.team) notFound();

  const paid = payments.reduce((s, x) => s + x.p.amount, 0);
  const cleared = payments.filter((x) => x.p.clearedOn).reduce((s, x) => s + x.p.amount, 0);
  const owed = b.sellPrice - paid;
  const margin = b.sellPrice - b.netCost;
  const st = BOOKING_STATUS[b.status];
  const closed = b.status === "void" || b.status === "refunded";
  const accName = await accountNames();
  const accOpts = await accountOptions();
  // Where money was actually received — shown in the header only once a payment exists (bank name, or Cash).
  const receivedLabel = [...new Set(payments.map((x) => x.p.account))].map((a) => (a === "cash" ? t("Cash") : (accName[a] ?? a))).join(", ") || null;
  // A sale may carry no receiving account yet (pay-later); forms that need a default bank fall back to the first.
  const defAccount = b.account ?? accOpts[0]?.value ?? "retail";
  const settings = await getSettings();
  const today = riyadhDate();
  // A manager can correct an issued sale's figures/details until it's locked into a signed settlement.
  const canCorrect = b.status === "issued" && !b.recognizedCycleId && can(u, "sales.edit");
  const canEditPay = !closed && can(u, "finance.reconcile");
  const issuable = b.status === "pending_issue" && (await issueCheck(db, u, b));
  const credit = approvals.find((a) => a.kind === "credit");
  const refund = approvals.find((a) => a.kind === "refund" && a.status === "pending");
  const voidReq = approvals.find((a) => a.kind === "void" && a.status === "pending");
  // The tracked refund (if any): the money we sent the customer, and the supplier's side with its state.
  const refundRec = (b.status === "refunded" || refund) ? await refundForBooking(db, id) : null;
  const supplierPaidAmt = supplierPay?.sp.amount ?? b.netCost;
  const refundPortalName = refundRec?.supplierPortalId ? (await db.select({ name: schema.portals.name }).from(schema.portals).where(eq(schema.portals.id, refundRec.supplierPortalId)))[0]?.name ?? null : null;
  const path = `/adminwork/sales/${id}`;

  const steps: JourneyStep[] = [
    { label: t("Created"), state: "done", meta: `${who(b.preparedBy).split(" ")[0]} · ${fmtDate(b.createdAt, L, true)}` },
    ...(credit ? [{ label: t("Credit approval"), state: (credit.status === "approved" ? "done" : credit.status === "pending" ? "current" : "failed") as JourneyStep["state"], meta: credit.ref }] : []),
    { label: b.serviceType === "flight" ? t("Issued") : t("Confirmed"), state: b.status === "issued" || b.status === "refunded" ? "done" : b.status === "void" ? "failed" : b.status === "pending_issue" || b.status === "returned" ? "current" : "todo",
      meta: b.issuedAt ? `${who(b.issuedBy).split(" ")[0]} · ${fmtDate(b.issuedAt, L, true)}` : b.status === "returned" ? t("Sent back") : undefined },
    { label: t("Paid"), state: owed <= 0 ? "done" : closed ? "skipped" : paid > 0 ? "current" : "todo", meta: owed > 0 && !closed ? t("{v} owed", { v: sar(owed) }) : undefined },
    { label: t("Cleared in bank"), state: cleared >= b.sellPrice ? "done" : closed ? "skipped" : "todo" },
    { label: t("In settlement"), state: cycle ? "done" : closed ? "skipped" : "todo", meta: cycle?.label },
  ];

  const travellers = (Array.isArray(b.travellers) ? b.travellers : []) as Traveller[];
  const itinerary = (b.serviceType === "flight" ? (b.details as { itinerary?: Itinerary } | null)?.itinerary : null) ?? null;
  const tickets = (b.ticketNumbers ?? "").split(/[,\n]+/).map((x) => x.trim()).filter(Boolean);
  const natName = (code?: string) => { const n = NATIONALITIES.find((x) => x.code === code); return n ? (L === "ar" ? n.ar : n.en) : "—"; };
  return (
    <>
      <Link href="/adminwork/sales" className="mb-4 inline-flex items-center gap-1.5 text-[13px] text-ink-3 hover:text-ink"><ArrowLeft className="size-4 rtl:rotate-180" />{t("Sales & bookings")}</Link>
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4 animate-rise">
        <div>
          <div className="mb-2 flex flex-wrap items-center gap-2"><Badge tone={st.tone} dot>{t(st.label)}</Badge><Badge>{t(SERVICE[b.serviceType])}</Badge>
            {receivedLabel && <Badge>{t("Received in: {b}", { b: receivedLabel })}</Badge>}</div>
          <h1 className="text-[34px] font-[380] leading-none tracking-[-0.035em]"><span className="num">{b.ref}</span> <span className="text-ink-3">· {b.paxCount > 2 ? t("{name} and {n} others", { name: b.passengers.split(",")[0], n: b.paxCount - 1 }) : b.passengers}</span></h1>
          <p className="mt-2 text-[14px] text-ink-3">{b.description ?? ""}{b.pnr && <> · PNR <span className="num tracking-wider text-ink" dir="ltr">{b.pnr}</span></>}</p>
        </div>
      </header>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="space-y-4">
          <Card><Journey steps={steps} /></Card>

          {b.status === "returned" && (
            <Card className="ring-2 ring-bad/30">
              <CardHead title={t("Sent back for fixing")} hint={b.returnNote ?? ""} />
              {(b.preparedBy === u.id || can(u, "sales.edit")) && (
                <ActionForm action={resubmitBooking} className="grid gap-3 sm:grid-cols-4">
                  <input type="hidden" name="id" value={b.id} />
                  <input name="pnr" defaultValue={b.pnr ?? ""} className="field num uppercase" placeholder="PNR" dir="ltr" />
                  <input name="netCost" defaultValue={amountInput(b.netCost)} className="field num" dir="ltr" aria-label={t("Net cost")} />
                  <input name="sellPrice" defaultValue={amountInput(b.sellPrice)} className="field num" dir="ltr" aria-label={t("Selling price")} />
                  <SubmitButton variant="primary">{t("Fix & resubmit")}</SubmitButton>
                </ActionForm>
              )}
            </Card>
          )}

          <Card>
            <CardHead title={t("Booking")} />
            <KV cols={3} items={[
              [t("Client"), <Link key="c" href={`/adminwork/clients/${c.id}`} className="inline-flex items-center gap-1.5 hover:underline">{c.type !== "retail" && <Building2 className="size-3.5 text-ink-3" />}{c.name}</Link>],
              [t("Client type"), t(CLIENT_TYPE[c.type].label)],
              [t("Travellers"), `${b.paxCount} · ${b.passengers}`],
              [t("Supplier"), b.supplier],
              [t("Travel date"), fmtDate(b.travelDate, L)],
              [t("Ticket no."), b.ticketNumbers ? <span key="tk" className="num" dir="ltr">{b.ticketNumbers}</span> : "—"],
              [t("Sold by"), who(b.soldBy ?? b.preparedBy)],
              [t("Prepared by"), who(b.preparedBy)],
              [t("Business day"), fmtDate(b.businessDate, L)],
              [t("Due date"), b.onCredit ? fmtDate(b.dueDate, L) : t("Paid at sale")],
            ]} />
            {canCorrect && (
              <div className="mt-4 border-t border-line pt-4">
                <CorrectSaleForm id={b.id} serviceType={b.serviceType}
                  netCost={amountInput(b.netCost)} sellPrice={amountInput(b.sellPrice)}
                  supplier={b.supplier ?? ""} pnr={b.pnr ?? ""} ticketNumbers={b.ticketNumbers ?? ""}
                  travellers={travellers} marginLimitLabel={sar(settings.saleEditMarginLimit)} isDirector={u.isDirector}
                  clientId={b.clientId} description={b.description ?? ""} travelDate={b.travelDate ?? ""} businessDate={b.businessDate} soldBy={b.soldBy ?? b.preparedBy}
                  dueDate={b.dueDate ?? ""} commissionPct={(b.commissionBps / 100).toFixed(2)} vatAmount={amountInput(b.vatAmount)} viaBsp={b.viaBsp}
                  clients={clientOpts} sellers={staff} />
              </div>
            )}
          </Card>
          {itinerary && (
            <Card>
              <CardHead title={t("Flight itinerary")} hint={itinerary.return?.length ? t("Return trip") : t("One way")} />
              {([["outbound", itinerary.outbound], ...(itinerary.return?.length ? [["return", itinerary.return]] as const : [])] as [string, FlightLeg[]][]).map(([dir, legs]) => (
                <div key={dir} className="mb-4 last:mb-0">
                  {itinerary.return?.length ? <div className="mb-2 text-[11.5px] font-semibold uppercase tracking-wide text-ink-4">{dir === "outbound" ? t("Outbound") : t("Return")}</div> : null}
                  <ol className="space-y-1.5">
                    {legs.map((leg, i) => (
                      <li key={i}>
                        <div className="flex items-center gap-3 rounded-2xl bg-surface-2 px-4 py-3 ring-1 ring-line">
                          <Plane className="size-4 shrink-0 text-ink-3" />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-baseline gap-x-2 text-[14px]">
                              <span className="num font-medium" dir="ltr">{leg.from} → {leg.to}</span>
                              {(leg.dep || leg.arr) && <span className="num text-[12.5px] text-ink-3" dir="ltr">{leg.dep || "—"}–{leg.arr || "—"}</span>}
                            </div>
                            <div className="text-[12px] text-ink-3">{leg.airline}{leg.flightNo ? <span className="num"> · {leg.flightNo}</span> : ""}</div>
                          </div>
                        </div>
                        {i < legs.length - 1 && (() => { const m = layoverMinutes(leg.arr, legs[i + 1].dep); return (
                          <div className="flex items-center gap-2 py-1 ps-4 text-[12px] text-ink-3"><span className="h-3 w-px bg-line" />{t("Layover in {a}", { a: leg.to })}{m != null ? <span className="font-medium text-ink-2">· {fmtDuration(m)}</span> : null}</div>
                        ); })()}
                      </li>
                    ))}
                  </ol>
                </div>
              ))}
            </Card>
          )}
          {travellers.length > 0 && (travellers.length > 1 || travellers.some((x) => x.passport)) && (
            <Card pad={false}>
              <div className="px-6 pt-6"><CardHead title={t("Travellers")} hint={t("{n} on this sale", { n: travellers.length })} /></div>
              <Table>
                <thead><tr><Th>#</Th><Th>{t("Name")}</Th>{travellers.some((x) => x.passport) && <><Th>{t("Passport no.")}</Th><Th>{t("Nationality")}</Th><Th>{t("Expiry")}</Th></>}{tickets.length > 0 && <Th>{t("Ticket no.")}</Th>}</tr></thead>
                <tbody>
                  {travellers.map((x, i) => (
                    <tr key={i} className="border-t border-line">
                      <Td className="num text-ink-3">{i + 1}</Td>
                      <Td>{x.name || "—"}</Td>
                      {travellers.some((y) => y.passport) && <>
                        <Td className="num tracking-wider" ><span dir="ltr">{x.passport ?? "—"}</span></Td>
                        <Td>{natName(x.nationality)}</Td>
                        <Td>{x.expiry ? <span className={cx(expiresSoon(x.expiry, b.travelDate ?? riyadhDate()) && "text-warn")}>{fmtDate(x.expiry, L)}{expiresSoon(x.expiry, b.travelDate ?? riyadhDate()) ? ` · ${t("under 6 months")}` : ""}</span> : "—"}</Td>
                      </>}
                      {tickets.length > 0 && <Td className="num"><span dir="ltr">{tickets[i] ?? "—"}</span></Td>}
                    </tr>
                  ))}
                </tbody>
              </Table>
            </Card>
          )}

          <Card pad={false}>
            <div className="p-6 pb-3"><CardHead className="mb-0" title={t("Payments")} hint={owed > 0 && !closed ? t("{v} SAR still owed", { v: sar(owed) }) : t("Fully paid")} /></div>
            {payments.length > 0 && (
              <Table>
                <thead><tr><Th>{t("Date")}</Th><Th>{t("Method")}</Th><Th>{t("Account")}</Th><Th>{t("Recorded by")}</Th><Th>{t("Bank")}</Th><Th align="end">{t("Amount")}</Th>{canEditPay && <Th> </Th>}</tr></thead>
                <tbody>
                  {payments.map(({ p, name }) => (
                    <tr key={p.id}>
                      <Td>{fmtDate(p.collectedAt, L, true)}</Td><Td>{t(METHOD[p.method])}{p.reference && <span className="block text-[12px] text-ink-3" dir="ltr">{p.reference}</span>}</Td>
                      <Td>{accName[p.account] ?? p.account}</Td><Td>{name}</Td>
                      <Td>{p.clearedOn ? <Badge tone="ok" dot>{t("Cleared")} {fmtDate(p.clearedOn, L)}</Badge> : <Badge tone="neutral" dot>{t("Not cleared yet")}</Badge>}</Td>
                      <Td align="end"><Money v={p.amount} /></Td>
                      {canEditPay && <Td align="end"><PaymentEdit payment={{ id: p.id, amount: amountInput(p.amount), method: p.method, account: p.account, reference: p.reference, clearedOn: p.clearedOn }} bookingId={b.id} accounts={accOpts} methods={Object.entries(METHOD).map(([k, v]) => ({ k, label: v }))} today={today} /></Td>}
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
            {owed > 0 && !closed && b.status !== "awaiting_credit" && (
              <PayForm id={b.id} owedInput={amountInput(owed)} defaultMethod={b.channel === "corporate" ? "transfer" : "mada"} defaultAccount={defAccount}
                methods={Object.entries(METHOD).map(([k, v]) => ({ k, label: v }))} accounts={accOpts} staff={people} myUserId={u.id} />
            )}
          </Card>

          {refundRec && b.status === "refunded" && (() => {
            const CM: Record<string, string> = { transfer: "bank transfer", card: "card reversal", cash: "cash", credit_note: "credit note" };
            const due = refundRec.supplierStatus === "due";
            const overdue = due && !!refundRec.supplierDueDate && refundRec.supplierDueDate < today;
            return (
              <Card>
                <CardHead title={t("Refund")} hint={`${refundRec.ref} · ${refundRec.reason ?? ""}`}
                  action={<Badge tone="neutral">{t("Refunded")}</Badge>} />
                <div className="grid gap-4 sm:grid-cols-2">
                  {/* Customer */}
                  <div className="rounded-2xl bg-surface-2 p-4 ring-1 ring-line">
                    <div className="text-[12px] font-medium uppercase tracking-wide text-ink-3">{t("To the customer")}</div>
                    <div className="mt-2 flex items-baseline justify-between"><span className="text-[13px] font-medium">{t("Refunded")}</span><span className="num text-[16px] font-medium text-bad" dir="ltr">{sar(refundRec.customerAmount)}</span></div>
                    <div className="mt-1 text-[12px] text-ink-3">{t("by {m} · {d}", { m: t(CM[refundRec.customerMethod] ?? refundRec.customerMethod), d: fmtDate(refundRec.customerDate, L) })}</div>
                    {refundRec.clientFee > 0 && <div className="mt-1.5 text-[12px] text-ink-3">{t("We kept {v} as a fee", { v: sar(refundRec.clientFee) })}</div>}
                  </div>
                  {/* Supplier */}
                  <div className={cx("rounded-2xl p-4 ring-1", overdue ? "bg-bad-soft ring-bad/30" : due ? "bg-gold/10 ring-gold/30" : "bg-surface-2 ring-line")}>
                    <div className="flex items-center justify-between">
                      <div className="text-[12px] font-medium uppercase tracking-wide text-ink-3">{t("From the supplier")}</div>
                      <Badge tone={refundRec.supplierStatus === "received" ? "ok" : refundRec.supplierStatus === "waived" ? "neutral" : overdue ? "bad" : "warn"}>
                        {refundRec.supplierStatus === "received" ? t("Received") : refundRec.supplierStatus === "waived" ? t("Waived") : overdue ? t("Overdue") : t("Due")}
                      </Badge>
                    </div>
                    {refundRec.supplierStatus === "waived" ? (
                      <div className="mt-2 text-[13px] text-ink-2">{t("Supplier kept the full {v}.", { v: sar(refundRec.supplierFee) })}</div>
                    ) : (<>
                      <div className="mt-2 flex items-baseline justify-between"><span className="text-[13px] font-medium">{refundRec.supplierStatus === "received" ? t("Returned") : t("Expected back")}</span><span className="num text-[16px] font-medium text-ok" dir="ltr">{sar(refundRec.supplierAmount)}</span></div>
                      <div className="mt-1 text-[12px] text-ink-3">
                        {refundRec.supplierMethod === "credit" ? t("credit-line reversal{p}", { p: refundPortalName ? ` · ${refundPortalName}` : "" }) : t("to the bank")}
                        {refundRec.supplierStatus === "received" && refundRec.supplierReceivedDate ? ` · ${fmtDate(refundRec.supplierReceivedDate, L)}` : refundRec.supplierDueDate ? ` · ${t("due {d}", { d: fmtDate(refundRec.supplierDueDate, L) })}` : ""}
                      </div>
                      {refundRec.supplierFee > 0 && <div className="mt-1.5 text-[12px] text-ink-3">{t("Supplier kept {v} as a penalty", { v: sar(refundRec.supplierFee) })}</div>}
                      {due && can(u, "finance.reconcile") && (
                        <details className="mt-3"><summary className="cursor-pointer text-[12.5px] text-ink-2 hover:text-ink">{t("Mark received")}</summary>
                          <ActionForm action={supplierRefundReceived} className="mt-2 space-y-2">
                            <input type="hidden" name="refundId" value={refundRec.id} /><input type="hidden" name="bookingId" value={b.id} />
                            <input type="hidden" name="method" value={refundRec.supplierMethod} />
                            {refundRec.supplierMethod === "bank"
                              ? <select name="account" className="field h-9" defaultValue={refundRec.supplierAccount ?? defAccount}>{accOpts.map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}</select>
                              : <select name="portalId" className="field h-9" defaultValue={refundRec.supplierPortalId ?? ""}>{portalList.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}
                            <input name="amount" defaultValue={amountInput(refundRec.supplierAmount)} inputMode="decimal" className="field h-9 num" dir="ltr" />
                            <input type="date" name="date" defaultValue={today} max={today} className="field h-9" dir="ltr" />
                            <SubmitButton variant="outline" size="sm">{t("Confirm received")}</SubmitButton>
                          </ActionForm>
                        </details>
                      )}
                    </>)}
                  </div>
                </div>
                <p className="mt-3 text-[12px] text-ink-3">{t("The sale's original margin no longer counts toward profit. Net kept on the cancellation: {v}.", { v: sar(refundRec.clientFee - refundRec.supplierFee) })}</p>
              </Card>
            );
          })()}

          {b.netCost > 0 && (
            <Card>
              <CardHead title={t("Supplier cost")} hint={b.viaBsp ? t("IATA (BSP)") : b.supplier ?? undefined}
                action={<span className="num text-[15px]" dir="ltr">{sar(b.netCost)}</span>} />
              {b.serviceType === "flight" && can(u, "finance.reconcile") && !b.bspClosingId && supplierPay?.sp.status !== "settled" && supplierPay?.sp.status !== "pending_approval" && (
                !b.supplierReviewed ? (
                  <div className="mb-3 rounded-2xl bg-gold/10 p-3 ring-1 ring-gold/30">
                    <p className="mb-2 text-[13px] text-ink-2">{t("This ticket predates the IATA / Direct choice. How was it bought?")}</p>
                    <div className="flex flex-wrap gap-2">
                      {([["bsp", t("IATA / BSP")], ["direct", t("Direct / other supplier")]] as [string, string][]).map(([c, label]) => (
                        <ActionForm key={c} action={reviewFlightSettlement} className="inline-flex">
                          <input type="hidden" name="id" value={b.id} /><input type="hidden" name="choice" value={c} />
                          <SubmitButton variant="outline" size="sm">{label}</SubmitButton>
                        </ActionForm>
                      ))}
                    </div>
                  </div>
                ) : (
                  <ActionForm action={reviewFlightSettlement} className="mb-3 flex items-center gap-2 text-[12px] text-ink-3">
                    <input type="hidden" name="id" value={b.id} /><input type="hidden" name="choice" value={b.viaBsp ? "direct" : "bsp"} />
                    <span>{t("Recorded wrong?")}</span>
                    <button type="submit" className="underline decoration-dotted underline-offset-2 hover:text-ink">{b.viaBsp ? t("Move to a direct supplier") : t("Move to IATA / BSP")}</button>
                  </ActionForm>
                )
              )}
              {b.viaBsp ? (
                <p className="flex items-center gap-2 text-[13.5px] text-ink-2"><Landmark className="size-4 text-ink-3" />{b.supplierPaid ? t("Paid to IATA in a BSP closing") : t("Billed by IATA — settled in the 15-day BSP closing")}</p>
              ) : b.supplierPaid ? (
                <p className="flex items-center gap-2 text-[13.5px] text-ok"><Check className="size-4" />{supplierPay?.sp.source === "partner"
                  ? t("Paid by {name} (on their ledger)", { name: supplierPay.partner ?? "—" })
                  : supplierPay?.sp.source === "portal"
                  ? t("Paid via {name} (B2B portal)", { name: supplierPay.portal ?? "—" })
                  : t("Paid from {bank}", { bank: supplierPay?.sp.account ? (accName[supplierPay.sp.account] ?? supplierPay.sp.account) : t("a company bank") })}</p>
              ) : supplierPay?.sp.status === "pending_approval" ? (
                <p className="flex items-center gap-2 text-[13.5px] text-warn"><Clock className="size-4" />{supplierPay.sp.source === "portal"
                  ? t("Booked through {name} — waiting for a director to approve", { name: supplierPay.portal ?? "—" })
                  : t("{name} paid it — waiting for the other directors to approve", { name: supplierPay.partner ?? "—" })}</p>
              ) : b.cyclePortalId ? (
                <p className="flex items-center gap-2 text-[13.5px] text-ink-2"><Clock className="size-4 text-ink-3" />{t("On the {name} weekly cycle — pays {date}", { name: cyclePortal?.name ?? t("portal"), date: b.supplierPayDue ?? "—" })}</p>
              ) : (
                <>
                  <p className="mb-3 text-[13.5px] text-ink-3">{t("Not paid yet — in “Money we owe”.")}</p>
                  {can(u, "finance.reconcile") ? (
                    <div className="grid gap-3 sm:grid-cols-2">
                      {cyclePortalsList.length > 0 && (
                        <ActionForm action={addSupplierToCycle} className="flex flex-col gap-2 rounded-2xl bg-brand/5 p-3 ring-1 ring-brand/20 sm:col-span-2">
                          <input type="hidden" name="id" value={b.id} />
                          <span className="text-[12.5px] text-ink-2">{t("Put on a weekly cycle (pay on the cycle day, e.g. iTrip Monday)")}</span>
                          <select name="portalId" className="field h-10">{cyclePortalsList.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
                          <SubmitButton variant="outline" size="sm">{t("Add to cycle")}</SubmitButton>
                        </ActionForm>
                      )}
                      <ActionForm action={paySupplier} className="flex flex-col gap-2 rounded-2xl bg-surface-2 p-3 ring-1 ring-line">
                        <input type="hidden" name="id" value={b.id} /><input type="hidden" name="source" value="bank" />
                        <span className="text-[12.5px] text-ink-2">{t("Pay from a company bank")}</span>
                        <select name="account" className="field h-10" defaultValue={defAccount}>{accOpts.map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}</select>
                        <SubmitButton variant="outline" size="sm">{t("Mark paid")}</SubmitButton>
                      </ActionForm>
                      {u.partnerId && (
                        <ActionForm action={paySupplier} className="flex flex-col gap-2 rounded-2xl bg-surface-2 p-3 ring-1 ring-line">
                          <input type="hidden" name="id" value={b.id} /><input type="hidden" name="source" value="partner" />
                          <span className="text-[12.5px] text-ink-2">{t("A partner paid it in cash")}</span>
                          <select name="partnerId" className="field h-10" defaultValue={u.partnerId}>{partnerList.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
                          {u.isDirector && <ApprovalToggle />}
                          <SubmitButton variant="outline" size="sm">{u.isDirector ? t("Record") : t("Send for approval")}</SubmitButton>
                        </ActionForm>
                      )}
                      {portalList.length > 0 && (
                        <ActionForm action={paySupplier} className="flex flex-col gap-2 rounded-2xl bg-surface-2 p-3 ring-1 ring-line">
                          <input type="hidden" name="id" value={b.id} /><input type="hidden" name="source" value="portal" />
                          <span className="text-[12.5px] text-ink-2">{t("Booked through a B2B portal")}</span>
                          <select name="portalId" className="field h-10">{portalList.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.headroom >= b.netCost ? t("{v} spendable", { v: sar(p.headroom) }) : t("over limit")}</option>)}</select>
                          {u.isDirector && <ApprovalToggle />}
                          <SubmitButton variant="outline" size="sm">{u.isDirector ? t("Record") : t("Send for approval")}</SubmitButton>
                        </ActionForm>
                      )}
                    </div>
                  ) : <p className="text-[12.5px] text-ink-4">{t("Finance will settle this with the supplier.")}</p>}
                </>
              )}
              {!b.viaBsp && !b.supplierPaid && supplierPay?.sp.status !== "pending_approval" && b.supplierPayDue && (
                <p className="mt-2 flex items-center gap-2 text-[12.5px] text-ink-3"><Clock className="size-3.5" />{t("Planned to pay on {d}", { d: b.supplierPayDue })}</p>
              )}
              {!b.viaBsp && can(u, "finance.reconcile") && (
                <SupplierCostEdit id={b.id} supplier={b.supplier ?? ""} paidOrPending={b.supplierPaid || supplierPay?.sp.status === "pending_approval"} canReverse={u.isDirector} payDue={b.supplierPayDue ?? ""} />
              )}
            </Card>
          )}

          <Timeline entityType="booking" entityId={b.id} path={path} refLabel={b.ref} />
        </div>

        <aside className="space-y-4">
          <InkCard>
            <div className="text-[12.5px] text-tile-ink-3">{t("Margin")}</div>
            <div className={cx("figure mt-2 text-[52px]", margin < 0 && "text-glow-ember")} dir="ltr">{sar(margin)}</div>
            <div className="mt-1 text-[12.5px] text-tile-ink-3 num" dir="ltr">{b.sellPrice ? ((margin / b.sellPrice) * 100).toFixed(1) : "0.0"}%</div>
            <dl className="mt-6 space-y-2.5 border-t border-tile-line pt-5 text-[13.5px]">
              {[[t("Selling price"), b.sellPrice], [t("Net cost"), b.netCost], [t("Received"), paid], [t("Cleared in bank"), cleared]].map(([k, v]) => (
                <div key={k as string} className="flex justify-between"><dt className="text-tile-ink-3">{k}</dt><dd className="num" dir="ltr">{sar(v as number)}</dd></div>
              ))}
            </dl>
          </InkCard>

          {credit && credit.status === "pending" && (
            <Card className="ring-2 ring-warn/30">
              <div className="flex items-start gap-3"><ShieldCheck className="mt-0.5 size-5 text-warn" />
                <div><div className="text-[15px]">{t("Waiting for credit approval")}</div><div className="mt-1 text-[13px] text-ink-3">{isOversight(u) ? credit.rule : t("Management reviews pay-later sales before they're issued.")}</div>
                  <Link href={`/adminwork/approvals/${credit.id}`} className="mt-3 inline-block text-[13px] text-ink underline decoration-gold decoration-2 underline-offset-4">{isOversight(u) ? t("See votes") : t("See status")} · {credit.ref}</Link></div></div>
            </Card>
          )}

          {issuable && issuable.ok && (
            <Card className="ring-2 ring-gold/40">
              <CardHead title={b.serviceType === "flight" ? t("Issue ticket") : t("Confirm booking")} hint={issuable.delegationId ? t("Under your delegated limit") : t("You have issuing authority")} />
              <ActionForm action={issueBooking} className="space-y-3">
                <input type="hidden" name="id" value={b.id} />
                {b.serviceType === "flight" && <TicketInputs booking={b} />}
                <SubmitButton variant="gold" className="w-full"><Ticket className="size-4" />{b.serviceType === "flight" ? t("Issue now") : t("Confirm now")}</SubmitButton>
              </ActionForm>
              <details className="mt-4 group">
                <summary className="flex cursor-pointer list-none items-center gap-1.5 text-[13px] text-ink-3 hover:text-ink"><CornerUpLeft className="size-3.5" />{t("Send back to preparer")}</summary>
                <ActionForm action={returnBooking} className="mt-3 space-y-2">
                  <input type="hidden" name="id" value={b.id} />
                  <textarea name="note" rows={2} className="field" placeholder={t("What needs fixing?")} />
                  <SubmitButton variant="outline" size="sm">{t("Send back")}</SubmitButton>
                </ActionForm>
              </details>
            </Card>
          )}
          {b.status === "pending_issue" && issuable && !issuable.ok && (
            <Card><div className="flex gap-3 text-[13.5px]"><Ticket className="mt-0.5 size-4 text-gold-2" /><div><div>{t("Waiting to issue")}</div><div className="mt-0.5 text-ink-3">{t(issuable.reason)}</div></div></div></Card>
          )}

          {!closed && (
            <Card>
              <CardHead title={t("More actions")} />
              <div className="space-y-4">
                {b.status === "issued" && !refund && (
                  <details><summary className="flex cursor-pointer list-none items-center gap-2 text-[13.5px] text-ink-2 hover:text-ink"><RotateCcw className="size-4" />{t("Request a refund")}</summary>
                    <RefundForm bookingId={b.id} accounts={accOpts} defaultAccount={defAccount}
                      clearedReceived={cleared} supplierPaid={supplierPay?.sp.status === "settled" ? supplierPaidAmt : 0}
                      defaultSupplierMethod={supplierPay?.sp.source === "portal" ? "credit" : "bank"} defaultPortalId={supplierPay?.sp.portalId ?? null}
                      portals={portalList.map((p) => ({ id: p.id, name: p.name }))} staff={staff} myUserId={u.id} isDirector={u.isDirector}
                      today={today} dueDefault={addDays(today, settings.supplierRefundDays)} />
                  </details>
                )}
                {refund && <Link href={`/adminwork/approvals/${refund.id}`} className="flex items-center gap-2 text-[13.5px] text-ink-2 hover:text-ink"><RotateCcw className="size-4" />{t("Refund requested")} · {refund.ref}</Link>}
                {voidReq ? (
                  <Link href={`/adminwork/approvals/${voidReq.id}`} className="flex items-center gap-2 text-[13.5px] text-bad hover:opacity-80"><Ban className="size-4" />{t("Void requested")} · {voidReq.ref}</Link>
                ) : b.status !== "issued" && (b.preparedBy === u.id || can(u, "sales.edit")) && (
                  <details><summary className="flex cursor-pointer list-none items-center gap-2 text-[13.5px] text-bad"><Ban className="size-4" />{t("Void (delete) this sale")}</summary>
                    <ActionForm action={requestVoid} className="mt-3 space-y-2"><input type="hidden" name="id" value={b.id} />
                      <textarea name="reason" rows={2} className="field" placeholder={t("Why void it? A director must approve")} />
                      <p className="text-[12px] text-ink-3">{t("Kept on record but removed from the books once a director approves. Any money recorded against it comes back out of the balance.")}</p>
                      {u.isDirector && <ApprovalToggle />}
                      <SubmitButton variant="danger" size="sm">{u.isDirector ? t("Void this sale") : t("Send void request")}</SubmitButton></ActionForm></details>
                )}
                <Link href={`/adminwork/sales/new?client=${c.id}`} className="flex items-center gap-2 text-[13.5px] text-ink-2 hover:text-ink"><Receipt className="size-4" />{t("New sale for this client")}</Link>
              </div>
            </Card>
          )}

          <LinkedTasks me={u} type="booking" id={b.id} />
          <Attachments entityType="booking" entityId={b.id} path={path} refLabel={b.ref} title={t("Tickets & documents")} />
        </aside>
      </div>
    </>
  );
}
