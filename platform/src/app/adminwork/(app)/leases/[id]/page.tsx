import Link from "next/link";
import { notFound } from "next/navigation";
import { Pencil, FileText, Car, User, Building2, Receipt } from "lucide-react";
import { requirePerm } from "@/lib/auth";
import { getT } from "@/lib/i18n";
import { getLease, leaseStaff, vehicleLabel } from "@/lib/leases";
import { accountOptions } from "@/lib/accounts";
import { fmtDate } from "@/lib/dates";
import { sar } from "@/lib/money";
import { Badge, Card, KV, LinkButton, PageHeader, cx } from "@/components/ui";
import { PaySupplierForm, BillClientButton, AddEventForm, LeaseUploader } from "../lease-ui";

const EVENT_LABEL: Record<string, string> = { traffic_ticket: "Traffic ticket", fine: "Fine", repair: "Repair", maintenance: "Maintenance", accident: "Accident", toll: "Toll / Salik", other: "Other" };

export default async function LeaseDetail({ params }: { params: Promise<{ id: string }> }) {
  await requirePerm("leases.manage");
  const t = await getT();
  const L = t.locale;
  const { id } = await params;
  const l = await getLease(id);
  if (!l) notFound();
  const [accOpts, staff] = await Promise.all([accountOptions(), leaseStaff()]);
  const staffOpts = staff.map((s) => ({ value: s.id, label: s.name }));
  const todayIso = new Date().toISOString().slice(0, 10);
  const acc = (k: string | null) => (k ? l.accNames[k] ?? k : "—");

  const supplierPaidPct = l.termMonths ? Math.min(100, Math.round((l.supplierPaidThroughMonth / l.termMonths) * 100)) : 0;
  const clientBilledFull = l.clientBilledThroughMonth >= l.clientTermMonths;

  return (
    <>
      <PageHeader eyebrow={t("Vehicle lease")} title={<span className="num">{l.ref}</span>}
        subtitle={vehicleLabel(l)}
        actions={<LinkButton href={`/adminwork/leases/${l.id}/edit`} variant="outline" size="sm"><Pencil className="size-4" />{t("Edit")}</LinkButton>} />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Badge tone={l.status === "active" ? "ok" : l.status === "draft" ? "neutral" : "info"}>{t(l.status[0].toUpperCase() + l.status.slice(1))}</Badge>
        {l.clientName && <Badge tone="info">{l.clientName}</Badge>}
        {l.supplierName && <Badge>{t("from")} {l.supplierName}</Badge>}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        {/* Vehicle & driver */}
        <Card>
          <h3 className="mb-3 flex items-center gap-2 text-[14px] font-medium text-ink"><Car className="size-4 text-ink-3" />{t("Vehicle & driver")}</h3>
          <KV cols={2} items={[
            [t("Plate"), <span key="p" className="num" dir="ltr">{l.plate ?? "—"}</span>],
            [t("Istimara"), <span key="i" className="num" dir="ltr">{l.istimara ?? "—"}</span>],
            [t("Istimara expiry"), l.istimaraExpiry ? <span key="e" className={cx(l.istimaraExpiry <= todayIso ? "text-bad" : "")}>{fmtDate(l.istimaraExpiry, L)}</span> : "—"],
            [t("Colour"), l.color ?? "—"],
            [t("Driver"), l.driverName ?? "—"],
            [t("Driver phone"), l.driverPhone ? <span key="dp" className="num" dir="ltr">{l.driverPhone}</span> : "—"],
          ]} />
        </Card>

        {/* Documents */}
        <Card>
          <h3 className="mb-3 flex items-center gap-2 text-[14px] font-medium text-ink"><FileText className="size-4 text-ink-3" />{t("Documents")}</h3>
          <LeaseUploader leaseId={l.id} />
          <div className="mt-3 space-y-1.5">
            {l.files.length === 0 ? <p className="text-[12.5px] text-ink-3">{t("Upload the lease contract, istimara and insurance here.")}</p>
              : l.files.map((f) => (
                <a key={f.id} href={`/adminwork/api/files/${f.id}`} target="_blank" rel="noopener noreferrer" className="flex items-center justify-between rounded-lg px-2 py-1.5 text-[13px] text-ink-2 hover:bg-surface-2">
                  <span className="inline-flex items-center gap-1.5 truncate"><FileText className="size-3.5 shrink-0 text-ink-3" />{f.filename}</span>
                  <span className="text-[11.5px] text-ink-4">{fmtDate(f.createdAt, L)}</span>
                </a>
              ))}
          </div>
        </Card>

        {/* Supplier side */}
        <Card>
          <h3 className="mb-3 flex items-center gap-2 text-[14px] font-medium text-ink"><Building2 className="size-4 text-ink-3" />{t("What we pay the partner")}</h3>
          <KV cols={2} items={[
            [t("Partner"), l.supplierName ?? "—"],
            [t("Monthly"), <span key="m" className="num" dir="ltr">{sar(l.supplierMonthly)}</span>],
            [t("Term"), `${l.termMonths} ${t("months")}`],
            [t("Start"), l.startDate ? fmtDate(l.startDate, L) : "—"],
            [t("Paid through"), `${t("month")} ${l.supplierPaidThroughMonth} / ${l.termMonths}`],
            [t("Next payment"), l.nextDue ? (l.nextDue.date ? <span key="nd" className={cx(l.nextDue.date < todayIso ? "font-medium text-bad" : "")}>{fmtDate(l.nextDue.date, L)}</span> : `${t("month")} ${l.nextDue.month}`) : <span key="pd" className="text-ok">{t("fully paid")}</span>],
          ]} />
          <div className="mt-3"><PaySupplierForm leaseId={l.id} accounts={accOpts} staff={staffOpts} today={todayIso} suggestMonths={1} /></div>
          {l.paymentGroups.length > 0 && (
            <div className="mt-3 border-t border-line pt-3">
              <p className="mb-1.5 text-[12px] text-ink-3">{t("Payments")}</p>
              {l.paymentGroups.map((g) => (
                <div key={g.key} className="flex items-center justify-between gap-2 py-1 text-[12.5px]">
                  <span className="text-ink-2">{fmtDate(g.date, L)} · {g.months} {t("mo")} · {g.accounts.map((a) => acc(a)).join(" + ") || "—"}{g.by ? ` · ${g.by}` : ""}</span>
                  <span className="num text-ink" dir="ltr">{sar(g.total)}</span>
                </div>
              ))}
            </div>
          )}
        </Card>

        {/* Client side */}
        <Card>
          <h3 className="mb-3 flex items-center gap-2 text-[14px] font-medium text-ink"><User className="size-4 text-ink-3" />{t("What we charge the client")}</h3>
          <KV cols={2} items={[
            [t("Client"), l.clientName ?? <span key="u" className="text-ink-4">{t("unassigned")}</span>],
            [t("Monthly"), <span key="cm" className="num" dir="ltr">{sar(l.clientMonthly)}</span>],
            [t("Term"), `${l.clientTermMonths} ${t("months")}`],
            [t("Pays within"), `${l.clientBillOffsetDays} ${t("days")}`],
            [t("Billed through"), `${t("month")} ${l.clientBilledThroughMonth} / ${l.clientTermMonths}`],
            [t("Auto-bill"), <Badge key="ab" tone={l.autoBill ? "ok" : "neutral"} dot>{l.autoBill ? t("On") : t("Off")}</Badge>],
            [t("Next bill"), clientBilledFull ? <span key="nb" className="text-ink-4">{t("fully billed")}</span> : l.nextClientBill?.date ? <span key="nb" className={cx(l.clientDueMonths > 0 ? "font-medium text-warn" : "text-ink")}>{fmtDate(l.nextClientBill.date, L)}{l.clientDueMonths > 0 ? ` · ${l.clientDueMonths} ${t("due")}` : ""}</span> : <span key="nb" className="text-ink-4">{t("set a start date")}</span>],
            [t("Margin / mo"), <span key="mg" className={cx("num", l.clientMonthly - l.supplierMonthly < 0 ? "text-bad" : "text-ink")} dir="ltr">{sar(l.clientMonthly - l.supplierMonthly)}</span>],
          ]} />
          <div className="mt-3">
            <BillClientButton leaseId={l.id} disabled={!l.clientId || l.clientMonthly <= 0 || clientBilledFull}
              label={!l.clientId ? t("Assign a client to bill") : l.clientMonthly <= 0 ? t("Set a client price to bill") : clientBilledFull ? t("Fully billed") : ""} />
            {l.autoBill && !clientBilledFull && l.clientId && l.clientMonthly > 0 && (
              <p className="mt-2 text-[12px] text-ink-4">{l.clientDueMonths > 0 ? t("Auto-bill will raise the months now due on its next run — or bill now.") : t("Auto-bill raises each month when it falls due. You can also bill ahead now.")}</p>
            )}
          </div>
        </Card>
      </div>

      {/* Client invoices & collection */}
      <Card className="mt-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-[14px] font-medium text-ink"><Receipt className="size-4 text-ink-3" />{t("Client invoices & collection")}</h3>
          <div className="flex flex-wrap gap-5 text-[12.5px]">
            <span className="text-ink-3">{t("Billed")} <span className="num text-ink" dir="ltr">{sar(l.billedTotal)}</span></span>
            <span className="text-ink-3">{t("Collected")} <span className="num text-ink" dir="ltr">{sar(l.collectedTotal)}</span></span>
            <span className="text-ink-3">{t("Outstanding")} <span className={cx("num", l.outstandingTotal > 0 ? "text-ink" : "text-ink-3")} dir="ltr">{sar(l.outstandingTotal)}</span></span>
          </div>
        </div>
        {l.invoices.length === 0 ? <p className="text-[12.5px] text-ink-3">{t("No invoices raised to the client yet. Use “Bill this month”.")}</p>
          : <div className="divide-y divide-line">
              {l.invoices.map((b) => {
                const fully = b.paid >= b.sell_price;
                return (
                  <Link key={b.id} href={`/adminwork/sales/${b.id}`} className="flex flex-wrap items-center justify-between gap-2 py-2 hover:bg-surface-2">
                    <span className="min-w-0">
                      <span className="num text-[13px] font-medium text-ink">{b.ref}</span>
                      <span className="ms-2 text-[12.5px] text-ink-3">{b.description?.replace(/^Lease \S+ · /, "") ?? ""}</span>
                    </span>
                    <span className="flex items-center gap-2 text-[12px]">
                      {b.due_date && !fully && <span className={cx(b.overdue ? "font-medium text-bad" : "text-ink-3")}>{b.overdue ? t("overdue") : t("due")} {fmtDate(b.due_date, L)}</span>}
                      <span className="num text-ink-2" dir="ltr">{sar(b.sell_price)}</span>
                      {b.status === "void" ? <Badge tone="neutral">{t("Void")}</Badge>
                        : fully ? <Badge tone="ok" dot>{t("Paid")}</Badge>
                        : b.paid > 0 ? <Badge tone="warn" dot>{t("{v} owed", { v: sar(b.owed) })}</Badge>
                        : <Badge tone="info" dot>{t("On credit")}</Badge>}
                    </span>
                  </Link>
                );
              })}
            </div>}
        <p className="mt-2 text-[11.5px] text-ink-4">{t("Open an invoice to record the client's payment — one or several sources, and which account received it.")}</p>
      </Card>

      {/* Incidents */}
      <Card className="mt-4">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="flex items-center gap-2 text-[14px] font-medium text-ink"><Receipt className="size-4 text-ink-3" />{t("Tickets, repairs & incidents")}</h3>
        </div>
        <AddEventForm leaseId={l.id} accounts={accOpts} today={todayIso} hasClient={!!l.clientId} />
        <div className="mt-3 divide-y divide-line">
          {l.events.length === 0 ? <p className="text-[12.5px] text-ink-3">{t("No tickets or repairs recorded yet.")}</p>
            : l.events.map((e) => (
              <div key={e.id} className="flex flex-wrap items-start justify-between gap-2 py-2.5">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <Badge tone="neutral">{t(EVENT_LABEL[e.type] ?? e.type)}</Badge>
                    <span className="text-[13px] text-ink">{e.description}</span>
                  </div>
                  <div className="mt-0.5 text-[12px] text-ink-3">{fmtDate(e.eventDate, L)}{e.ticketNo ? ` · #${e.ticketNo}` : ""}</div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
                  {e.included && <Badge tone="info">{t("included")}</Badge>}
                  {e.supplierPaid && <span className="rounded-full bg-sunken px-2 py-0.5 text-ink-2">{t("we paid")} <span className="num" dir="ltr">{sar(e.supplierCost)}</span></span>}
                  {e.clientCharge > 0 && (e.clientBookingId
                    ? <Link href={`/adminwork/sales/${e.clientBookingId}`} className="rounded-full bg-ok-soft px-2 py-0.5 text-ok hover:underline">{t("charged")} <span className="num" dir="ltr">{sar(e.clientCharge)}</span></Link>
                    : <span className="rounded-full bg-ok-soft px-2 py-0.5 text-ok">{t("charged")} <span className="num" dir="ltr">{sar(e.clientCharge)}</span></span>)}
                </div>
              </div>
            ))}
        </div>
      </Card>

      {l.note && <Card className="mt-4"><p className="text-[13px] text-ink-2">{l.note}</p></Card>}
    </>
  );
}
