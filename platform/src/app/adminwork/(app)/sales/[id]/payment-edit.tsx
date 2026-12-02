"use client";
import { useState } from "react";
import { Pencil } from "lucide-react";
import { useT } from "@/lib/i18n/client";
import { ActionForm, SubmitButton } from "@/components/client";
import { editPayment } from "../actions";

type Opt = { value: string; label: string };

export function PaymentEdit({ payment, bookingId, accounts, methods, today }: {
  payment: { id: string; amount: string; method: string; account: string; reference: string | null; clearedOn: string | null };
  bookingId: string; accounts: Opt[]; methods: { k: string; label: string }[]; today: string;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [method, setMethod] = useState(payment.method);
  const [cleared, setCleared] = useState(!!payment.clearedOn);
  const isCash = method === "cash";
  if (!open) return <button type="button" onClick={() => setOpen(true)} className="text-ink-3 hover:text-ink" aria-label={t("Edit payment")}><Pencil className="size-3.5" /></button>;
  return (
    <ActionForm action={editPayment} className="grid gap-2 rounded-xl bg-surface-2 p-2.5 text-start ring-1 ring-line sm:w-[320px]">
      <input type="hidden" name="paymentId" value={payment.id} /><input type="hidden" name="bookingId" value={bookingId} />
      <input type="hidden" name="method" value={method} />
      <input name="amount" defaultValue={payment.amount} inputMode="decimal" className="field h-9 num" dir="ltr" aria-label={t("Amount")} />
      <select value={method} onChange={(e) => setMethod(e.target.value)} className="field h-9" aria-label={t("Method")}>
        {methods.map((m) => <option key={m.k} value={m.k}>{t(m.label)}</option>)}
      </select>
      {!isCash && (
        <select name="account" defaultValue={payment.account === "cash" ? accounts[0]?.value : payment.account} className="field h-9" aria-label={t("Bank account")}>
          {accounts.map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}
        </select>
      )}
      <input name="reference" defaultValue={payment.reference ?? ""} placeholder={t("Reference (optional)")} className="field h-9" dir="ltr" />
      {!isCash && (
        <label className="flex items-center gap-2 text-[12.5px] text-ink-2">
          <input type="checkbox" name="cleared" checked={cleared} onChange={(e) => setCleared(e.target.checked)} className="size-4 accent-[var(--gold)]" />
          {t("Cleared in the bank")}
        </label>
      )}
      {!isCash && cleared && <input type="date" name="clearedOn" defaultValue={payment.clearedOn ?? today} max={today} className="field h-9" dir="ltr" />}
      <div className="flex items-center gap-2">
        <SubmitButton size="sm" variant="outline">{t("Save")}</SubmitButton>
        <SubmitButton size="sm" variant="danger" name="remove" value="1" confirm={t("Remove this payment?")}>{t("Remove")}</SubmitButton>
        <button type="button" onClick={() => setOpen(false)} className="text-[12.5px] text-ink-3 hover:text-ink">{t("Cancel")}</button>
      </div>
    </ActionForm>
  );
}
