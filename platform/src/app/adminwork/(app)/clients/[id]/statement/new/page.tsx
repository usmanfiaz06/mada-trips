import Link from "next/link";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { ArrowLeft } from "lucide-react";
import { db, schema } from "@/db";
import { requirePerm, can } from "@/lib/auth";
import { getT } from "@/lib/i18n";
import { billableBookings } from "@/lib/statements";
import { riyadhDate } from "@/lib/dates";
import { PageHeader } from "@/components/ui";
import { StatementBuilder } from "../statement-builder";

export const metadata = { title: "New statement" };

export default async function NewStatement({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const u = await requirePerm("sales.create");
  const t = await getT();
  const [c] = await db.select().from(schema.clients).where(eq(schema.clients.id, id));
  if (!c) notFound();
  const lines = await billableBookings(db, id);

  return (
    <>
      <Link href={`/adminwork/clients/${id}`} className="mb-4 inline-flex items-center gap-1.5 text-[13px] text-ink-3 hover:text-ink"><ArrowLeft className="size-4 rtl:rotate-180" />{c.name}</Link>
      <PageHeader eyebrow={t("Statement of account")} title={t("Bill {name}", { name: c.name })} subtitle={t("Pick the tickets issued to this client, choose a period, and save a branded statement to print or send.")} />
      {lines.length === 0 ? (
        <div className="rounded-card bg-surface p-8 text-center text-[14px] text-ink-3 shadow-card">{t("There are no issued tickets waiting to be billed for this client. New sales appear here once they're issued.")}</div>
      ) : (
        <StatementBuilder clientId={id} clientName={c.name} clientContact={[c.contactPerson, c.phone, c.email].filter(Boolean).join(" · ") || null} lines={lines} canSeeCost={can(u, "finance.view")} today={riyadhDate()} />
      )}
    </>
  );
}
