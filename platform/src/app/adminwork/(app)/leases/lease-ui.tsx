"use client";
import { useState } from "react";
import { Plus, Upload, X } from "lucide-react";
import { useT } from "@/lib/i18n/client";
import { ActionForm, SubmitButton } from "@/components/client";
import { Field, Input, Select, cx } from "@/components/ui";
import { uploadAttachment } from "../record-actions";
import { paySupplierAction, billClientAction, addEventAction, addLeasePartner, addDriverAction, endDriverAction, setPrimaryDriverAction, changeVehicleAction, refundAction, endLeaseAction } from "./actions";

type Acct = { value: string; label: string };

const toH = (s: string) => { const n = Number(String(s).replace(/,/g, "")); return Number.isFinite(n) ? Math.round(n * 100) : 0; };

const PAY_KINDS = [["rent", "Rent"], ["deposit", "Security deposit"], ["penalty", "Penalty / fine"], ["other", "Other"]] as const;

export function PaySupplierForm({ leaseId, accounts, staff, today, suggestMonths }: { leaseId: string; accounts: Acct[]; staff: Acct[]; today: string; suggestMonths: number }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState("rent");
  const [sources, setSources] = useState<{ account: string; amount: string }[]>([{ account: accounts[0]?.value ?? "", amount: "" }]);
  const sourcesJson = JSON.stringify(sources.filter((s) => toH(s.amount) > 0).map((s) => ({ account: s.account, amount: s.amount })));
  const total = sources.reduce((a, s) => a + toH(s.amount), 0);
  if (!open) return <button onClick={() => setOpen(true)} className="inline-flex h-9 items-center gap-1.5 rounded-full bg-ink px-4 text-[13px] text-bg hover:opacity-90"><Plus className="size-3.5" />{t("Record payment")}</button>;
  return (
    <ActionForm action={paySupplierAction} resetOnOk className="mt-2 rounded-2xl bg-surface-2 p-3.5">
      <input type="hidden" name="leaseId" value={leaseId} />
      <input type="hidden" name="sources" value={sourcesJson} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t("Payment type")}><Select name="kind" value={kind} onChange={(e) => setKind(e.target.value)} options={PAY_KINDS.map(([v, l]) => ({ value: v, label: t(l) }))} /></Field>
        {kind === "rent"
          ? <Field label={t("Months paid")} hint={t("more than 1 = advance")}><Input name="months" defaultValue={String(Math.max(1, suggestMonths))} inputMode="numeric" dir="ltr" /></Field>
          : <div className="flex items-end pb-2.5 text-[12px] text-ink-4">{t("Doesn't count against the lease term.")}</div>}
        <Field label={t("Who paid?")}><Select name="paidBy" options={[{ value: "", label: t("— who made the payment —") }, ...staff]} /></Field>
      </div>
      <p className="mt-3 mb-1 text-[12px] text-ink-3">{t("Paid from")}</p>
      {sources.map((s, i) => {
        const set = (patch: Partial<typeof s>) => setSources((arr) => arr.map((x, j) => (j === i ? { ...x, ...patch } : x)));
        return (
          <div key={i} className="mb-2 flex items-end gap-2">
            <label className="min-w-[120px] flex-1"><span className="mb-1 block text-[11.5px] text-ink-3">{t("Amount (SAR)")}</span>
              <Input value={s.amount} onChange={(e) => set({ amount: e.target.value })} inputMode="decimal" dir="ltr" placeholder="0.00" /></label>
            <label className="min-w-[140px] flex-1"><span className="mb-1 block text-[11.5px] text-ink-3">{t("From bank")}</span>
              <Select value={s.account} onChange={(e) => set({ account: e.target.value })} options={accounts} /></label>
            {sources.length > 1 && <button type="button" onClick={() => setSources((arr) => arr.filter((_, j) => j !== i))} className="grid size-10 shrink-0 place-items-center rounded-full text-ink-3 hover:text-bad" aria-label={t("Remove")}><X className="size-4" /></button>}
          </div>
        );
      })}
      <button type="button" onClick={() => setSources((arr) => [...arr, { account: accounts[0]?.value ?? "", amount: "" }])} className="text-[12.5px] text-ink-3 hover:text-ink">+ {t("Add another account")}</button>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <Field label={t("Date")}><Input type="date" name="date" defaultValue={today} max={today} /></Field>
        <Field label={t("Reference")}><Input name="reference" dir="ltr" placeholder={t("transfer ref (optional)")} /></Field>
      </div>
      {total > 0 && <p className="mt-2 text-[12px] text-ink-3">{t("Total paid")}: <span className="num" dir="ltr">{(total / 100).toLocaleString(undefined, { minimumFractionDigits: 2 })}</span> SAR</p>}
      <div className="mt-2 flex items-center gap-2">
        <SubmitButton size="sm" variant="primary">{t("Record payment")}</SubmitButton>
        <button type="button" onClick={() => setOpen(false)} className="text-[13px] text-ink-3 hover:text-ink">{t("Cancel")}</button>
      </div>
    </ActionForm>
  );
}

