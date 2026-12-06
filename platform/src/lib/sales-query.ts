import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import type { CurrentUser } from "./auth";
import { isIsoDate, isUuid, likeContains } from "@/lib/security";

export type SaleRow = {
  id: string; ref: string; business_date: string; created_at: Date; channel: string; service_type: string; status: string;
  client_name: string; client_id: string; client_type: string; passengers: string; description: string | null; pnr: string | null;
  sell_price: number; net_cost: number; paid: number; owed: number; preparer: string; seller: string;
  on_credit: boolean; due_date: string | null; overdue: boolean;
  supplier: string | null; supplier_paid: boolean; supplier_pay_due: string | null; via_bsp: boolean; on_cycle: boolean;
};

export type SalesFilters = {
  status?: string; q?: string; channel?: string; service?: string; pay?: string; supplier?: string;
  agent?: string; supplierName?: string; from?: string; to?: string; clientId?: string; page?: number; limit?: number;
};

// Bookings that still represent a real, collectable receivable (match finance.ts receivables()).
const RECEIVABLE = sql`b.status IN ('issued','pending_issue','awaiting_credit','returned')`;
// A supplier cost the company still owes money on (match finance.ts payables()).
const PAYABLE = sql`b.net_cost > 0 AND b.supplier_paid = false AND b.via_bsp = false AND b.status NOT IN ('void','refunded','draft')`;
const TODAY = sql`(now() AT TIME ZONE 'Asia/Riyadh')::date`;
const LIVE = sql`b.status NOT IN ('void','refunded')`;

/** Build the WHERE clause shared by the list and its totals, from the (already-validated) filters. */
function buildWhere(u: CurrentUser, f: SalesFilters): SQL {
  const where: SQL[] = [sql`true`];
  if (!u.permissions.has("sales.view_all")) where.push(sql`pu.team = ${u.team}`);

  // Sale status — the top tabs. "unpaid" is a cross-status money state, kept for backward compatibility.
  if (f.status === "unpaid") where.push(sql`${LIVE} AND coalesce(p.paid,0) < b.sell_price`);
  else if (f.status && f.status !== "all") where.push(sql`b.status = ${f.status}`);

  if (f.channel === "retail" || f.channel === "corporate") where.push(sql`b.channel = ${f.channel}`);
  if (f.service) where.push(sql`b.service_type = ${f.service}`);
  if (f.clientId) where.push(sql`b.client_id = ${f.clientId}`);
  if (f.agent) where.push(sql`coalesce(b.sold_by, b.prepared_by) = ${f.agent}`);
  if (f.supplierName) where.push(sql`b.supplier ILIKE ${likeContains(f.supplierName)}`);
  if (f.from) where.push(sql`b.business_date >= ${f.from}`);
  if (f.to) where.push(sql`b.business_date <= ${f.to}`);

  // How the customer has paid us.
  if (f.pay === "paid") where.push(sql`${LIVE} AND coalesce(p.paid,0) >= b.sell_price`);
  else if (f.pay === "part") where.push(sql`${LIVE} AND coalesce(p.paid,0) > 0 AND coalesce(p.paid,0) < b.sell_price`);
  else if (f.pay === "credit") where.push(sql`${LIVE} AND b.on_credit = true AND coalesce(p.paid,0) < b.sell_price`);
  else if (f.pay === "unpaid") where.push(sql`${LIVE} AND coalesce(p.paid,0) = 0`);
  else if (f.pay === "overdue") where.push(sql`${RECEIVABLE} AND b.sell_price > coalesce(p.paid,0) AND b.due_date IS NOT NULL AND b.due_date < ${TODAY}`);

  // Where we stand with the supplier.
  if (f.supplier === "topay") where.push(sql`${PAYABLE} AND b.cycle_portal_id IS NULL`);
  else if (f.supplier === "due") where.push(sql`${PAYABLE} AND b.supplier_pay_due IS NOT NULL`);
  else if (f.supplier === "cycle") where.push(sql`b.supplier_paid = false AND b.cycle_portal_id IS NOT NULL AND ${LIVE}`);
  else if (f.supplier === "bsp") where.push(sql`b.via_bsp = true`);
  else if (f.supplier === "paid") where.push(sql`b.supplier_paid = true`);

  if (f.q) {
    const like = likeContains(f.q);
    where.push(sql`(b.ref ILIKE ${like} OR b.pnr ILIKE ${like} OR b.passengers ILIKE ${like} OR c.name ILIKE ${like} OR b.ticket_numbers ILIKE ${like} OR b.description ILIKE ${like} OR b.supplier ILIKE ${like})`);
  }
  return sql.join(where, sql` AND `);
}

