import Link from "next/link";
import { Plus, Search, ReceiptText, Download, Wallet } from "lucide-react";
import { requireUser, can } from "@/lib/auth";
import { getT } from "@/lib/i18n";
import { querySales, salesFilterData, clientStanding, type SalesFilters } from "@/lib/sales-query";
import { BOOKING_STATUS, SERVICE } from "@/lib/labels";
import { fmtDate, riyadhDate } from "@/lib/dates";
import { sar } from "@/lib/money";
import { Badge, Card, Empty, LinkButton, Money, PageHeader, Table, Td, Th, Tabs, Meter, cx } from "@/components/ui";
import { ClientPicker } from "./client-picker";

export const metadata = { title: "Sales & bookings" };

export default async function SalesPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const u = await requireUser();
  const t = await getT();
  const sp = await searchParams;
  const status = sp.status ?? "all";
  const page = Math.max(1, Number(sp.page ?? 1));
  const f: SalesFilters = { status, q: sp.q, channel: sp.channel, service: sp.service, pay: sp.pay, supplier: sp.supplier, agent: sp.agent, supplierName: sp.supplierName, from: sp.from, to: sp.to, clientId: sp.clientId, page };
  const [data, opts, standing] = await Promise.all([
    querySales(u, f),
    salesFilterData(u),
    sp.clientId ? clientStanding(sp.clientId) : Promise.resolve(null),
  ]);

  const qs = (o: Record<string, string | undefined>) => {
    const p = new URLSearchParams(Object.entries({ ...sp, ...o }).filter(([, v]) => v) as [string, string][]);
    const s = p.toString();
    return `/adminwork/sales${s ? `?${s}` : ""}`;
  };
  const exportHref = () => {
    const p = new URLSearchParams(Object.entries(sp).filter(([k, v]) => v && k !== "page") as [string, string][]);
    const s = p.toString();
    return `/adminwork/api/sales-export${s ? `?${s}` : ""}`;
  };

  const tabs = [
    { key: "all", label: t("All") }, { key: "pending_issue", label: t("Waiting to issue") }, { key: "awaiting_credit", label: t("Awaiting credit") },
    { key: "returned", label: t("Sent back") }, { key: "unpaid", label: t("Unpaid") }, { key: "issued", label: t("Issued") },
    { key: "refunded", label: t("Refunded") }, { key: "void", label: t("Void") },
  ];
  const pages = Math.ceil(data.total / 50);
  const today = riyadhDate();

  const hasFilters = !!(sp.q || sp.channel || sp.service || sp.pay || sp.supplier || sp.agent || sp.supplierName || sp.from || sp.to || sp.clientId);
  const sel = (name: string, val: string | undefined, placeholder: string, options: [string, string][]) => (
    <select name={name} defaultValue={val ?? ""} className="field w-auto" aria-label={placeholder}>
      <option value="">{placeholder}</option>
      {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
    </select>
  );

  return (
    <>
      <PageHeader eyebrow={can(u, "sales.view_all") ? t("All teams") : t("Your team")} title={t("Sales & bookings")}
        subtitle={t("Filter by client, service, payment or supplier. See what's sold, the profit, what clients owe and what we owe suppliers.")}
        actions={can(u, "sales.create") && <LinkButton href="/adminwork/sales/new" variant="primary"><Plus className="size-4" />{t("New sale")}</LinkButton>} />

      <Tabs active={status} items={tabs.map((x) => ({ ...x, href: qs({ status: x.key === "all" ? undefined : x.key, page: undefined }) }))} />

      {/* Client account standing — shown when a single client is filtered. */}
      {standing && (
        <Card className="mb-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-[17px] font-semibold text-ink">{standing.name}</h2>
                <Badge tone={standing.type === "retail" ? "neutral" : "info"}>{standing.type === "retail" ? t("Retail") : t("Corporate")}</Badge>
              </div>
              <p className="mt-0.5 text-[12.5px] text-ink-3">{t("{n} sales · lifetime", { n: standing.lifetime_count })}</p>
            </div>
            <Link href={`/adminwork/clients/${standing.id}`} className="text-[13px] text-ink-3 underline-offset-4 hover:text-ink hover:underline">{t("Open client")}</Link>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-3 lg:grid-cols-6">
            <Field label={t("Lifetime sold")}><Money v={standing.lifetime_sold} /></Field>
            <Field label={t("Lifetime profit")}><Money v={standing.lifetime_profit} className={standing.lifetime_profit < 0 ? "text-bad" : undefined} /></Field>
            <Field label={t("Owed now")}><span className={standing.owed > 0 ? "text-ink" : "text-ink-3"}><Money v={standing.owed} /></span></Field>
            <Field label={t("Overdue")}><span className={standing.overdue > 0 ? "text-bad" : "text-ink-3"}><Money v={standing.overdue} /></span></Field>
            <div className="col-span-2 sm:col-span-1">
              <p className="text-[12px] text-ink-3">{t("Credit limit")}</p>
              <p className="mt-0.5"><Money v={standing.credit_limit} muted /></p>
            </div>
            <div className="col-span-2 sm:col-span-1">
              <p className="text-[12px] text-ink-3">{t("Credit left")}</p>
              <p className={cx("mt-0.5", standing.headroom < 0 ? "text-bad" : "text-ink")}><Money v={standing.headroom} muted /></p>
              {standing.credit_limit > 0 && <div className="mt-1.5"><Meter value={standing.owed} max={standing.credit_limit} tone={standing.headroom < 0 ? "bad" : standing.owed > standing.credit_limit * 0.8 ? "warn" : "ok"} /></div>}
            </div>
          </div>
        </Card>
      )}

      <Card pad={false}>
        <form className="flex flex-wrap items-center gap-2 p-4" action="/adminwork/sales">
          {status !== "all" && <input type="hidden" name="status" value={status} />}
          <div className="relative min-w-[200px] flex-1">
            <Search className="pointer-events-none absolute start-3.5 top-1/2 size-4 -translate-y-1/2 text-ink-3" />
            <input name="q" defaultValue={sp.q} placeholder={t("Ref, PNR, ticket, passenger, supplier…")} className="field ps-10" />
          </div>
          <ClientPicker clients={opts.clients} value={sp.clientId ?? ""} />
          {sel("channel", sp.channel, t("Any channel"), [["retail", t("Retail")], ["corporate", t("Corporate")]])}
          {sel("service", sp.service, t("Any service"), Object.entries(SERVICE).map(([k, v]) => [k, t(v)] as [string, string]))}
          {sel("pay", sp.pay, t("Any payment"), [["paid", t("Paid")], ["part", t("Part paid")], ["credit", t("On credit")], ["overdue", t("Overdue")], ["unpaid", t("Nothing paid")]])}
          {sel("supplier", sp.supplier, t("Any supplier state"), [["topay", t("Supplier to pay")], ["due", t("Supplier payment scheduled")], ["cycle", t("On a portal cycle")], ["bsp", t("Via IATA/BSP")], ["paid", t("Supplier paid")]])}
          {opts.agents.length > 1 && sel("agent", sp.agent, t("Any agent"), opts.agents.map((a) => [a.id, a.name] as [string, string]))}
          <input type="date" name="from" defaultValue={sp.from} className="field w-auto" aria-label={t("From")} />
          <input type="date" name="to" defaultValue={sp.to} className="field w-auto" aria-label={t("To")} />
          <button className="h-[42px] rounded-full bg-ink px-5 text-[13.5px] text-bg">{t("Filter")}</button>
          {hasFilters && <Link href="/adminwork/sales" className="px-2 text-[13px] text-ink-3 hover:text-ink">{t("Clear")}</Link>}
          <a href={exportHref()} className="ms-auto inline-flex h-[42px] items-center gap-1.5 rounded-full px-4 text-[13px] text-ink-2 ring-1 ring-line hover:text-ink hover:ring-line-strong"><Download className="size-4" />{t("Export CSV")}</a>
        </form>

        {/* Money summary for the current filter. */}
        <div className="grid grid-cols-2 gap-px border-y border-line bg-line sm:grid-cols-3 lg:grid-cols-6">
          <Sum label={t("Sales")} value={<span className="num text-ink">{data.total}</span>} />
          <Sum label={t("Sold")} value={<Money v={data.sold} muted />} />
          <Sum label={t("Profit")} value={<Money v={data.margin} muted className={data.margin < 0 ? "text-bad" : "text-ink"} />} />
          <Sum label={t("Received")} value={<Money v={data.received} muted />} />
          <Sum label={t("Clients owe us")} value={<Money v={data.owed} muted />} sub={data.overdue > 0 ? <span className="text-bad">{t("{v} overdue", { v: sar(data.overdue) })}</span> : undefined} href={data.overdue > 0 ? qs({ pay: "overdue", page: undefined }) : undefined} />
          <Sum label={t("We owe suppliers")} value={<Money v={data.supplierPayable} muted className={data.supplierPayable > 0 ? "text-ink" : "text-ink-3"} />} href={data.supplierPayable > 0 ? qs({ supplier: "topay", page: undefined }) : undefined} icon={data.supplierPayable > 0 ? <Wallet className="size-3.5" /> : undefined} />
        </div>

        {data.rows.length === 0 ? (
          <Empty icon={<ReceiptText className="size-5" />} title={t("No sales match")} hint={t("Try a different filter or search.")} />
        ) : (
          <Table>
            <thead><tr>
              <Th>{t("Sale")}</Th><Th>{t("Client · passenger")}</Th><Th>{t("Service")}</Th>
              <Th align="end">{t("Sell")}</Th><Th align="end">{t("Profit")}</Th><Th>{t("Payment")}</Th><Th>{t("Supplier")}</Th><Th>{t("Status")}</Th>
            </tr></thead>
            <tbody>
              {data.rows.map((r) => {
                const margin = r.sell_price - r.net_cost;
                const st = BOOKING_STATUS[r.status];
                const fully = r.paid >= r.sell_price;
                const voided = r.status === "void" || r.status === "refunded";
                return (
                  <tr key={r.id} className="group transition hover:bg-surface-2">
                    <Td><Link href={`/adminwork/sales/${r.id}`} className="block"><span className="num whitespace-nowrap font-medium text-ink group-hover:underline group-hover:decoration-gold group-hover:decoration-2 group-hover:underline-offset-4">{r.ref}</span>
                      <span className="block text-[12px] text-ink-3">{fmtDate(r.business_date, t.locale)} · {r.seller.split(" ")[0]}</span></Link></Td>
                    <Td><span className="block max-w-[200px] truncate text-ink">{r.client_name}</span><span className="block max-w-[200px] truncate text-[12px] text-ink-3">{r.passengers}</span></Td>
                    <Td><span className="block">{t(SERVICE[r.service_type] ?? r.service_type)}</span><span className="block max-w-[160px] truncate text-[12px] text-ink-3" dir="ltr">{r.pnr ? r.pnr : r.description}</span></Td>
                    <Td align="end"><span className="num text-ink" dir="ltr">{sar(r.sell_price)}</span></Td>
                    <Td align="end"><span className={cx("num", margin < 0 ? "text-bad" : "text-ink-2")} dir="ltr">{sar(margin)}</span></Td>
                    <Td>
                      {voided ? <span className="text-ink-4">—</span> : fully ? <Badge tone="ok" dot>{t("Paid")}</Badge> : r.paid > 0 ? <Badge tone="warn" dot>{t("Part paid")}</Badge> : r.on_credit ? <Badge tone="info" dot>{t("On credit")}</Badge> : <Badge tone="bad" dot>{t("Unpaid")}</Badge>}
                      {!voided && r.owed > 0 && <span className="mt-0.5 block text-[11.5px] text-ink-3"><span className="num" dir="ltr">{sar(r.owed)}</span> {t("owed")}{r.due_date && <span className={cx("ms-1", r.overdue && "font-medium text-bad")}>· {r.overdue ? t("overdue {d}", { d: fmtDate(r.due_date, t.locale) }) : t("due {d}", { d: fmtDate(r.due_date, t.locale) })}</span>}</span>}
                    </Td>
                    <Td><SupplierCell r={r} t={t} today={today} /></Td>
                    <Td><Badge tone={st.tone}>{t(st.label)}</Badge></Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
        {pages > 1 && (
          <div className="flex items-center justify-between border-t border-line px-6 py-3 text-[13px] text-ink-3">
            <span>{t("Page {p} of {n}", { p: page, n: pages })}</span>
            <div className="flex gap-2">
              {page > 1 && <LinkButton href={qs({ page: String(page - 1) })} variant="outline" size="sm">{t("Previous")}</LinkButton>}
              {page < pages && <LinkButton href={qs({ page: String(page + 1) })} variant="outline" size="sm">{t("Next")}</LinkButton>}
            </div>
          </div>
        )}
      </Card>
    </>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <div><p className="text-[12px] text-ink-3">{label}</p><p className="mt-0.5 text-[15px] text-ink">{children}</p></div>;
}

function Sum({ label, value, sub, href, icon }: { label: string; value: React.ReactNode; sub?: React.ReactNode; href?: string; icon?: React.ReactNode }) {
  const body = (
    <div className={cx("flex h-full flex-col bg-surface-2 px-5 py-3", href && "transition hover:bg-surface")}>
      <span className="flex items-center gap-1.5 text-[12px] text-ink-3">{icon}{label}</span>
      <span className="mt-1 text-[15px]">{value}</span>
      {sub && <span className="mt-0.5 text-[11.5px]">{sub}</span>}
    </div>
  );
  return href ? <Link href={href} className="block">{body}</Link> : body;
}

type Row = Awaited<ReturnType<typeof querySales>>["rows"][number];
function SupplierCell({ r, t, today }: { r: Row; t: Awaited<ReturnType<typeof getT>>; today: string }) {
  if (r.status === "void" || r.status === "refunded") return <span className="text-ink-4">—</span>;
  if (r.net_cost <= 0) return <span className="text-ink-4">—</span>;
  if (r.via_bsp) return <Badge tone="neutral" dot>{t("Via BSP")}</Badge>;
  if (r.supplier_paid) return <div><Badge tone="ok" dot>{t("Paid")}</Badge>{r.supplier && <span className="mt-0.5 block max-w-[140px] truncate text-[11.5px] text-ink-3">{r.supplier}</span>}</div>;
  if (r.on_cycle) return <div><Badge tone="info" dot>{t("On cycle")}</Badge>{r.supplier_pay_due && <span className="mt-0.5 block text-[11.5px] text-ink-3">{t("due {d}", { d: fmtDate(r.supplier_pay_due, t.locale) })}</span>}</div>;
  const late = r.supplier_pay_due && r.supplier_pay_due < today;
  return (
    <div>
      <Badge tone={late ? "bad" : "warn"} dot>{t("To pay")}</Badge>
      <span className="mt-0.5 block text-[11.5px] text-ink-3">
        <span className="num" dir="ltr">{sar(r.net_cost)}</span>
        {r.supplier_pay_due && <span className={cx("ms-1", late && "font-medium text-bad")}>· {late ? t("overdue {d}", { d: fmtDate(r.supplier_pay_due, t.locale) }) : t("by {d}", { d: fmtDate(r.supplier_pay_due, t.locale) })}</span>}
      </span>
    </div>
  );
}