export function BillClientButton({ leaseId, disabled, label }: { leaseId: string; disabled?: boolean; label: string }) {
  const t = useT();
  if (disabled) return <span className="text-[12.5px] text-ink-3">{label}</span>;
  return (
    <ActionForm action={billClientAction} className="inline">
      <input type="hidden" name="leaseId" value={leaseId} />
      <SubmitButton size="sm" variant="outline">{t("Bill this month")}</SubmitButton>
    </ActionForm>
  );
}

const EVENT_TYPES = [
  ["traffic_ticket", "Traffic ticket"], ["fine", "Fine"], ["repair", "Repair"], ["maintenance", "Maintenance"],
  ["accident", "Accident"], ["toll", "Toll / Salik"], ["other", "Other"],
] as const;

export function AddEventForm({ leaseId, accounts, today, hasClient, drivers, vehicles }: { leaseId: string; accounts: Acct[]; today: string; hasClient: boolean; drivers: Acct[]; vehicles: Acct[] }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [paid, setPaid] = useState(false);
  const [included, setIncluded] = useState(false);
  if (!open) return <button onClick={() => setOpen(true)} className="inline-flex h-9 items-center gap-1.5 rounded-full bg-ink px-4 text-[13px] text-bg hover:opacity-90"><Plus className="size-3.5" />{t("Add incident")}</button>;
  return (
    <ActionForm action={addEventAction} resetOnOk className="mt-2 rounded-2xl bg-surface-2 p-3.5">
      <input type="hidden" name="leaseId" value={leaseId} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t("Type")}><Select name="type" options={EVENT_TYPES.map(([v, l]) => ({ value: v, label: t(l) }))} /></Field>
        <Field label={t("Date")}><Input type="date" name="eventDate" defaultValue={today} max={today} /></Field>
        <Field label={t("What happened")} className="sm:col-span-2"><Input name="description" placeholder={t("e.g. speeding fine on Northern Ring Rd")} /></Field>
        <Field label={t("Ticket / ref no.")}><Input name="ticketNo" dir="ltr" /></Field>
        {vehicles.length > 0 && <Field label={t("Which car?")}><Select name="leaseVehicleId" options={[{ value: "", label: t("— current car —") }, ...vehicles]} /></Field>}
        {drivers.length > 0 && <Field label={t("Driver involved")} className="sm:col-span-2"><Select name="leaseDriverId" options={[{ value: "", label: t("— not recorded —") }, ...drivers]} /></Field>}
        <label className="flex items-end gap-2 pb-2.5 text-[13px] text-ink-2">
          <input type="checkbox" name="included" className="size-4 accent-[var(--gold)]" checked={included} onChange={(e) => setIncluded(e.target.checked)} />
          {t("Included in the lease (no cost to us)")}
        </label>
      </div>
      {!included && (
        <div className="mt-2 grid gap-3 rounded-xl bg-sunken p-3 sm:grid-cols-2">
          <label className="flex items-center gap-2 text-[13px] text-ink-2 sm:col-span-2">
            <input type="checkbox" name="supplierPaid" className="size-4 accent-[var(--gold)]" checked={paid} onChange={(e) => setPaid(e.target.checked)} />
            {t("We paid a vendor / supplier for this")}
          </label>
          {paid && <>
            <Field label={t("Cost we paid (SAR)")}><Input name="supplierCost" inputMode="decimal" dir="ltr" placeholder="0.00" /></Field>
            <Field label={t("From which bank?")}><Select name="supplierAccount" options={accounts} /></Field>
          </>}
          <Field label={t("Charge the client (SAR)")} hint={hasClient ? t("0 = don't charge") : t("assign a client to charge")} className="sm:col-span-2">
            <Input name="clientCharge" inputMode="decimal" dir="ltr" placeholder="0.00" disabled={!hasClient} />
          </Field>
        </div>
      )}
      <div className="mt-2 flex items-center gap-2">
        <SubmitButton size="sm" variant="primary">{t("Record incident")}</SubmitButton>
        <button type="button" onClick={() => setOpen(false)} className="text-[13px] text-ink-3 hover:text-ink">{t("Cancel")}</button>
      </div>
    </ActionForm>
  );
}

