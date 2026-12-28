"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requirePerm } from "@/lib/auth";
import { str, optStr, toState, type ActionState } from "@/lib/actions";
import { toHalalas } from "@/lib/money";
import { riyadhDate } from "@/lib/dates";
import { isIsoDate } from "@/lib/security";
import {
  createLease, updateLease, createLeaseSupplier, updateLeaseSupplier, paySupplier, billClientMonth, recordEvent, type LeaseInput, type EventInput,
} from "@/lib/leases";

const amt = (fd: FormData, k: string) => { const v = optStr(fd, k); return v ? Math.max(0, toHalalas(v)) : 0; };
const intOf = (fd: FormData, k: string, d = 0) => { const v = optStr(fd, k); const n = v ? parseInt(v, 10) : d; return Number.isFinite(n) ? n : d; };
const dateOf = (fd: FormData, k: string) => { const v = optStr(fd, k); return v && isIsoDate(v) ? v : null; };

function readLease(fd: FormData): LeaseInput {
  return {
    supplierId: optStr(fd, "supplierId") ?? null, clientId: optStr(fd, "clientId") ?? null,
    vehicleId: optStr(fd, "vehicleId") ?? null, portalRequestId: optStr(fd, "portalRequestId") ?? null,
    make: optStr(fd, "make") ?? null, model: optStr(fd, "model") ?? null, year: intOf(fd, "year", 0) || null, color: optStr(fd, "color") ?? null,
    plate: optStr(fd, "plate") ?? null, istimara: optStr(fd, "istimara") ?? null, istimaraExpiry: dateOf(fd, "istimaraExpiry"), vin: optStr(fd, "vin") ?? null,
    driverName: optStr(fd, "driverName") ?? null, driverPhone: optStr(fd, "driverPhone") ?? null, driverIdNo: optStr(fd, "driverIdNo") ?? null,
    supplierMonthly: amt(fd, "supplierMonthly"), termMonths: intOf(fd, "termMonths", 12), startDate: dateOf(fd, "startDate"), endDate: dateOf(fd, "endDate"),
    supplierBillDay: intOf(fd, "supplierBillDay", 1),
    clientMonthly: amt(fd, "clientMonthly"), clientTermMonths: intOf(fd, "clientTermMonths", 12), clientBillOffsetDays: intOf(fd, "clientBillOffsetDays", 30),
    autoBill: optStr(fd, "autoBill") === "1",
    status: str(fd, "status") || "active", note: optStr(fd, "note") ?? null,
  };
}

export async function saveLease(_: ActionState, fd: FormData): Promise<ActionState> {
  const u = await requirePerm("leases.manage");
  const id = optStr(fd, "id");
  let newId = "";
  try {
    if (id) await updateLease(id, readLease(fd), u.id);
    else newId = await createLease(readLease(fd), u.id);
  } catch (e) { return toState(e); }
  revalidatePath("/adminwork/leases");
  if (id) { revalidatePath(`/adminwork/leases/${id}`); return { ok: "Saved" }; }
  redirect(`/adminwork/leases/${newId}`);
}

export async function addLeasePartner(_: ActionState, fd: FormData): Promise<ActionState> {
  const u = await requirePerm("leases.manage");
  try { await createLeaseSupplier({ name: str(fd, "name"), contact: optStr(fd, "contact"), phone: optStr(fd, "phone"), notes: optStr(fd, "notes") }, u.id); }
  catch (e) { return toState(e); }
  revalidatePath("/adminwork/leases"); return { ok: "Partner added" };
}

export async function editLeasePartner(_: ActionState, fd: FormData): Promise<ActionState> {
  const u = await requirePerm("leases.manage");
  try { await updateLeaseSupplier(str(fd, "id"), { name: optStr(fd, "name") ?? undefined, contact: optStr(fd, "contact"), phone: optStr(fd, "phone"), active: str(fd, "active") === "on" }, u.id); }
  catch (e) { return toState(e); }
  revalidatePath("/adminwork/leases"); return { ok: "Saved" };
}

export async function paySupplierAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const u = await requirePerm("leases.manage");
  const leaseId = str(fd, "leaseId");
  // One or more sources: a JSON array [{account, amount}], else the single account/amount fields.
  let sources: { account: string; amount: number }[] = [];
  const raw = optStr(fd, "sources");
  if (raw) {
    try {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) sources = arr.map((s: { account?: unknown; amount?: unknown }) => ({ account: String(s.account ?? ""), amount: s.amount ? Math.max(0, toHalalas(String(s.amount))) : 0 })).filter((s) => s.amount > 0);
    } catch { return { error: "Something went wrong with the payment split. Reload and try again" }; }
  } else {
    const a = amt(fd, "amount"); if (a > 0) sources = [{ account: str(fd, "account"), amount: a }];
  }
  try {
    await paySupplier(leaseId, { months: intOf(fd, "months", 1), sources, paidBy: optStr(fd, "paidBy") ?? null, date: optStr(fd, "date") || riyadhDate(), reference: optStr(fd, "reference"), note: optStr(fd, "note") }, u.id);
  } catch (e) { return toState(e); }
  revalidatePath(`/adminwork/leases/${leaseId}`); revalidatePath("/adminwork", "layout");
  return { ok: "Payment recorded" };
}

export async function billClientAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const u = await requirePerm("leases.manage");
  const leaseId = str(fd, "leaseId");
  try {
    const r = await billClientMonth(leaseId, u.id);
    revalidatePath(`/adminwork/leases/${leaseId}`); revalidatePath("/adminwork", "layout");
    return { ok: r.approvalRef ? `Billed as ${r.ref}; credit sent to directors (${r.approvalRef})` : `Billed as ${r.ref}` };
  } catch (e) { return toState(e); }
}

export async function addEventAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const u = await requirePerm("leases.manage");
  const leaseId = str(fd, "leaseId");
  const input: EventInput = {
    type: str(fd, "type"), eventDate: optStr(fd, "eventDate") || riyadhDate(), description: str(fd, "description"),
    ticketNo: optStr(fd, "ticketNo") ?? null, included: str(fd, "included") === "on",
    supplierCost: amt(fd, "supplierCost"), supplierPaid: str(fd, "supplierPaid") === "on", supplierAccount: optStr(fd, "supplierAccount") ?? null,
    clientCharge: amt(fd, "clientCharge"), note: optStr(fd, "note") ?? null,
  };
  try { await recordEvent(leaseId, input, u.id); } catch (e) { return toState(e); }
  revalidatePath(`/adminwork/leases/${leaseId}`); revalidatePath("/adminwork", "layout");
  return { ok: "Incident recorded" };
}
