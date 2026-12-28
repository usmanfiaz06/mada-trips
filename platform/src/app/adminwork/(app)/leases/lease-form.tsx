"use client";
import { useT } from "@/lib/i18n/client";
import { ActionForm, SubmitButton } from "@/components/client";
import { Card, Field, Input, Select } from "@/components/ui";
import { saveLease } from "./actions";

type Opt = { id: string; name: string };
export type LeaseFormValues = {
  id?: string; status: string; supplierId: string; clientId: string;
  make: string; model: string; year: string; color: string; plate: string; istimara: string; istimaraExpiry: string; vin: string;
  insuranceCompany: string; insurancePolicyNo: string; insuranceExpiry: string;
  driverName: string; driverPhone: string; driverIdNo: string;
  supplierMonthly: string; termMonths: string; startDate: string; supplierBillDay: string;
  clientMonthly: string; clientTermMonths: string; clientBillOffsetDays: string; autoBill: boolean; note: string;
};

const EMPTY: LeaseFormValues = {
  status: "active", supplierId: "", clientId: "", make: "", model: "", year: "", color: "", plate: "", istimara: "", istimaraExpiry: "", vin: "",
  insuranceCompany: "", insurancePolicyNo: "", insuranceExpiry: "",
  driverName: "", driverPhone: "", driverIdNo: "", supplierMonthly: "", termMonths: "12", startDate: "", supplierBillDay: "1",
  clientMonthly: "", clientTermMonths: "12", clientBillOffsetDays: "30", autoBill: true, note: "",
};

