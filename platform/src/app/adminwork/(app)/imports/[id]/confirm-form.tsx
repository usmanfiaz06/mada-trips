"use client";
import { useMemo, useState } from "react";
import { ActionForm, SubmitButton } from "@/components/client";
import { Field, Input, Textarea, Select, Badge } from "@/components/ui";
import { useT } from "@/lib/i18n/client";
import { confirmImportAction } from "../actions";

const SERVICES = [
  { value: "flight", label: "Flight" }, { value: "hotel", label: "Hotel" }, { value: "visa", label: "Visa" },
  { value: "package", label: "Package" }, { value: "transport", label: "Transport" }, { value: "event", label: "Event" }, { value: "other", label: "Other" },
];
const METHODS = [{ value: "transfer", label: "Transfer" }, { value: "mada", label: "mada" }, { value: "card", label: "Card" }, { value: "cash", label: "Cash" }];

const toH = (v: string) => { const n = Number(String(v).replace(/,/g, "")); return Number.isFinite(n) ? Math.round(n * 100) : 0; };
const money = (h: number) => (h / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

type Opt = { value: string; label: string };
export type ConfirmProps = {
  id: string;
  defaults: { clientId: string; serviceType: string; description: string; travelDate: string; supplier: string; pnr: string; ticketNumbers: string; sellPrice: string; netCost: string; soldBy: string; supplierPay: "unpaid" | "bank" | "portal"; supplierPortalId: string };
  clients: Opt[]; sellers: Opt[]; accounts: Opt[]; portals: { id: string; name: string; headroom: number }[];
};

export function ConfirmForm({ id, defaults, clients, sellers, accounts, portals }: ConfirmProps) {
  const t = useT();
  const [sell, setSell] = useState(defaults.sellPrice);
  const [cost, setCost] = useState(defaults.netCost);
  const [paid, setPaid] = useState("");
  const [method, setMethod] = useState("transfer");
  const [supplierPay, setSupplierPay] = useState<"unpaid" | "bank" | "portal">(defaults.supplierPay);

  const margin = useMemo(() => toH(sell) - toH(cost), [sell, cost]);
  const paidH = toH(paid), sellH = toH(sell);
  const due = Math.max(0, sellH - paidH);
  const isCash = method === "cash";

  return (
    <ActionForm action={confirmImportAction} className="grid gap-5">
      <input type="hidden" name="id" value={id} />

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t("Client")} required>
          <Select name="clientId" defaultValue={defaults.clientId} placeholder={t("Choose the client")} options={clients} />
        </Field>
        <Field label={t("Service")}>
          <Select name="serviceType" defaultValue={defaults.serviceType || "flight"} options={SERVICES.map((s) => ({ value: s.value, label: t(s.label) }))} />
        </Field>
      </div>

      <Field label={t("Description / route")}>
        <Input name="description" defaultValue={defaults.description} placeholder="RUH → DXB → RUH" />
      </Field>

      <div className="grid gap-4 sm:grid-cols-3">
        <Field label={t("Supplier")}><Input name="supplier" defaultValue={defaults.supplier} /></Field>
        <Field label="PNR"><Input name="pnr" defaultValue={defaults.pnr} className="uppercase" /></Field>
        <Field label={t("Travel date")}><Input type="date" name="travelDate" defaultValue={defaults.travelDate} /></Field>
      </div>

      <Field label={t("Ticket number(s)")} hint={t("Already issued by the portal — kept on the sale.")}>
        <Input name="ticketNumbers" defaultValue={defaults.ticketNumbers} />
      </Field>

      <div className="grid gap-4 sm:grid-cols-3">
        <Field label={t("Selling price")} required>
          <Input name="sellPrice" inputMode="decimal" value={sell} onChange={(e) => setSell(e.target.value)} placeholder="0.00" />
        </Field>
        <Field label={t("Net cost")}>
          <Input name="netCost" inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} placeholder="0.00" />
        </Field>
        <Field label={t("Margin")}>
          <div className="field flex items-center justify-between bg-tile/50">
            <span className={margin < 0 ? "text-bad" : "text-ok"}>SAR {money(margin)}</span>
            <Badge tone={margin < 0 ? "bad" : "ok"}>{sellH > 0 ? `${Math.round((margin / sellH) * 100)}%` : "—"}</Badge>
          </div>
        </Field>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t("Sold by")}>
          <Select name="soldBy" defaultValue={defaults.soldBy} options={sellers} />
        </Field>
        <Field label={t("Mark as issued")} hint={t("The portal already issued this ticket.")}>
          <label className="field flex cursor-pointer items-center gap-2 bg-tile/50">
            <input type="checkbox" name="issueNow" defaultChecked className="size-4 accent-brand" />
            <span>{t("Record as an issued ticket")}</span>
          </label>
        </Field>
      </div>

      <fieldset className="rounded-2xl border border-line p-4">
        <legend className="px-1 text-[12.5px] font-medium text-ink-2">{t("Payment received now")}</legend>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label={t("Amount")}>
            <Input name="paidNow" inputMode="decimal" value={paid} onChange={(e) => setPaid(e.target.value)} placeholder="0.00" />
          </Field>
          <Field label={t("How")}>
            <Select name="paymentMethod" value={method} onChange={(e) => setMethod(e.target.value)} options={METHODS.map((m) => ({ value: m.value, label: t(m.label) }))} />
          </Field>
          {!isCash && (
            <Field label={t("Into account")}>
              <Select name="paymentAccount" options={accounts} placeholder={t("Choose bank")} />
            </Field>
          )}
        </div>
        <p className="mt-1 text-[12px] text-ink-3">
          {paidH > 0 && due > 0 ? `${t("On credit")}: SAR ${money(due)} ${t("will be owed")}.` : paidH > 0 ? t("Paid in full.") : t("Nothing collected yet — booked on credit.")}
        </p>
      </fieldset>

      <fieldset className="rounded-2xl border border-line p-4">
        <legend className="px-1 text-[12.5px] font-medium text-ink-2">{t("Supplier cost")}</legend>
        <Field label={t("How was the supplier paid?")}>
          <Select name="supplierPay" value={supplierPay} onChange={(e) => setSupplierPay(e.target.value as "unpaid" | "bank" | "portal")}
            options={[{ value: "unpaid", label: t("Not yet / record later") }, { value: "bank", label: t("Paid from a bank") }, { value: "portal", label: t("Drawn on a B2B portal") }]} />
        </Field>
        {supplierPay === "bank" && (
          <Field label={t("From which bank")} className="mt-3"><Select name="supplierAccount" options={accounts} placeholder={t("Choose bank")} /></Field>
        )}
        {supplierPay === "portal" && (
          <Field label={t("Which portal")} className="mt-3">
            <Select name="supplierPortalId" placeholder={t("Choose portal")} defaultValue={defaults.supplierPortalId}
              options={portals.map((p) => ({ value: p.id, label: `${p.name} · SAR ${money(p.headroom)} ${t("left")}` }))} />
          </Field>
        )}
      </fieldset>

      <div className="flex justify-end gap-2">
        <SubmitButton>{t("Confirm & create sale")}</SubmitButton>
      </div>
    </ActionForm>
  );
}
