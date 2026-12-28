import { requirePerm } from "@/lib/auth";
import { getT } from "@/lib/i18n";
import { leasePickers } from "@/lib/leases";
import { PageHeader } from "@/components/ui";
import { LeaseForm } from "../lease-form";

export const metadata = { title: "New lease" };

export default async function NewLeasePage() {
  await requirePerm("leases.manage");
  const t = await getT();
  const { clients, suppliers } = await leasePickers();
  return (
    <>
      <PageHeader eyebrow={t("Vehicle leases")} title={t("New lease")} subtitle={t("Record a car you've leased in from a partner and assign it to a client.")} />
      <LeaseForm suppliers={suppliers} clients={clients} />
    </>
  );
}