export function LeaseForm({ suppliers, clients, value, mode = "new" }: { suppliers: Opt[]; clients: Opt[]; value?: Partial<LeaseFormValues>; mode?: "new" | "edit" }) {
  const t = useT();
  const v = { ...EMPTY, ...value };
  const isEdit = mode === "edit";
  const supplierOpts = [{ value: "", label: t("— choose partner —") }, ...suppliers.map((s) => ({ value: s.id, label: s.name }))];
  const clientOpts = [{ value: "", label: t("— unassigned —") }, ...clients.map((c) => ({ value: c.id, label: c.name }))];
  const statusOpts = ["active", "draft", "ended", "terminated"].map((s) => ({ value: s, label: t(s[0].toUpperCase() + s.slice(1)) }));

  return (
    <ActionForm action={saveLease} className="space-y-4">
      {v.id && <input type="hidden" name="id" value={v.id} />}

      <Card>
        <h3 className="mb-3 text-[14px] font-medium text-ink">{isEdit ? t("Lease") : t("Vehicle")}</h3>
        {isEdit ? (
          <>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label={t("Status")}><Select name="status" defaultValue={v.status} options={statusOpts} /></Field>
            </div>
            <p className="mt-3 text-[12px] text-ink-4">{t("The car, drivers and insurance are managed on the lease page — add a substitute, change the driver, or update documents there.")}</p>
          </>
        ) : (
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label={t("Make")}><Input name="make" defaultValue={v.make} placeholder="Toyota" /></Field>
            <Field label={t("Model")}><Input name="model" defaultValue={v.model} placeholder="Land Cruiser" /></Field>
            <Field label={t("Year")}><Input name="year" defaultValue={v.year} inputMode="numeric" dir="ltr" placeholder="2025" /></Field>
            <Field label={t("Number plate")}><Input name="plate" defaultValue={v.plate} dir="ltr" placeholder="ABC 1234" /></Field>
            <Field label={t("Istimara (reg) no.")}><Input name="istimara" defaultValue={v.istimara} dir="ltr" /></Field>
            <Field label={t("Istimara expiry")}><Input type="date" name="istimaraExpiry" defaultValue={v.istimaraExpiry} /></Field>
            <Field label={t("Colour")}><Input name="color" defaultValue={v.color} /></Field>
            <Field label={t("VIN")}><Input name="vin" defaultValue={v.vin} dir="ltr" /></Field>
            <Field label={t("Status")}><Select name="status" defaultValue={v.status} options={statusOpts} /></Field>
            <Field label={t("Insurance company")}><Input name="insuranceCompany" defaultValue={v.insuranceCompany} /></Field>
            <Field label={t("Insurance policy no.")}><Input name="insurancePolicyNo" defaultValue={v.insurancePolicyNo} dir="ltr" /></Field>
            <Field label={t("Insurance expiry")}><Input type="date" name="insuranceExpiry" defaultValue={v.insuranceExpiry} /></Field>
          </div>
        )}
      </Card>

      <Card>
        <h3 className="mb-3 text-[14px] font-medium text-ink">{t("Partner & client")}</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("Leased in from (partner)")}><Select name="supplierId" defaultValue={v.supplierId} options={supplierOpts} /></Field>
          <Field label={t("Assigned to client")}><Select name="clientId" defaultValue={v.clientId} options={clientOpts} /></Field>
        </div>
        {!isEdit && <>
          <h3 className="mb-3 mt-4 text-[14px] font-medium text-ink">{t("First driver")}</h3>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label={t("Driver name")}><Input name="driverName" defaultValue={v.driverName} /></Field>
            <Field label={t("Driver phone")}><Input name="driverPhone" defaultValue={v.driverPhone} dir="ltr" /></Field>
            <Field label={t("Driver ID / iqama")}><Input name="driverIdNo" defaultValue={v.driverIdNo} dir="ltr" /></Field>
          </div>
          <p className="mt-2 text-[12px] text-ink-4">{t("Add more drivers, licences and expiries on the lease page once it's created.")}</p>
        </>}
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <h3 className="mb-3 text-[14px] font-medium text-ink">{t("What we pay the partner")}</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t("Monthly cost (SAR)")}><Input name="supplierMonthly" defaultValue={v.supplierMonthly} inputMode="decimal" dir="ltr" placeholder="0.00" /></Field>
            <Field label={t("Term (months)")}><Input name="termMonths" defaultValue={v.termMonths} inputMode="numeric" dir="ltr" /></Field>
            <Field label={t("Start date")}><Input type="date" name="startDate" defaultValue={v.startDate} /></Field>
            <Field label={t("Payment day of month")}><Input name="supplierBillDay" defaultValue={v.supplierBillDay} inputMode="numeric" dir="ltr" placeholder="1" /></Field>
          </div>
        </Card>
        <Card>
          <h3 className="mb-3 text-[14px] font-medium text-ink">{t("What we charge the client")}</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t("Monthly price (SAR)")}><Input name="clientMonthly" defaultValue={v.clientMonthly} inputMode="decimal" dir="ltr" placeholder="0.00" /></Field>
            <Field label={t("Term (months)")}><Input name="clientTermMonths" defaultValue={v.clientTermMonths} inputMode="numeric" dir="ltr" /></Field>
            <Field label={t("Client pays within (days)")} hint={t("e.g. 30 = a month later")}><Input name="clientBillOffsetDays" defaultValue={v.clientBillOffsetDays} inputMode="numeric" dir="ltr" /></Field>
          </div>
          <label className="mt-3 flex items-start gap-2 text-[13px] text-ink-2">
            <input type="checkbox" name="autoBill" value="1" defaultChecked={v.autoBill} className="mt-0.5 size-4 accent-[var(--gold)]" />
            <span>{t("Bill the client automatically each month")}<span className="block text-[12px] text-ink-4">{t("The ops agent raises each month's invoice the day it falls due. Leave off to bill by hand.")}</span></span>
          </label>
        </Card>
      </div>

      <Card>
        <Field label={t("Notes")}><Input name="note" defaultValue={v.note} placeholder={t("Anything to remember about this lease")} /></Field>
        <div className="mt-3"><SubmitButton variant="primary">{v.id ? t("Save lease") : t("Create lease")}</SubmitButton></div>
      </Card>
    </ActionForm>
  );
}
