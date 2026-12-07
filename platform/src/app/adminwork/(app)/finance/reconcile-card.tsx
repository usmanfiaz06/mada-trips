"use client";
import { useMemo, useState } from "react";
import { Scale, AlertTriangle } from "lucide-react";
import { useT } from "@/lib/i18n/client";
import { sar, toHalalas } from "@/lib/money";
import { ActionForm, SubmitButton } from "@/components/client";
import { ApprovalToggle } from "@/components/approval-toggle";
import { Card, CardHead, Input, Select, cx } from "@/components/ui";
import { reconcileBank } from "./actions";

type Acct = { key: string; name: string; balance: number };

const parseH = (s: string): number | null => { try { return s.trim() === "" ? null : toHalalas(s); } catch { return null; } };

/**
 * A director settles a bank account to what it really holds. Pick the account, see the balance we've computed,
 * then either state the actual balance (we book the difference) or post a direct adjustment. The difference and
 * a caution update live; a large correction must be confirmed. Everything is recorded through the approval route.
 */
export function ReconcileCard({ accounts, today, isDirector }: { accounts: Acct[]; today: string; isDirector: boolean }) {
  const t = useT();
  const [acctKey, setAcctKey] = useState(accounts[0]?.key ?? "");
  const [mode, setMode] = useState<"balance" | "adjust">("balance");
  const [target, setTarget] = useState("");
  const [amount, setAmount] = useState("");
  const [direction, setDirection] = useState<"in" | "out">("in");

  const acct = accounts.find((a) => a.key === acctKey) ?? accounts[0];
  const current = acct?.balance ?? 0;

  const { delta, resulting, valid } = useMemo(() => {
    if (mode === "balance") {
      const tH = parseH(target);
      if (tH === null) return { delta: 0, resulting: current, valid: false };
      return { delta: tH - current, resulting: tH, valid: tH - current !== 0 };
    }
    const aH = parseH(amount);
    if (aH === null || aH <= 0) return { delta: 0, resulting: current, valid: false };
    const d = direction === "in" ? aH : -aH;
    return { delta: d, resulting: current + d, valid: true };
  }, [mode, target, amount, direction, current]);

  const big = valid && (Math.abs(delta) >= 500_000 || (current > 0 && Math.abs(delta) >= current * 0.25));

  return (
    <Card className="mt-4">
      <CardHead title={<span className="flex items-center gap-2"><Scale className="size-4 text-ink-3" />{t("Reconcile & correct a balance")}</span>}
        hint={t("When a bank account's real balance differs from what we've tracked, set it right here. The difference is booked as a dated adjustment and recorded — a director's correction applies at once; anyone else's goes to the directors first.")} />

      <ActionForm action={reconcileBank} className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="space-y-3">
          <input type="hidden" name="account" value={acctKey} />
          <input type="hidden" name="mode" value={mode} />
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-[12px] text-ink-3">{t("Account")}</label>
              <Select value={acctKey} onChange={(e) => setAcctKey(e.target.value)} options={accounts.map((a) => ({ value: a.key, label: a.name }))} />
            </div>
            <div>
              <label className="mb-1.5 block text-[12px] text-ink-3">{t("Date")}</label>
              <Input type="date" name="date" defaultValue={today} max={today} />
            </div>
          </div>

          <div className="inline-flex rounded-full bg-sunken p-1 text-[13px]">
            {([["balance", t("Set the real balance")], ["adjust", t("Post an adjustment")]] as const).map(([k, l]) => (
              <button key={k} type="button" onClick={() => setMode(k)} className={cx("h-8 rounded-full px-3.5 transition", mode === k ? "bg-ink text-bg" : "text-ink-3 hover:text-ink")}>{l}</button>
            ))}
          </div>

          {mode === "balance" ? (
            <div>
              <label className="mb-1.5 block text-[12px] text-ink-3">{t("Actual balance in the bank (SAR)")}</label>
              <Input name="target" inputMode="decimal" dir="ltr" placeholder={t("e.g. 125,400.00")} value={target} onChange={(e) => setTarget(e.target.value)} />
            </div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1.5 block text-[12px] text-ink-3">{t("Direction")}</label>
                <Select name="direction" value={direction} onChange={(e) => setDirection(e.target.value as "in" | "out")}
                  options={[{ value: "in", label: t("Increase (+)") }, { value: "out", label: t("Decrease (−)") }]} />
              </div>
              <div>
                <label className="mb-1.5 block text-[12px] text-ink-3">{t("Amount (SAR)")}</label>
                <Input name="amount" inputMode="decimal" dir="ltr" placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} />
              </div>
            </div>
          )}

          <div>
            <label className="mb-1.5 block text-[12px] text-ink-3">{t("Reason (recorded)")}</label>
            <Input name="reason" placeholder={t("e.g. bank fee not captured, correcting a mistyped receipt")} maxLength={200} />
          </div>

          {big && (
            <label className="flex items-start gap-2 rounded-xl bg-warn-soft px-3.5 py-2.5 text-[12.5px] text-warn">
              <input type="checkbox" name="confirm" className="mt-0.5 size-4 accent-[var(--gold)]" />
              <span>{t("I've checked the bank and this correction of {v} is right.", { v: sar(Math.abs(delta), { unit: true }) })}</span>
            </label>
          )}
          {isDirector && <ApprovalToggle />}
          <SubmitButton variant="primary" size="sm">{mode === "balance" ? t("Reconcile account") : t("Post adjustment")}</SubmitButton>
        </div>

        {/* Live preview */}
        <div className="rounded-2xl bg-surface-2 p-4">
          <div className="text-[12px] text-ink-3">{acct?.name}</div>
          <dl className="mt-2 space-y-2 text-[13.5px]">
            <div className="flex items-center justify-between">
              <dt className="text-ink-3">{t("We've tracked")}</dt>
              <dd className="num text-ink" dir="ltr">{sar(current, { unit: true })}</dd>
            </div>
            <div className="flex items-center justify-between">
              <dt className="text-ink-3">{t("Difference")}</dt>
              <dd className={cx("num", !valid ? "text-ink-4" : delta > 0 ? "text-ok" : "text-bad")} dir="ltr">{valid ? sar(delta, { sign: true, unit: true }) : "—"}</dd>
            </div>
            <div className="flex items-center justify-between border-t border-line pt-2">
              <dt className="text-ink-2">{t("Will show")}</dt>
              <dd className="num font-medium text-ink" dir="ltr">{sar(resulting, { unit: true })}</dd>
            </div>
          </dl>
          {big && (
            <p className="mt-3 flex items-start gap-1.5 text-[12px] text-warn">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              {t("Large correction — please double-check against the bank before confirming.")}
            </p>
          )}
          <p className="mt-3 text-[11.5px] leading-relaxed text-ink-4">{t("Booked as a dated adjustment in this account's movements and logged to the activity trail.")}</p>
        </div>
      </ActionForm>
    </Card>
  );
}