export function LeaseUploader({ leaseId }: { leaseId: string }) {
  const t = useT();
  return (
    <ActionForm action={uploadAttachment} resetOnOk className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="entityType" value="lease" />
      <input type="hidden" name="entityId" value={leaseId} />
      <input type="file" name="file" accept="application/pdf,image/*" className="text-[12.5px] text-ink-2 file:me-2 file:rounded-full file:border-0 file:bg-sunken file:px-3 file:py-1.5 file:text-[12.5px] file:text-ink-2" />
      <SubmitButton size="sm" variant="outline"><span className="inline-flex items-center gap-1.5"><Upload className="size-3.5" />{t("Upload")}</span></SubmitButton>
    </ActionForm>
  );
}

/* ───────────── Fleet register ───────────── */

export function AddDriverForm({ leaseId, today }: { leaseId: string; today: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  if (!open) return <button onClick={() => setOpen(true)} className="inline-flex items-center gap-1 text-[12.5px] text-ink-3 hover:text-ink"><Plus className="size-3.5" />{t("Add driver")}</button>;
  return (
    <ActionForm action={addDriverAction} resetOnOk className="mt-2 rounded-2xl bg-surface-2 p-3.5">
      <input type="hidden" name="leaseId" value={leaseId} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t("Driver name")}><Input name="name" placeholder={t("Full name")} /></Field>
        <Field label={t("Phone")}><Input name="phone" dir="ltr" /></Field>
        <Field label={t("ID / iqama no.")}><Input name="idNo" dir="ltr" /></Field>
        <Field label={t("Iqama expiry")}><Input type="date" name="idExpiry" /></Field>
        <Field label={t("Licence no.")}><Input name="licenseNo" dir="ltr" /></Field>
        <Field label={t("Licence expiry")}><Input type="date" name="licenseExpiry" /></Field>
        <Field label={t("Assigned from")}><Input type="date" name="assignedFrom" defaultValue={today} /></Field>
      </div>
      <label className="mt-2 flex items-center gap-2 text-[13px] text-ink-2">
        <input type="checkbox" name="isPrimary" value="1" className="size-4 accent-[var(--gold)]" />{t("Primary driver")}
      </label>
      <div className="mt-2 flex items-center gap-2">
        <SubmitButton size="sm" variant="primary">{t("Add driver")}</SubmitButton>
        <button type="button" onClick={() => setOpen(false)} className="text-[13px] text-ink-3 hover:text-ink">{t("Cancel")}</button>
      </div>
    </ActionForm>
  );
}

export function DriverRowActions({ leaseId, driverId, isPrimary, ended }: { leaseId: string; driverId: string; isPrimary: boolean; ended: boolean }) {
  const t = useT();
  if (ended) return null;
  return (
    <span className="flex items-center gap-1.5">
      {!isPrimary && (
        <ActionForm action={setPrimaryDriverAction} className="inline">
          <input type="hidden" name="leaseId" value={leaseId} /><input type="hidden" name="driverId" value={driverId} />
          <SubmitButton size="sm" variant="ghost">{t("Make primary")}</SubmitButton>
        </ActionForm>
      )}
      <ActionForm action={endDriverAction} className="inline">
        <input type="hidden" name="leaseId" value={leaseId} /><input type="hidden" name="driverId" value={driverId} />
        <SubmitButton size="sm" variant="ghost">{t("End")}</SubmitButton>
      </ActionForm>
    </span>
  );
}

const VEHICLE_ROLES = [["substitute", "Substitute (temporary)"], ["replacement", "Replacement (permanent)"], ["primary", "Primary"]] as const;
type PastVehicle = { id: string; label: string; make: string; model: string; year: string; color: string; plate: string; istimara: string; istimaraExpiry: string; vin: string; insuranceCompany: string; insurancePolicyNo: string; insuranceExpiry: string };

