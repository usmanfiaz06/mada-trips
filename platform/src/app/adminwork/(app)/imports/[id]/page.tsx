import Link from "next/link";
import { notFound } from "next/navigation";
import { eq, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { requirePerm } from "@/lib/auth";
import { getT } from "@/lib/i18n";
import { amountInput } from "@/lib/money";
import { accountOptions } from "@/lib/accounts";
import { portalBalances } from "@/lib/portals";
import { importById } from "@/lib/imports";
import { PageHeader, Card, CardHead, Badge, KV, Notice } from "@/components/ui";
import { ConfirmAction } from "@/components/client";
import { ArrowLeft } from "lucide-react";
import { ConfirmForm } from "./confirm-form";
import { dismissImportForm } from "../actions";

export const metadata = { title: "Confirm import" };

type Flight = { kind: "flight"; airline: string; flightNo: string; fromCode: string; toCode: string; departDate: string; departTime: string };

export default async function ConfirmImport({ params }: { params: Promise<{ id: string }> }) {
  const u = await requirePerm("sales.create");
  const t = await getT();
  const { id } = await params;
  const imp = await importById(db, id);
  if (!imp) notFound();

  if (imp.status !== "pending") {
    return (
      <>
        <PageHeader eyebrow={t("Import")} title={imp.ref} />
        <Card>
          <Notice tone={imp.status === "confirmed" ? "ok" : "neutral"} title={imp.status === "confirmed" ? t("Already confirmed") : t("Dismissed")}>
            {imp.status === "confirmed" && imp.bookingId
              ? <Link href={`/adminwork/sales/${imp.bookingId}`} className="text-brand underline">{t("Open the sale")}</Link>
              : t("This import is no longer in the inbox.")}
          </Notice>
        </Card>
      </>
    );
  }

  const clientRows = await db.select({ id: schema.clients.id, name: schema.clients.name }).from(schema.clients).orderBy(schema.clients.name).limit(1000);
  const clients = clientRows.map((c) => ({ value: c.id, label: c.name }));
  const sellerRows = await db.select({ id: schema.users.id, name: schema.users.name }).from(schema.users).where(eq(schema.users.active, true)).orderBy(schema.users.name);
  const sellers = [...sellerRows.filter((r) => r.id === u.id), ...sellerRows.filter((r) => r.id !== u.id)].map((s) => ({ value: s.id, label: s.name }));
  const accounts = await accountOptions();
  const portals = (await portalBalances()).filter((p) => p.active).map((p) => ({ id: p.id, name: p.name, headroom: p.headroom }));

  const itinerary = (imp.details as { itinerary?: { items?: unknown[] } } | null)?.itinerary;
  const legs = (itinerary?.items ?? []).filter((x): x is Flight => (x as { kind?: string }).kind === "flight");
  const travellers = (imp.travellers as { name: string }[] | null) ?? [];
  const sourceFile = (imp.details as { sourceFile?: string } | null)?.sourceFile ?? null;
  // If the supplier we read is one of our B2B portals, default the supplier cost to be drawn on that portal.
  const supplierPortal = imp.supplier ? portals.find((p) => p.name.toLowerCase().includes(imp.supplier!.toLowerCase()) || imp.supplier!.toLowerCase().includes(p.name.toLowerCase())) : undefined;
  // The agent this booking is credited to (matched from the sender). Fall back to the person confirming.
  const agent = imp.createdBy ? sellerRows.find((r) => r.id === imp.createdBy) : null;
  const senderLabel = imp.fromName && imp.fromEmail ? `${imp.fromName} · ${imp.fromEmail}` : (imp.fromName || imp.fromEmail || "—");
  const defaultSoldBy = agent ? agent.id : u.id;

  return (
    <>
      <PageHeader eyebrow={t("Automation")} title={t("Confirm this booking")} subtitle={imp.ref}
        actions={<Link href="/adminwork/imports" className="inline-flex items-center gap-1.5 text-[13px] text-ink-2 hover:text-ink"><ArrowLeft className="size-4 rtl:rotate-180" />{t("Back to inbox")}</Link>} />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,340px)]">
        <Card>
          <CardHead title={t("Review & confirm")} hint={t("Check the figures, then create the sale.")} />
          <ConfirmForm id={imp.id} clients={clients} sellers={sellers} accounts={accounts} portals={portals}
            defaults={{
              clientId: imp.matchedClientId ?? "",
              serviceType: imp.serviceType ?? "flight",
              description: imp.description ?? "",
              travelDate: imp.travelDate ?? "",
              supplier: imp.supplier ?? "",
              pnr: imp.pnr ?? "",
              ticketNumbers: imp.ticketNumbers ?? "",
              sellPrice: imp.sellPrice != null ? amountInput(Number(imp.sellPrice)) : "",
              netCost: imp.netCost != null ? amountInput(Number(imp.netCost)) : "",
              soldBy: defaultSoldBy,
              supplierPay: supplierPortal ? "portal" : "unpaid",
              supplierPortalId: supplierPortal?.id ?? "",
            }} />
        </Card>

        <div className="grid content-start gap-6">
          <Card>
            <CardHead title={t("What we read")} />
            <KV cols={1} items={[
              [t("Source"), imp.source === "email" ? t("Email") : t("Added by hand")],
              ...(imp.source === "email" ? [[t("Sent by"), senderLabel] as [string, string]] : []),
              ...(sourceFile ? [[t("Read from"), sourceFile] as [string, string]] : []),
              [t("Passengers"), travellers.length ? travellers.map((x) => x.name).join(", ") : (imp.passengers || "—")],
              ["PNR", imp.pnr || "—"],
              [t("Tickets"), imp.ticketNumbers || "—"],
              [t("Client hint"), imp.clientHint || "—"],
            ]} />
            <div className="mt-3 flex flex-wrap gap-2">
              {agent
                ? <Badge tone="ok" dot>{t("Credited to")} {agent.name}</Badge>
                : imp.source === "email" && <Badge tone="warn" dot>{t("Sender not a known agent — set sold-by")}</Badge>}
              {imp.matchedClientId && <Badge tone="ok" dot>{t("Matched to an existing client")}</Badge>}
            </div>
            {legs.length > 0 && (
              <div className="mt-4 grid gap-1.5">
                {legs.map((f, i) => (
                  <div key={i} className="flex items-center justify-between rounded-xl bg-tile/50 px-3 py-2 text-[13px]">
                    <span className="font-medium">{f.fromCode} → {f.toCode}</span>
                    <span className="text-ink-3">{f.airline} {f.flightNo} · {f.departDate} {f.departTime}</span>
                  </div>
                ))}
              </div>
            )}
          </Card>

          {imp.rawText && (
            <Card>
              <CardHead title={t("Original text")} />
              <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-xl bg-tile/50 p-3 text-[12px] leading-relaxed text-ink-2">{imp.rawText}</pre>
            </Card>
          )}

          <Card>
            <CardHead title={t("Not a sale?")} />
            <p className="mb-3 text-[13px] text-ink-3">{t("Dismiss it to clear it from the inbox. Nothing is recorded.")}</p>
            <ConfirmAction action={dismissImportForm} fields={{ id: imp.id }} label={t("Dismiss import")} confirm={t("Dismiss this import? It won't create a sale.")} variant="outline" />
          </Card>
        </div>
      </div>
    </>
  );
}
