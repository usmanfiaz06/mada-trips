"use client";
import { useState } from "react";
import { useT } from "@/lib/i18n/client";
import { ActionForm, SubmitButton } from "@/components/client";
import { ApprovalToggle } from "@/components/approval-toggle";
import { cx } from "@/components/ui";
import { requestRefund } from "../actions";

const show = (h: number) => (h / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const toH = (v: string) => { const n = Number(String(v).replace(/,/g, "")); return Number.isFinite(n) ? Math.round(n * 100) : 0; };

type Opt = { value: string; label: string };

export function RefundForm({ bookingId, accounts, defaultAccount, clearedReceived, supplierPaid, defaultSupplierMethod, defaultPortalId, portals, staff, myUserId, isDirector, today, dueDefault }: {
  bookingId: string; accounts: Opt[]; defaultAccount: string; clearedReceived: number; supplierPaid: number;
  defaultSupplierMethod: "bank" | "credit"; defaultPortalId: string | null; portals: { id: string; name: string }[];
  staff: { id: string; name: string }[]; myUserId: string; isDirector: boolean; today: string; dueDefault: string;
}) {
  const t = useT();
  const [custMethod, setCustMethod] = useState<"transfer" | "cash" | "card" | "credit_note">("transfer");
  const [clientFee, setClientFee] = useState("");
  const [supStatus, setSupStatus] = useState<"received" | "due" | "waived">(supplierPaid > 0 ? "due" : "waived");
  const [supMethod, setSupMethod] = useState<"bank" | "credit">(defaultSupplierMethod);
  const [supplierFee, setSupplierFee] = useState("");

  const refundToClient = Math.max(0, clearedReceived - toH(clientFee));
  const expectBack = supStatus === "waived" ? 0 : Math.max(0, supplierPaid - toH(supplierFee));

  const Pill = ({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) => (
    <button type="button" onClick={onClick} className={cx("h-9 rounded-full px-3.5 text-[13px] transition", on ? "bg-ink text-bg" : "bg-surface text-ink-2 ring-1 ring-line hover:ring-line-strong")}>{children}</button>
  );

  return (
    <ActionForm action={requestRefund} className="mt-3 space-y-5">
      <input type="hidden" name="id" value={bookingId} />
      <textarea name="reason" rows={2} className="field" placeholder={t("Why is this being refunded?")} required />

      {/* Customer leg */}
      <div className="rounded-2xl bg-surface-2 p-4 ring-1 ring-line">
        <div className="mb-2 text-[12.5px] font-medium">{t("Money back to the customer — now")}</div>
        <input type="hidden" name="custMethod" value={custMethod} />
        <div className="flex flex-wrap gap-1.5">
          <Pill on={custMethod === "transfer"} onClick={() => setCustMethod("transfer")}>{t("Bank transfer")}</Pill>
          <Pill on={custMethod === "card"} onClick={() => setCustMethod("card")}>{t("Card reversal")}</Pill>
          <Pill on={custMethod === "cash"} onClick={() => setCustMethod("cash")}>{t("Cash")}</Pill>
          <Pill on={custMethod === "credit_note"} onClick={() => setCustMethod("credit_note")}>{t("Credit note")}</Pill>
        </div>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {(custMethod === "transfer" || custMethod === "card") && (
            <label className="block"><span className="mb-1 block text-[12px] text-ink-3">{t("From which bank?")}</span>
              <select name="custAccount" defaultValue={defaultAccount} className="field h-10">{accounts.map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}</select></label>
          )}
          {custMethod === "cash" && (
            <label className="block"><span className="mb-1 block text-[12px] text-ink-3">{t("Paid out by")}</span>
              <select name="custHolder" defaultValue={myUserId} className="field h-10">{staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
          )}
          <label className="block"><span className="mb-1 block text-[12px] text-ink-3">{t("Refund date")}</span>
            <input type="date" name="custDate" defaultValue={today} max={today} className="field h-10" dir="ltr" /></label>
          <label className="block"><span className="mb-1 block text-[12px] text-ink-3">{t("Fee you keep")} <span className="text-ink-4">· {t("of {v}", { v: show(clearedReceived) })}</span></span>
            <input name="clientFee" value={clientFee} onChange={(e) => setClientFee(e.target.value)} inputMode="decimal" placeholder="0.00" className="field h-10" dir="ltr" /></label>
        </div>
        <p className="mt-2 text-[12.5px] text-ink-2">{custMethod === "credit_note" ? t("A credit note for {v} — no cash moves now.", { v: show(refundToClient) }) : t("Refunded to customer: {v}", { v: show(refundToClient) })}</p>
      </div>

      {/* Supplier leg */}
      <div className="rounded-2xl bg-surface-2 p-4 ring-1 ring-line">
        <div className="mb-2 text-[12.5px] font-medium">{t("Refund from the supplier")}</div>
        <input type="hidden" name="supStatus" value={supStatus} />
        <div className="flex flex-wrap gap-1.5">
          <Pill on={supStatus === "received"} onClick={() => setSupStatus("received")}>{t("Already received")}</Pill>
          <Pill on={supStatus === "due"} onClick={() => setSupStatus("due")}>{t("Pending (due)")}</Pill>
          <Pill on={supStatus === "waived"} onClick={() => setSupStatus("waived")}>{t("Supplier kept it")}</Pill>
        </div>
        {supStatus !== "waived" && (<>
          <div className="mt-3 flex flex-wrap gap-1.5">
            <input type="hidden" name="supMethod" value={supMethod} />
            <Pill on={supMethod === "bank"} onClick={() => setSupMethod("bank")}>{t("Back to a bank")}</Pill>
            <Pill on={supMethod === "credit"} onClick={() => setSupMethod("credit")}>{t("Credit-line reversal")}</Pill>
          </div>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {supMethod === "bank" && (
              <label className="block"><span className="mb-1 block text-[12px] text-ink-3">{t("To which bank?")}</span>
                <select name="supAccount" defaultValue={defaultAccount} className="field h-10">{accounts.map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}</select></label>
            )}
            {supMethod === "credit" && (
              <label className="block"><span className="mb-1 block text-[12px] text-ink-3">{t("Which credit line?")}</span>
                <select name="supPortal" defaultValue={defaultPortalId ?? portals[0]?.id ?? ""} className="field h-10">{portals.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
            )}
            <label className="block"><span className="mb-1 block text-[12px] text-ink-3">{t("Supplier's penalty")} <span className="text-ink-4">· {t("of {v}", { v: show(supplierPaid) })}</span></span>
              <input name="supplierFee" value={supplierFee} onChange={(e) => setSupplierFee(e.target.value)} inputMode="decimal" placeholder="0.00" className="field h-10" dir="ltr" /></label>
            {supStatus === "due" && (
              <label className="block"><span className="mb-1 block text-[12px] text-ink-3">{t("Expected back by")}</span>
                <input type="date" name="supDueDate" defaultValue={dueDefault} className="field h-10" dir="ltr" /></label>
            )}
            {supStatus === "received" && (
              <label className="block"><span className="mb-1 block text-[12px] text-ink-3">{t("Received on")}</span>
                <input type="date" name="supReceivedDate" defaultValue={today} max={today} className="field h-10" dir="ltr" /></label>
            )}
          </div>
          <p className="mt-2 text-[12.5px] text-ink-2">
            {supStatus === "due"
              ? t("Expecting {v} back {how} — we'll remind you to chase it.", { v: show(expectBack), how: supMethod === "credit" ? t("on the credit line") : t("to the bank") })
              : t("Supplier returned {v} {how}.", { v: show(expectBack), how: supMethod === "credit" ? t("to the credit line") : t("to the bank") })}
          </p>
        </>)}
        {supStatus === "waived" && <p className="mt-2 text-[12.5px] text-ink-3">{t("The supplier keeps the full {v} — we absorb it.", { v: show(supplierPaid) })}</p>}
      </div>

      {isDirector && <ApprovalToggle />}
      <SubmitButton variant="outline" size="sm">{isDirector ? t("Refund") : t("Send refund request")}</SubmitButton>
    </ActionForm>
  );
}
