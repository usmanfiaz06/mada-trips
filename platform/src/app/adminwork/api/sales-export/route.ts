import { getStaffUser } from "@/lib/auth";
import { querySalesRows, type SaleRow } from "@/lib/sales-query";
import { audit } from "@/lib/audit";
import { db } from "@/db";
import { csvCell as cell } from "@/lib/security";

const sar = (halalas: number) => (halalas / 100).toFixed(2);

function supplierState(r: SaleRow): string {
  if (r.status === "void" || r.status === "refunded" || r.net_cost <= 0) return "—";
  if (r.via_bsp) return "via_bsp";
  if (r.supplier_paid) return "paid";
  if (r.on_cycle) return "on_cycle";
  return "to_pay";
}
function payState(r: SaleRow): string {
  if (r.status === "void" || r.status === "refunded") return "—";
  if (r.paid >= r.sell_price) return "paid";
  if (r.paid > 0) return "part_paid";
  if (r.on_credit) return "on_credit";
  return "unpaid";
}

/** CSV export of the sales list, honouring the current filters. The export itself is logged. */
export async function GET(req: Request) {
  const u = await getStaffUser();
  if (!u || u.mustChangePassword) return new Response("Forbidden", { status: 403 });
  // Only when clicked inside the platform, so another site can't trigger (and log) exports on someone's behalf.
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return new Response("Forbidden", { status: 403 });

  const sp = new URL(req.url).searchParams;
  const g = (k: string) => sp.get(k) || undefined;
  const rows = await querySalesRows(u, {
    status: g("status"), q: g("q"), channel: g("channel"), service: g("service"), pay: g("pay"),
    supplier: g("supplier"), agent: g("agent"), supplierName: g("supplierName"), from: g("from"), to: g("to"), clientId: g("clientId"),
  });
  await audit(db, { actorId: u.id, action: "sales.exported", entityType: "sales", summary: `Exported ${rows.length} sales to CSV` });

  const header = ["ref", "date", "status", "channel", "service", "client", "client_type", "passengers", "pnr",
    "supplier", "supplier_state", "sell_sar", "cost_sar", "profit_sar", "received_sar", "owed_sar", "payment_state",
    "due_date", "overdue", "seller"];
  const lines = [header.join(",")];
  for (const r of rows) {
    const owed = r.status === "void" || r.status === "refunded" ? 0 : r.owed;
    lines.push([
      r.ref, r.business_date, r.status, r.channel, r.service_type, r.client_name, r.client_type, r.passengers, r.pnr ?? "",
      r.supplier ?? "", supplierState(r), sar(r.sell_price), sar(r.net_cost), sar(r.sell_price - r.net_cost), sar(r.paid),
      sar(owed), payState(r), r.due_date ?? "", r.overdue ? "yes" : "", r.seller,
    ].map(cell).join(","));
  }
  return new Response("﻿" + lines.join("\n"), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8", "Cache-Control": "private, no-store",
      "Content-Disposition": `attachment; filename="mada-sales-${new Date().toISOString().slice(0, 10)}.csv"`,
    },
  });
}
