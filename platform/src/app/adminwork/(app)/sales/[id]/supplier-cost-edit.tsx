"use client";
import { useState } from "react";
import { useT } from "@/lib/i18n/client";
import { ActionForm, SubmitButton } from "@/components/client";
import { editSupplierCost } from "../actions";

type Props = { id: string; supplier: string; paidOrPending: boolean; canReverse: boolean; payDue: string };

export function SupplierCostEdit({ id, supplier, paidOrPending, canReverse, payDue }: Props) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [unpay, setUnpay] = useState(false);

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="mt-3 text-[12.5px] text-ink-3 underline decoration-ink-4 decoration-1 underline-offset-4 hover:text-ink">
        {t("Edit supplier cost")}
      </button>
    );
  }

  // The "pay in N days" schedule applies whenever the cost is (or is about to be) unpaid.
  const showSchedule = !paidOrPending || (canReverse && unpay);

  return (
    <ActionForm action={editSupplierCost} className="mt-3 grid gap-3 rounded-2xl bg-surface-2 p-3.5 ring-1 ring-line">
      <input type="hidden" name="id" value={id} />
      <label className="grid gap-1.5">
        <span className="text-[12.5px] text-ink-3">{t("Supplier")}</span>
        <input name="supplierName" defaultValue={supplier} className="field" placeholder={t("e.g. Akbar Travel, Ethiopian Airlines")} />
      </label>

      {paidOrPending && (
        canReverse ? (
          <label className="flex items-center gap-2 text-[13px] text-ink-2">
            <input type="checkbox" name="markUnpaid" value="1" checked={unpay} onChange={(e) => setUnpay(e.target.checked)} className="size-4 accent-brand" />
            <span>{t("Mark as not paid yet (reverses the recorded payment)")}</span>
          </label>
        ) : <p className="text-[12px] text-ink-4">{t("A director can change whether this is paid.")}</p>
      )}

      {showSchedule && (
        <div className="grid gap-1.5">
          <label className="grid gap-1.5">
            <span className="text-[12.5px] text-ink-3">{t("Plan to pay in (days)")}</span>
            <input name="payInDays" type="number" min={1} max={365} inputMode="numeric" className="field num" dir="ltr" placeholder={t("e.g. 7 — leave blank for no date")} />
          </label>
          {payDue && !unpay && (
            <label className="flex items-center gap-2 text-[12.5px] text-ink-3">
              <input type="checkbox" name="clearSchedule" value="1" className="size-4 accent-brand" />
              <span>{t("Clear the current plan ({d})", { d: payDue })}</span>
            </label>
          )}
        </div>
      )}

      <div className="flex items-center gap-2">
        <SubmitButton variant="primary" size="sm">{t("Save")}</SubmitButton>
        <button type="button" onClick={() => setOpen(false)} className="text-[13px] text-ink-3 hover:text-ink">{t("Cancel")}</button>
      </div>
    </ActionForm>
  );
}
