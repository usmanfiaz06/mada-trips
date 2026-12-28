import Link from "next/link";
import { requirePerm, can } from "@/lib/auth";
import { getT } from "@/lib/i18n";
import { fmtDate, timeAgo } from "@/lib/dates";
import { getSettings } from "@/lib/settings";
import { latestRun, recentRuns, type OpsFinding } from "@/lib/ops-agent";
import { PageHeader, Card, CardHead, Badge, Empty, Money, type Tone } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { Bot, ArrowRight, CheckCircle2, Zap, CalendarClock } from "lucide-react";
import { runOpsAgentNow, setAutoConfirm, setAutoBillLeases } from "./actions";

export const metadata = { title: "Ops agent" };

const GROUPS: { kind: string; label: string }[] = [
  { kind: "overdue", label: "Overdue payments" },
  { kind: "over_limit", label: "Over credit limit" },
  { kind: "thin_margin", label: "Thin / negative margins" },
  { kind: "supplier_unpaid", label: "Supplier costs unpaid" },
  { kind: "supplier_refund", label: "Supplier refunds due" },
  { kind: "lease_due", label: "Lease payments due" },
  { kind: "lease_unbilled", label: "Lease months to bill" },
  { kind: "lease_istimara", label: "Istimara expiring" },
  { kind: "lease_insurance", label: "Insurance expiring" },
  { kind: "lease_driverdoc", label: "Driver licence / iqama expiring" },
  { kind: "lease_ending", label: "Leases ending (renew / close)" },
  { kind: "stale_import", label: "Imports waiting" },
  { kind: "close_unverified", label: "Closes to verify" },
];
const TONE: Record<string, Tone> = { urgent: "bad", warn: "warn", info: "neutral" };
const hrefFor = (f: OpsFinding): string | null => {
  if (!f.linkId) return null;
  if (f.linkType === "booking") return `/adminwork/sales/${f.linkId}`;
  if (f.linkType === "client") return `/adminwork/clients/${f.linkId}`;
  if (f.linkType === "import") return `/adminwork/imports/${f.linkId}`;
  if (f.linkType === "lease") return `/adminwork/leases/${f.linkId}`;
  if (f.linkType === "close") return `/adminwork/close`;
  return null;
};

