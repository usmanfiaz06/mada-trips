import Link from "next/link";
import { Plus, CarFront, AlertTriangle } from "lucide-react";
import { requirePerm } from "@/lib/auth";
import { getT } from "@/lib/i18n";
import { listLeases, leaseSupplierList, vehicleLabel } from "@/lib/leases";
import { fmtDate } from "@/lib/dates";
import { Badge, Card, Empty, LinkButton, PageHeader, Table, Td, Th, Tabs, cx } from "@/components/ui";
import { AddPartnerForm } from "./lease-ui";

export const metadata = { title: "Vehicle leases" };

export default async function LeasesPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const u = await requirePerm("leases.manage");
  const t = await getT();
  const sp = await searchParams;
  const status = sp.status ?? "active";
  const [leases, partners] = await Promise.all([
    listLeases({ status: status === "all" ? undefined : status }),
    leaseSupplierList(true),
  ]);
  const L = t.locale;
  const tabs = [["active", t("On the road")], ["draft", t("Draft")], ["ended", t("Ended")], ["terminated", t("Terminated")], ["all", t("All")]] as const;

  return (
    <>
      <PageHeader eyebrow={t("Treasury")} title={t("Vehicle leases")}
        subtitle={t("Cars leased in from partners and assigned to clients — supplier schedule, driver & plate, tickets and repairs, all on record.")}
        actions={<LinkButton href="/adminwork/leases/new" variant="primary"><Plus className="size-4" />{t("New lease")}</LinkButton>} />

      <Tabs active={status} items={tabs.map(([k, label]) => ({ key: k, label, href: `/adminwork/leases?status=${k}` }))} />

      <Card pad={false} className="mt-2">
        {leases.length === 0 ? (
          <Empty icon={<CarFront className="size-5" />} title={t("No leases here")} hint={t("Add a vehicle you've leased in from a partner.")} />
        ) : (
          <Table>
            <thead><tr>
              <Th>{t("Lease · vehicle")}</Th><Th>{t("Client")}</Th><Th>{t("Partner")}</Th>
              <Th>{t("Next supplier payment")}</Th><Th>{t("Client billed")}</Th><Th>{t("Status")}</Th>
            </tr></thead>
            <tbody>
              {leases.map((l) => (
                <tr key={l.id} className="group transition hover:bg-surface-2">
                  <Td><Link href={`/adminwork/leases/${l.id}`} className="block">
                    <span className="num font-medium text-ink group-hover:underline group-hover:decoration-gold group-hover:decoration-2 group-hover:underline-offset-4">{l.ref}</span>
                    <span className="block text-[12.5px] text-ink-3">{vehicleLabel(l)}{l.istimaraSoon && <span className="ms-1 text-warn">· {t("istimara expiring")}</span>}</span></Link></Td>
                  <Td><span className="text-ink">{l.clientName ?? <span className="text-ink-4">{t("unassigned")}</span>}</span>{l.driverName && <span className="block text-[12px] text-ink-3">{t("driver")}: {l.driverName}</span>}</Td>
                  <Td>{l.supplierName ?? <span className="text-ink-4">—</span>}</Td>
                  <Td>{l.nextDue ? (
                    <span className={cx("text-[13px]", l.overdue ? "font-medium text-bad" : "text-ink-2")}>
                      {l.nextDue.date ? fmtDate(l.nextDue.date, L) : t("month {m}", { m: l.nextDue.month })}{l.overdue && <AlertTriangle className="ms-1 inline size-3.5" />}
                      <span className="block text-[11.5px] text-ink-3">{t("month {m} of {n}", { m: l.nextDue.month, n: l.termMonths })}</span>
                    </span>
                  ) : <Badge tone="ok" dot>{t("Fully paid")}</Badge>}</Td>
                  <Td><span className="num text-ink-2">{l.clientBilledThroughMonth}/{l.clientTermMonths}</span></Td>
                  <Td><Badge tone={l.status === "active" ? "ok" : l.status === "draft" ? "neutral" : "info"}>{t(l.status[0].toUpperCase() + l.status.slice(1))}</Badge></Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>

      <Card className="mt-4">
        <div className="flex items-center justify-between">
          <h3 className="text-[14px] font-medium text-ink">{t("Lease partners")}</h3>
          <AddPartnerForm />
        </div>
        {partners.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-2">
            {partners.map((p) => <span key={p.id} className={cx("rounded-full px-3 py-1.5 text-[12.5px] ring-1 ring-line", p.active ? "text-ink-2" : "text-ink-4 line-through")}>{p.name}{p.phone && <span className="ms-1.5 text-ink-4" dir="ltr">{p.phone}</span>}</span>)}
          </div>
        )}
      </Card>
    </>
  );
}
