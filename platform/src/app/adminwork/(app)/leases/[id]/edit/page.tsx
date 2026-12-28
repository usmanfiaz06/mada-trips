import { notFound } from "next/navigation";
import { requirePerm } from "@/lib/auth";
import { getT } from "@/lib/i18n";
import { getLease, leasePickers } from "@/lib/leases";
import { amountInput } from "@/lib/money";
import { PageHeader } from "@/components/ui";
import { LeaseForm, type LeaseFormValues } from "../../lease-form";

export const metadata = { title: "Edit lease" };

export default async function EditLeasePage({ params }: { params: Promise<{ id: string }> }) {
  await requirePerm("leases.manage");
  const t = await getT();
  const { id } = await params;
  const [l, { clients, suppliers }] = await Promise.all([getLease(id), leasePickers()]);
  if (!l) notFound();
  const v: Partial<LeaseFormValues> = {
    id: l.id, status: l.status, supplierId: l.supplierId ?? "", clientId: l.clientId ?? "",
    make: l.make ?? "", model: l.model ?? "", year: l.year ? String(l.year) : "", color: l.color ?? "",
    plate: l.plate ?? "", istimara: l.istimara ?? "", istimaraExpiry: l.istimaraExpiry ?? "", vin: l.vin ?? "",
    driverName: l.driverName ?? "", driverPhone: l.driverPhone ?? "", driverIdNo: l.driverIdNo ?? "",
    supplierMonthly: amountInput(l.supplierMonthly), termMonths: String(l.termMonths), startDate: l.startDate ?? "", supplierBillDay: String(l.supplierBillDay),
    clientMonthly: amountInput(l.clientMonthly), clientTermMonths: String(l.clientTermMonths), clientBillOffsetDays: String(l.clientBillOffsetDays),
    autoBill: l.autoBill, note: l.note ?? "",
  };
  return (
    <>
      <PageHeader eyebrow={t("Vehicle lease")} title={t("Edit lease")} subtitle={l.ref} />
      <LeaseForm suppliers={suppliers} clients={clients} value={v} mode="edit" />
    </>
  );
}