export function ChangeVehicleForm({ leaseId, today, past }: { leaseId: string; today: string; past: PastVehicle[] }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const blank = { make: "", model: "", year: "", color: "", plate: "", istimara: "", istimaraExpiry: "", vin: "", insuranceCompany: "", insurancePolicyNo: "", insuranceExpiry: "" };
  const [f, setF] = useState(blank);
  const set = (patch: Partial<typeof f>) => setF((x) => ({ ...x, ...patch }));
  if (!open) return <button onClick={() => setOpen(true)} className="inline-flex items-center gap-1 text-[12.5px] text-ink-3 hover:text-ink"><Plus className="size-3.5" />{t("Substitute / change car")}</button>;
  const copyFrom = (id: string) => { const p = past.find((x) => x.id === id); if (p) setF({ make: p.make, model: p.model, year: p.year, color: p.color, plate: p.plate, istimara: p.istimara, istimaraExpiry: p.istimaraExpiry, vin: p.vin, insuranceCompany: p.insuranceCompany, insurancePolicyNo: p.insurancePolicyNo, insuranceExpiry: p.insuranceExpiry }); };
  return (
    <ActionForm action={changeVehicleAction} resetOnOk className="mt-2 rounded-2xl bg-surface-2 p-3.5">
      <input type="hidden" name="leaseId" value={leaseId} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t("Change type")}><Select name="role" options={VEHICLE_ROLES.map(([v, l]) => ({ value: v, label: t(l) }))} /></Field>
        {past.length > 0 && <label><span className="mb-1 block text-[11.5px] text-ink-3">{t("Copy details from")}</span>
          <Select value="" onChange={(e) => copyFrom(e.target.value)} options={[{ value: "", label: t("— blank —") }, ...past.map((p) => ({ value: p.id, label: p.label }))]} /></label>}
        <Field label={t("Make")}><Input value={f.make} onChange={(e) => set({ make: e.target.value })} placeholder="Toyota" /></Field>
        <Field label={t("Model")}><Input value={f.model} onChange={(e) => set({ model: e.target.value })} /></Field>
        <Field label={t("Year")}><Input value={f.year} onChange={(e) => set({ year: e.target.value })} inputMode="numeric" dir="ltr" /></Field>
        <Field label={t("Number plate")}><Input value={f.plate} onChange={(e) => set({ plate: e.target.value })} dir="ltr" /></Field>
        <Field label={t("Istimara (reg) no.")}><Input value={f.istimara} onChange={(e) => set({ istimara: e.target.value })} dir="ltr" /></Field>
        <Field label={t("Istimara expiry")}><Input type="date" value={f.istimaraExpiry} onChange={(e) => set({ istimaraExpiry: e.target.value })} /></Field>
        <Field label={t("Colour")}><Input value={f.color} onChange={(e) => set({ color: e.target.value })} /></Field>
        <Field label={t("VIN")}><Input value={f.vin} onChange={(e) => set({ vin: e.target.value })} dir="ltr" /></Field>
        <Field label={t("Insurance company")}><Input value={f.insuranceCompany} onChange={(e) => set({ insuranceCompany: e.target.value })} /></Field>
        <Field label={t("Insurance policy no.")}><Input value={f.insurancePolicyNo} onChange={(e) => set({ insurancePolicyNo: e.target.value })} dir="ltr" /></Field>
        <Field label={t("Insurance expiry")}><Input type="date" value={f.insuranceExpiry} onChange={(e) => set({ insuranceExpiry: e.target.value })} /></Field>
        <Field label={t("Effective from")}><Input type="date" name="assignedFrom" defaultValue={today} /></Field>
        <Field label={t("Reason")} className="sm:col-span-2"><Input name="reason" placeholder={t("e.g. accident — original in repair")} /></Field>
      </div>
      {/* hidden mirrors so the controlled values submit */}
      <input type="hidden" name="make" value={f.make} /><input type="hidden" name="model" value={f.model} /><input type="hidden" name="year" value={f.year} />
      <input type="hidden" name="color" value={f.color} /><input type="hidden" name="plate" value={f.plate} /><input type="hidden" name="istimara" value={f.istimara} />
      <input type="hidden" name="istimaraExpiry" value={f.istimaraExpiry} /><input type="hidden" name="vin" value={f.vin} />
      <input type="hidden" name="insuranceCompany" value={f.insuranceCompany} /><input type="hidden" name="insurancePolicyNo" value={f.insurancePolicyNo} /><input type="hidden" name="insuranceExpiry" value={f.insuranceExpiry} />
      <div className="mt-2 flex items-center gap-2">
        <SubmitButton size="sm" variant="primary">{t("Save car")}</SubmitButton>
        <button type="button" onClick={() => setOpen(false)} className="text-[13px] text-ink-3 hover:text-ink">{t("Cancel")}</button>
      </div>
    </ActionForm>
  );
}