export default async function Automations() {
  const t = await getT();
  const u = await requirePerm("finance.view");
  const [run, history, s] = await Promise.all([latestRun(), recentRuns(), getSettings()]);
  const autoOn = !!s.autoConfirmImports;
  const autoBillOn = !!s.autoBillLeases;
  const canManage = can(u, "settings.manage");
  const findings = (run?.findings as OpsFinding[] | undefined) ?? [];
  const byKind = new Map<string, OpsFinding[]>();
  for (const f of findings) { const a = byKind.get(f.kind) ?? []; a.push(f); byKind.set(f.kind, a); }

  return (
    <>
      <PageHeader eyebrow={t("Automation")} title={t("Ops agent")}
        subtitle={t("A scheduled sweep of the whole operation. It flags everything needing attention and opens follow-up tasks — so nothing slips.")}
        actions={<form action={runOpsAgentNow}><SubmitButton>{t("Run now")}</SubmitButton></form>} />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,300px)]">
          <div className="grid gap-4">
            {!run ? (
              <Card><Empty icon={<Bot className="size-5" />} title={t("Not run yet")} hint={t("Run it now, or it will run automatically on its daily schedule.")} /></Card>
            ) : findings.length === 0 ? (
              <Card><div className="flex items-center gap-3 py-4 text-ink-2"><CheckCircle2 className="size-6 text-ok" /><div><div className="font-medium text-ink">{t("All clear")}</div><div className="text-[13px] text-ink-3">{t("Nothing needs attention right now.")}</div></div></div></Card>
            ) : GROUPS.map(({ kind, label }) => {
              const items = byKind.get(kind);
              if (!items || !items.length) return null;
              return (
                <Card key={kind}>
                  <CardHead title={t(label)} hint={`${items.length}`} />
                  <ul className="grid gap-1.5">
                    {items.map((f, i) => {
                      const href = hrefFor(f);
                      const body = (
                        <div className="flex items-center gap-3 rounded-xl bg-tile/40 px-3.5 py-2.5">
                          <Badge tone={TONE[f.severity] ?? "neutral"}>{t(f.severity === "urgent" ? "Urgent" : f.severity === "warn" ? "Review" : "Note")}</Badge>
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[13.5px] font-medium text-ink">{f.title}</div>
                            <div className="truncate text-[12.5px] text-ink-3">{f.detail}</div>
                          </div>
                          {typeof f.amount === "number" && <Money v={f.amount} className="shrink-0 text-[13px] text-ink-2" />}
                          {href && <ArrowRight className="size-4 shrink-0 text-ink-3 rtl:rotate-180" />}
                        </div>
                      );
                      return <li key={i}>{href ? <Link href={href} className="block transition hover:opacity-80">{body}</Link> : body}</li>;
                    })}
                  </ul>
                </Card>
              );
            })}
          </div>

          <div className="grid content-start gap-6">
            <Card>
              <CardHead title={t("Auto-confirm clean imports")} action={<Badge tone={autoOn ? "ok" : "neutral"} dot>{autoOn ? t("On") : t("Off")}</Badge>} />
              <p className="mb-3 flex items-start gap-2 text-[12.5px] text-ink-3"><Zap className="mt-0.5 size-4 shrink-0 text-gold" />{t("When on, a booking that arrives with a matched client, a sane margin, a known sender and no duplicate PNR is turned into a sale automatically — no clicks. Anything less waits for review. Sales book on credit with the supplier left unpaid.")}</p>
              {canManage ? (
                <form action={setAutoConfirm}>
                  <input type="hidden" name="on" value={autoOn ? "0" : "1"} />
                  <SubmitButton variant={autoOn ? "outline" : "primary"} size="sm">{autoOn ? t("Turn off") : t("Turn on")}</SubmitButton>
                </form>
              ) : <p className="text-[12px] text-ink-4">{t("A director can change this.")}</p>}
            </Card>
            <Card>
              <CardHead title={t("Auto-bill lease months")} action={<Badge tone={autoBillOn ? "ok" : "neutral"} dot>{autoBillOn ? t("On") : t("Off")}</Badge>} />
              <p className="mb-3 flex items-start gap-2 text-[12.5px] text-ink-3"><CalendarClock className="mt-0.5 size-4 shrink-0 text-gold" />{t("When on, each vehicle-lease month is raised as a sale automatically the day it falls due, through the usual credit rules — catching up any months in arrears. Turn a single lease off on its own page. When off, bill each month by hand.")}</p>
              {canManage ? (
                <form action={setAutoBillLeases}>
                  <input type="hidden" name="on" value={autoBillOn ? "0" : "1"} />
                  <SubmitButton variant={autoBillOn ? "outline" : "primary"} size="sm">{autoBillOn ? t("Turn off") : t("Turn on")}</SubmitButton>
                </form>
              ) : <p className="text-[12px] text-ink-4">{t("A director can change this.")}</p>}
            </Card>
            {run && (
              <Card>
                <CardHead title={t("Last run")} />
                <div className="grid gap-1.5 text-[13px]">
                  <div className="flex justify-between"><span className="text-ink-3">{t("When")}</span><span title={fmtDate(run.createdAt, t.locale, true)}>{timeAgo(run.createdAt, t.locale)}</span></div>
                  <div className="flex justify-between"><span className="text-ink-3">{t("Trigger")}</span><span>{run.trigger === "cron" ? t("Scheduled") : t("Manual")}</span></div>
                  {!!(run.stats as Record<string, number>)?.auto_confirmed && <div className="flex justify-between"><span className="text-ink-3">{t("Auto-confirmed")}</span><span>{(run.stats as Record<string, number>).auto_confirmed}</span></div>}
                  {!!(run.stats as Record<string, number>)?.leases_billed && <div className="flex justify-between"><span className="text-ink-3">{t("Lease months billed")}</span><span>{(run.stats as Record<string, number>).leases_billed}</span></div>}
                  <div className="flex justify-between"><span className="text-ink-3">{t("Findings")}</span><span>{findings.length}</span></div>
                  <div className="flex justify-between"><span className="text-ink-3">{t("Tasks opened")}</span><span>{run.tasksCreated}</span></div>
                </div>
              </Card>
            )}
            {run && (
              <Card>
                <CardHead title={t("Recent runs")} />
                <ul className="grid gap-1 text-[12.5px]">
                  {history.map((h) => {
                    const n = (h.findings as OpsFinding[]).length;
                    return <li key={h.id} className="flex items-center justify-between py-1"><span className="text-ink-2">{h.ref} · {h.trigger === "cron" ? t("Scheduled") : t("Manual")}</span><span className="text-ink-3">{n} · {timeAgo(h.createdAt, t.locale)}</span></li>;
                  })}
                </ul>
              </Card>
            )}
          </div>
      </div>
    </>
  );
}