/** Sales visible to this user: everything with sales.view_all, otherwise their own team's. */
export async function querySales(u: CurrentUser, raw: SalesFilters) {
  // Filters come from the address bar; drop malformed ones rather than erroring.
  const f: SalesFilters = { ...raw };
  if (f.from && !isIsoDate(f.from)) f.from = undefined;
  if (f.to && !isIsoDate(f.to)) f.to = undefined;
  if (f.clientId && !isUuid(f.clientId)) f.clientId = undefined;
  if (f.agent && !isUuid(f.agent)) f.agent = undefined;
  if (f.service && !/^[a-z_]{1,20}$/.test(f.service)) f.service = undefined;

  const cond = buildWhere(u, f);
  const limit = Math.min(Math.max(1, Math.floor(f.limit ?? 50)), 500);
  const page = Number.isFinite(f.page) && f.page! >= 1 ? Math.min(Math.floor(f.page!), 10_000) : 1;
  const offset = (page - 1) * limit;

  const base = sql`FROM bookings b
    JOIN clients c ON c.id = b.client_id
    JOIN users pu ON pu.id = b.prepared_by
    LEFT JOIN users su ON su.id = b.sold_by
    LEFT JOIN (SELECT booking_id, SUM(amount) AS paid FROM payments GROUP BY booking_id) p ON p.booking_id = b.id
    WHERE ${cond}`;

  const [rows, agg] = await Promise.all([
    db.execute<SaleRow>(sql`SELECT b.id, b.ref, b.business_date, b.created_at, b.channel, b.service_type, b.status,
      c.name AS client_name, c.id AS client_id, c.type AS client_type, b.passengers, b.description, b.pnr,
      b.sell_price::bigint AS sell_price, b.net_cost::bigint AS net_cost, coalesce(p.paid,0)::bigint AS paid,
      (b.sell_price - coalesce(p.paid,0))::bigint AS owed, pu.name AS preparer, coalesce(su.name, pu.name) AS seller,
      b.on_credit, b.due_date,
      (${RECEIVABLE} AND b.sell_price > coalesce(p.paid,0) AND b.due_date IS NOT NULL AND b.due_date < ${TODAY}) AS overdue,
      b.supplier, b.supplier_paid, b.supplier_pay_due::text AS supplier_pay_due, b.via_bsp,
      (b.cycle_portal_id IS NOT NULL) AS on_cycle
      ${base} ORDER BY b.created_at DESC LIMIT ${limit} OFFSET ${offset}`),
    db.execute<{ n: number; sold: number; cost: number; margin: number; received: number; owed: number; overdue: number; supplier_payable: number }>(sql`
      SELECT count(*)::int AS n,
        coalesce(sum(b.sell_price) FILTER (WHERE ${LIVE}),0)::bigint AS sold,
        coalesce(sum(b.net_cost) FILTER (WHERE ${LIVE}),0)::bigint AS cost,
        coalesce(sum(b.sell_price - b.net_cost) FILTER (WHERE ${LIVE}),0)::bigint AS margin,
        coalesce(sum(coalesce(p.paid,0)) FILTER (WHERE ${LIVE}),0)::bigint AS received,
        coalesce(sum(b.sell_price - coalesce(p.paid,0)) FILTER (WHERE ${RECEIVABLE} AND b.sell_price > coalesce(p.paid,0)),0)::bigint AS owed,
        coalesce(sum(b.sell_price - coalesce(p.paid,0)) FILTER (WHERE ${RECEIVABLE} AND b.sell_price > coalesce(p.paid,0) AND b.due_date IS NOT NULL AND b.due_date < ${TODAY}),0)::bigint AS overdue,
        coalesce(sum(b.net_cost) FILTER (WHERE ${PAYABLE}),0)::bigint AS supplier_payable
      ${base}`),
  ]);

  const num = (r: SaleRow) => ({ ...r, sell_price: Number(r.sell_price), net_cost: Number(r.net_cost), paid: Number(r.paid), owed: Number(r.owed) });
  const a = agg[0];
  return {
    rows: rows.map(num),
    total: a.n,
    sold: Number(a.sold), cost: Number(a.cost), margin: Number(a.margin), received: Number(a.received),
    owed: Number(a.owed), overdue: Number(a.overdue), supplierPayable: Number(a.supplier_payable),
  };
}

