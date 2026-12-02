import Link from "next/link";
import { requirePerm } from "@/lib/auth";
import { getT } from "@/lib/i18n";
import { timeAgo } from "@/lib/dates";
import { listPendingImports } from "@/lib/imports";
import { PageHeader, Card, CardHead, Badge, Empty, Money } from "@/components/ui";
import { MailPlus, ArrowRight } from "lucide-react";
import { CaptureForm } from "./capture-form";

export const metadata = { title: "Import inbox" };

export default async function ImportsInbox() {
  const u = await requirePerm("sales.create");
  const t = await getT();
  const pending = await listPendingImports();

  return (
    <>
      <PageHeader eyebrow={t("Automation")} title={t("Import inbox")}
        subtitle={t("Bookings forwarded from Amadeus, iTrip, TBO or a B2B portal land here pre-filled. Review once, confirm, and the sale is logged.")} />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,360px)]">
        <Card>
          <CardHead title={t("Waiting to confirm")} hint={pending.length ? `${pending.length} ${t("pending")}` : undefined} />
          {pending.length === 0 ? (
            <Empty icon={<MailPlus className="size-5" />} title={t("Nothing waiting")}
              hint={t("Forward a booking to the import mailbox, or paste one on the right, and it will appear here.")} />
          ) : (
            <ul className="grid gap-2">
              {pending.map((imp) => {
                const price = imp.sellPrice != null ? Number(imp.sellPrice) : null;
                const cost = imp.netCost != null ? Number(imp.netCost) : null;
                return (
                  <li key={imp.id}>
                    <Link href={`/adminwork/imports/${imp.id}`}
                      className="group flex items-center gap-3 rounded-2xl border border-line bg-tile/40 px-4 py-3 transition hover:border-brand/40 hover:bg-tile">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-ink">{imp.description || imp.passengers || imp.subject || t("Booking")}</span>
                          <Badge tone={imp.source === "email" ? "brand" : "neutral"}>{imp.source === "email" ? t("Email") : t("Added by hand")}</Badge>
                          {imp.pnr && <Badge tone="neutral">PNR {imp.pnr}</Badge>}
                        </div>
                        <div className="mt-0.5 truncate text-[12.5px] text-ink-3">
                          {imp.ref}
                          {imp.source === "email" && (imp.fromName || imp.fromEmail) ? ` · ${t("from")} ${imp.fromName || imp.fromEmail}` : ""}
                          {imp.supplier ? ` · ${imp.supplier}` : ""}
                          {imp.clientHint ? ` · ${t("for")} ${imp.clientHint}` : ""}
                          {` · ${timeAgo(imp.createdAt, t.locale)}`}
                        </div>
                      </div>
                      <div className="text-end">
                        {price != null ? <Money v={price} className="font-semibold text-ink" /> : <span className="text-[12.5px] text-ink-3">{t("Needs price")}</span>}
                        {cost != null && price != null && <div className="text-[12px] text-ink-3">{t("margin")} <Money v={price - cost} /></div>}
                      </div>
                      <ArrowRight className="size-4 shrink-0 text-ink-3 transition group-hover:translate-x-0.5 group-hover:text-brand rtl:rotate-180" />
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        <Card>
          <CardHead title={t("Capture a booking")} hint={t("Paste or attach")} />
          <CaptureForm />
        </Card>
      </div>
    </>
  );
}