export function RefundForm({ leaseId, accounts, today, depositHeld }: { leaseId: string; accounts: Acct[]; today: string; depositHeld: number }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  if (!open) return <button onClick={() => setOpen(true)} className="inline-flex items-center gap-1 text-[12.5px] text-ink-3 hover:text-ink"><Plus className="size-3.5" />{t("Record refund")}</button>;
  return (
    <ActionForm action={refundAction} resetOnOk className="mt-2 rounded-2xl bg-surface-2 p-3.5">
      <input type="hidden" name="leaseId" value={leaseId} />
      {depositHeld > 0 && <p className="mb-2 text-[12px] text-ink-3">{t("Deposit held")}: <span className="num" dir="ltr">{(depositHeld / 100).toLocaleString(undefined, { minimumFractionDigits: 2 })}</span> SAR</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t("Amount back (SAR)")}><Input name="amount" inputMode="decimal" dir="ltr" placeholder="0.00" /></Field>
        <Field label={t("Into which bank?")}><Select name="account" options={accounts} /></Field>
        <Field label={t("Date")}><Input type="date" name="date" defaultValue={today} max={today} /></Field>
        <Field label={t("Reference")}><Input name="reference" dir="ltr" placeholder={t("optional")} /></Field>
      </div>
      <div className="mt-2 flex items-center gap-2">
        <SubmitButton size="sm" variant="primary">{t("Record refund")}</SubmitButton>
        <button type="button" onClick={() => setOpen(false)} className="text-[13px] text-ink-3 hover:text-ink">{t("Cancel")}</button>
      </div>
    </ActionForm>
  );
}

export function EndLeaseForm({ leaseId, accounts, today, depositHeld }: { leaseId: string; accounts: Acct[]; today: string; depositHeld: number }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [refund, setRefund] = useState(depositHeld > 0);
  if (!open) return <button onClick={() => setOpen(true)} className="text-[12.5px] text-ink-3 hover:text-bad">{t("End / return lease")}</button>;
  return (
    <ActionForm action={endLeaseAction} resetOnOk className="mt-2 rounded-2xl bg-surface-2 p-3.5">
      <input type="hidden" name="leaseId" value={leaseId} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t("Outcome")}><Select name="status" options={[{ value: "ended", label: t("Ended (term finished)") }, { value: "terminated", label: t("Terminated (early)") }]} /></Field>
        <Field label={t("Return date")}><Input type="date" name="returnDate" defaultValue={today} /></Field>
      </div>
      {depositHeld > 0 && (
        <div className="mt-2 rounded-xl bg-sunken p-3">
          <label className="flex items-center gap-2 text-[13px] text-ink-2">
            <input type="checkbox" name="refundDeposit" checked={refund} onChange={(e) => setRefund(e.target.checked)} className="size-4 accent-[var(--gold)]" />
            {t("Refund the deposit held")} (<span className="num" dir="ltr">{(depositHeld / 100).toLocaleString(undefined, { minimumFractionDigits: 2 })}</span> SAR)
          </label>
          {refund && <div className="mt-2 grid gap-3 sm:grid-cols-2">
            <Field label={t("Into which bank?")}><Select name="refundAccount" options={accounts} /></Field>
            <Field label={t("Amount (blank = all)")}><Input name="refundAmount" inputMode="decimal" dir="ltr" placeholder={(depositHeld / 100).toFixed(2)} /></Field>
          </div>}
        </div>
      )}
      <Field label={t("Note")} className="mt-2"><Input name="note" placeholder={t("e.g. returned with full tank, no damage")} /></Field>
      <p className="mt-2 text-[12px] text-ink-4">{t("Stops auto-billing and closes the current car and drivers. Already-billed months stay on record.")}</p>
      <div className="mt-2 flex items-center gap-2">
        <SubmitButton size="sm" variant="danger" confirm={t("End this lease?")}>{t("End lease")}</SubmitButton>
        <button type="button" onClick={() => setOpen(false)} className="text-[13px] text-ink-3 hover:text-ink">{t("Cancel")}</button>
      </div>
    </ActionForm>
  );
}

export function AddPartnerForm() {
  const t = useT();
  const [open, setOpen] = useState(false);
  if (!open) return <button onClick={() => setOpen(true)} className="text-[13px] text-ink-3 hover:text-ink">+ {t("Add a lease partner")}</button>;
  return (
    <ActionForm action={addLeasePartner} resetOnOk className={cx("mt-2 flex flex-wrap items-end gap-2 rounded-2xl bg-surface-2 p-3")}>
      <Field label={t("Partner name")}><Input name="name" placeholder={t("e.g. Al Jazira Rent-a-Car")} /></Field>
      <Field label={t("Contact")}><Input name="contact" /></Field>
      <Field label={t("Phone")}><Input name="phone" dir="ltr" /></Field>
      <SubmitButton size="sm" variant="primary">{t("Add")}</SubmitButton>
      <button type="button" onClick={() => setOpen(false)} className="text-[13px] text-ink-3 hover:text-ink">{t("Cancel")}</button>
    </ActionForm>
  );
}