/** All matching rows (no paging, no aggregates), for the CSV export. Capped so a huge account can't OOM. */
export async function querySalesRows(u: CurrentUser, raw: SalesFilters, max = 20_000): Promise<SaleRow[]> {
  const f: SalesFilters = { ...raw };
  if (f.from && !isIsoDate(f.from)) f.from = undefined;
  if (f.to && !isIsoDate(f.to)) f.to = undefined;
  if (f.clientId && !isUuid(f.clientId)) f.clientId = undefined;
  if (f.agent && !isUuid(f.agent)) f.agent = undefined;
  if (f.service && !/^[a-z_]{1,20}$/.test(f.service)) f.service = undefined;
  const cond = buildWhere(u, f);
  const base = sql`FROM bookings b
    JOIN clients c ON c.id = b.client_id
    JOIN users pu ON pu.id = b.prepared_by
    LEFT JOIN users su ON su.id = b.sold_by
    LEFT JOIN (SELECT booking_id, SUM(amount) AS paid FROM payments GROUP BY booking_id) p ON p.booking_id = b.id
    WHERE ${cond}`;
  const rows = await db.execute<SaleRow>(sql`SELECT b.id, b.ref, b.business_date, b.created_at, b.channel, b.service_type, b.status,
    c.name AS client_name, c.id AS client_id, c.type AS client_type, b.passengers, b.description, b.pnr,
    b.sell_price::bigint AS sell_price, b.net_cost::bigint AS net_cost, coalesce(p.paid,0)::bigint AS paid,
    (b.sell_price - coalesce(p.paid,0))::bigint AS owed, pu.name AS preparer, coalesce(su.name, pu.name) AS seller,
    b.on_credit, b.due_date,
    (${RECEIVABLE} AND b.sell_price > coalesce(p.paid,0) AND b.due_date IS NOT NULL AND b.due_date < ${TODAY}) AS overdue,
    b.supplier, b.supplier_paid, b.supplier_pay_due::text AS supplier_pay_due, b.via_bsp,
    (b.cycle_portal_id IS NOT NULL) AS on_cycle
    ${base} ORDER BY b.business_date DESC, b.created_at DESC LIMIT ${Math.min(Math.max(1, Math.floor(max)), 50_000)}`);
  return rows.map((r) => ({ ...r, sell_price: Number(r.sell_price), net_cost: Number(r.net_cost), paid: Number(r.paid), owed: Number(r.owed) }));
}

/** Dropdown data for the filter bar: the clients and the sellers the user may filter by. */
export async function salesFilterData(u: CurrentUser) {
  const teamCond = u.permissions.has("sales.view_all") ? sql`true` : sql`u.team = ${u.team}`;
  const [clients, agents] = await Promise.all([
    db.execute<{ id: string; name: string; type: string }>(sql`SELECT id, name, type FROM clients ORDER BY name ASC`),
    db.execute<{ id: string; name: string }>(sql`
      SELECT DISTINCT u.id, u.name FROM users u
      WHERE u.client_id IS NULL AND u.active = true AND ${teamCond}
        AND EXISTS (SELECT 1 FROM bookings b WHERE coalesce(b.sold_by, b.prepared_by) = u.id)
      ORDER BY u.name ASC`),
  ]);
  return { clients, agents };
}

export type ClientStanding = {
  id: string; name: string; type: string; credit_limit: number;
  owed: number; overdue: number; headroom: number;
  lifetime_sold: number; lifetime_profit: number; lifetime_count: number;
};

/** One client's account standing — what they owe, their credit headroom, and lifetime totals. Date-filter-independent. */
export async function clientStanding(clientId: string): Promise<ClientStanding | null> {
  if (!isUuid(clientId)) return null;
  const rows = await db.execute<ClientStanding>(sql`
    SELECT c.id, c.name, c.type, c.credit_limit::bigint AS credit_limit,
      coalesce(sum(b.sell_price - coalesce(p.paid,0)) FILTER (WHERE ${RECEIVABLE} AND b.sell_price > coalesce(p.paid,0)),0)::bigint AS owed,
      coalesce(sum(b.sell_price - coalesce(p.paid,0)) FILTER (WHERE ${RECEIVABLE} AND b.sell_price > coalesce(p.paid,0) AND b.due_date IS NOT NULL AND b.due_date < ${TODAY}),0)::bigint AS overdue,
      coalesce(sum(b.sell_price) FILTER (WHERE ${LIVE}),0)::bigint AS lifetime_sold,
      coalesce(sum(b.sell_price - b.net_cost) FILTER (WHERE ${LIVE}),0)::bigint AS lifetime_profit,
      count(b.id) FILTER (WHERE ${LIVE})::int AS lifetime_count
    FROM clients c
    LEFT JOIN bookings b ON b.client_id = c.id
    LEFT JOIN (SELECT booking_id, SUM(amount) AS paid FROM payments GROUP BY booking_id) p ON p.booking_id = b.id
    WHERE c.id = ${clientId}
    GROUP BY c.id`);
  const r = rows[0];
  if (!r) return null;
  const credit_limit = Number(r.credit_limit), owed = Number(r.owed);
  return {
    id: r.id, name: r.name, type: r.type, credit_limit, owed, overdue: Number(r.overdue),
    headroom: credit_limit - owed,
    lifetime_sold: Number(r.lifetime_sold), lifetime_profit: Number(r.lifetime_profit), lifetime_count: Number(r.lifetime_count),
  };
}
