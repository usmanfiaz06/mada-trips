import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { db } from "@/db";
import { requirePerm, can } from "@/lib/auth";
import { getT } from "@/lib/i18n";
import { statementData } from "@/lib/statements";
import { StatementSheet } from "@/components/statement-sheet";
import { ActionForm, SubmitButton } from "@/components/client";
import { PrintButton } from "../../../../documents/print-button";
import { cancelStatementAction } from "../actions";

export const metadata = { title: "Statement" };

export default async function StatementView({ params }: { params: Promise<{ id: string; sid: string }> }) {
  const { id, sid } = await params;
  if (!/^[0-9a-f-]{36}$/.test(sid)) notFound();
  const u = await requirePerm("sales.create");
  const t = await getT();
  const data = await statementData(db, sid);
  if (!data || !data.client || data.statement.clientId !== id) notFound();
  const { statement: st, client, lines } = data;
  // Cost is finance-only: never render it to someone who can't see finance, even if the statement was saved with it on.
  const showCost = st.showCost && can(u, "finance.view");

  return (
    <div className="mx-auto max-w-[260mm]">
      <div className="no-print mb-4 flex flex-wrap items-center justify-between gap-3">
        <Link href={`/adminwork/clients/${id}`} className="inline-flex items-center gap-1.5 text-[13px] text-ink-3 hover:text-ink"><ArrowLeft className="size-4 rtl:rotate-180" />{client.name}</Link>
        <div className="flex items-center gap-2">
          {st.status !== "cancelled" && (
            <ActionForm action={cancelStatementAction}>
              <input type="hidden" name="id" value={st.id} /><input type="hidden" name="clientId" value={id} />
              <SubmitButton variant="outline" size="sm" confirm={t("Cancel this statement? Its {n} tickets will be freed to bill again.", { n: st.ticketCount })}>{t("Cancel statement")}</SubmitButton>
            </ActionForm>
          )}
          <PrintButton />
        </div>
      </div>
      {st.status === "cancelled" && <p className="no-print mb-4 rounded-xl bg-bad-soft px-4 py-3 text-[13px] text-bad">{t("This statement is cancelled — its tickets have been freed to bill again.")}</p>}

      <div className="print-area">
        <StatementSheet
          statement={{ ref: st.ref, title: st.title, date: st.createdAt.toISOString().slice(0, 10), periodStart: st.periodStart, periodEnd: st.periodEnd, note: st.note, showCost, ticketCount: st.ticketCount, status: st.status }}
          clientName={client.name} clientContact={[client.contactPerson, client.phone, client.email].filter(Boolean).join(" · ") || null} lines={lines} locale={t.locale}
        />
      </div>

      <style>{`
        .sheet { width: 210mm; min-height: 297mm; }
        @media print {
          @page { size: A4; margin: 0; }
          body * { visibility: hidden !important; }
          .print-area, .print-area * { visibility: visible !important; }
          .print-area { position: absolute; inset: 0; overflow: visible !important; }
          .sheet { box-shadow: none !important; margin: 0 !important; min-height: auto !important; }
          .no-print { display: none !important; }
        }
      `}</style>
    </div>
  );
}
