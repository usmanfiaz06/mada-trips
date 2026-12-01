"use client";
import { useActionState, useMemo, useState } from "react";
import { useT } from "@/lib/i18n/client";
import { useSubmit } from "@/components/client";
import { cx } from "@/components/ui";
import { StatementSheet } from "@/components/statement-sheet";
import type { StatementLine } from "@/lib/statements";
import { createStatementAction } from "./actions";
import { Loader2, ArrowRight } from "lucide-react";

const show = (h: number) => (h / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function StatementBuilder({ clientId, clientName, clientContact, lines, canSeeCost, today }: {
  clientId: string; clientName: string; clientContact: string | null; lines: StatementLine[]; canSeeCost: boolean; today: string;
}) {
  const t = useT();
  const [state, action, pending] = useActionState(createStatementAction, null as { error?: string } | null);
  const onSubmit = useSubmit(action);

  const [title, setTitle] = useState("Statement of Account");
  const [note, setNote] = useState("");
  const [showCost, setShowCost] = useState(false);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [unchecked, setUnchecked] = useState<Set<string>>(new Set());

  const visible = useMemo(() => lines.filter((l) => (!from || l.date >= from) && (!to || l.date <= to)), [lines, from, to]);
  const included = useMemo(() => visible.filter((l) => !unchecked.has(l.id)), [visible, unchecked]);
  const toggle = (id: string) => setUnchecked((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const allOn = included.length === visible.length && visible.length > 0;
  const setAll = (on: boolean) => setUnchecked(on ? new Set() : new Set(visible.map((l) => l.id)));

  const total = included.reduce((s, l) => s + l.sell, 0);

  return (
    <form onSubmit={onSubmit} className="grid gap-5 lg:grid-cols-[minmax(0,420px)_minmax(0,1fr)]">
      <input type="hidden" name="clientId" value={clientId} />
      <input type="hidden" name="title" value={title} />
      <input type="hidden" name="note" value={note} />
      <input type="hidden" name="from" value={from} />
      <input type="hidden" name="to" value={to} />
      {showCost && canSeeCost && <input type="hidden" name="showCost" value="on" />}
      {included.map((l) => <input key={l.id} type="hidden" name="bookingIds" value={l.id} />)}

      {/* Controls */}
      <div className="space-y-4">
        <section className="rounded-card bg-surface p-5 shadow-card space-y-3">
          <label className="block"><span className="mb-1 block text-[12px] font-medium text-ink-3">{t("Title")}</span>
            <input value={title} onChange={(e) => setTitle(e.target.value)} className="field h-10" /></label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block"><span className="mb-1 block text-[12px] font-medium text-ink-3">{t("Period from")}</span>
              <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="field h-10" dir="ltr" /></label>
            <label className="block"><span className="mb-1 block text-[12px] font-medium text-ink-3">{t("to")}</span>
              <input type="date" value={to} onChange={(e) => setTo(e.target.value)} max={today} className="field h-10" dir="ltr" /></label>
          </div>
          {canSeeCost && (
            <label className="flex items-center gap-2 text-[12.5px] text-ink-2">
              <input type="checkbox" checked={showCost} onChange={(e) => setShowCost(e.target.checked)} className="size-4 accent-[var(--gold)]" />
              {t("Include our cost & margin (internal copy)")}
            </label>
          )}
          <label className="block"><span className="mb-1 block text-[12px] font-medium text-ink-3">{t("Note (optional)")}</span>
            <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} className="field py-2" placeholder={t("e.g. Payment due within 30 days")} /></label>
        </section>

        <section className="rounded-card bg-surface p-5 shadow-card">
          <div className="mb-3 flex items-center justify-between">
            <span className="text-[13px] font-medium">{t("{n} of {m} tickets", { n: included.length, m: visible.length })}</span>
            <button type="button" onClick={() => setAll(!allOn)} className="text-[12.5px] text-ink-3 underline-offset-2 hover:text-ink hover:underline">{allOn ? t("Clear all") : t("Select all")}</button>
          </div>
          <ul className="max-h-[360px] space-y-1 overflow-y-auto">
            {visible.map((l) => {
              const on = !unchecked.has(l.id);
              return (
                <li key={l.id}>
                  <label className={cx("flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2 ring-1 transition", on ? "bg-surface-2 ring-line" : "ring-transparent opacity-55")}>
                    <input type="checkbox" checked={on} onChange={() => toggle(l.id)} className="size-4 accent-[var(--gold)]" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px]">{l.passenger || l.ref}</span>
                      <span className="block truncate text-[11.5px] text-ink-3">{l.date} · {l.reference}</span>
                    </span>
                    <span className="num shrink-0 text-[12.5px]" dir="ltr">{show(l.sell)}</span>
                  </label>
                </li>
              );
            })}
            {visible.length === 0 && <li className="px-3 py-6 text-center text-[13px] text-ink-3">{t("No un-billed tickets in this range.")}</li>}
          </ul>
        </section>

        {state?.error && <p className="rounded-xl bg-bad-soft px-4 py-3 text-[13px] text-bad">{state.error}</p>}
        <button type="submit" disabled={pending || included.length === 0} className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-full bg-[var(--gold)] text-[14px] font-medium text-white disabled:opacity-50">
          {pending ? <Loader2 className="size-4 animate-spin" /> : null}{t("Save statement")} · SAR {show(total)}<ArrowRight className="size-4 rtl:rotate-180" />
        </button>
      </div>

      {/* Live preview */}
      <div className="overflow-auto pb-10">
        <div className="origin-top scale-[0.62] sm:scale-75 md:scale-90 xl:scale-100">
          <StatementSheet
            statement={{ ref: t("Draft"), title: title || "Statement of Account", date: today, periodStart: from || null, periodEnd: to || null, note: note || null, showCost: showCost && canSeeCost, ticketCount: included.length }}
            clientName={clientName} clientContact={clientContact} lines={included} locale={t.locale}
          />
        </div>
      </div>

      <style>{`.sheet { width: 210mm; min-height: 297mm; }`}</style>
    </form>
  );
}
