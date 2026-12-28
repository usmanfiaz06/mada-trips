import Link from "next/link";
import { notFound } from "next/navigation";
import { Pencil, FileText, Car, User, Building2, Receipt } from "lucide-react";
import { requirePerm } from "@/lib/auth";
import { getT } from "@/lib/i18n";
import { getLease, vehicleLabel } from "@/lib/leases";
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
  const accOpts = await accountOptions();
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
          <div className="mt-3"><PaySupplierForm leaseId={l.id} accounts={accOpts} today={todayIso} suggestMonths={1} /></div>
          {l.payments.length > 0 && (
            <div className="mt-3 border-t border-line pt-3">
              <p className="mb-1.5 text-[12px] text-ink-3">{t("Payments")}</p>
              {l.payments.map((p) => (
                <div key={p.id} className="flex items-center justify-between py-1 text-[12.5px]">
                  <span className="text-ink-2">{fmtDate(p.paidDate ?? p.createdAt, L)} · {p.months} {t("mo")} · {acc(p.account)}</span>
                  <span className="num text-ink" dir="ltr">{sar(p.amount)}</span>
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
            [t("Margin / mo"), <span key="mg" className={cx("num", l.clientMonthly - l.supplierMonthly < 0 ? "text-bad" : "text-ink")} dir="ltr">{sar(l.clientMonthly - l.supplierMonthly)}</span>],
          ]} />
          <div className="mt-3">
            <BillClientButton leaseId={l.id} disabled={!l.clientId || l.clientMonthly <= 0 || clientBilledFull}
              label={!l.clientId ? t("Assign a client to bill") : l.clientMonthly <= 0 ? t("Set a client price to bill") : clientBilledFull ? t("Fully billed") : ""} />
          </div>
        </Card>
      </div>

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
