import { sql } from "drizzle-orm";
import {
  type AnyPgColumn, pgTable, uuid, text, integer, bigint, boolean, timestamp, date, jsonb, index, uniqueIndex, customType, serial,
} from "drizzle-orm/pg-core";

// Money is stored in halalas (1 SAR = 100 halalas) as bigint so arithmetic is exact.
const money = (name: string) => bigint(name, { mode: "number" });
const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });

const id = () => uuid("id").primaryKey().defaultRandom();
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

/* ───────────── People, roles, access ───────────── */

export const roles = pgTable("roles", {
  id: id(),
  key: text("key").notNull().unique(),
  name: text("name").notNull(),
  nameAr: text("name_ar").notNull(),
  description: text("description"),
  permissions: text("permissions").array().notNull().default([]),
  isSystem: boolean("is_system").notNull().default(false),
  createdAt: createdAt(),
});

export const partners = pgTable("partners", {
  id: id(),
  name: text("name").notNull(),
  nameAr: text("name_ar").notNull(),
  title: text("title").notNull(),
  titleAr: text("title_ar").notNull(),
  // Equity in basis points: 3333 = 33.33%. All partners must sum to 10000.
  equityBps: integer("equity_bps").notNull(),
  isDirector: boolean("is_director").notNull().default(true),
  sort: integer("sort").notNull().default(0),
  createdAt: createdAt(),
});

export const users = pgTable("users", {
  id: id(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  phone: text("phone"),
  passwordHash: text("password_hash").notNull(),
  roleId: uuid("role_id").notNull().references(() => roles.id),
  partnerId: uuid("partner_id").references(() => partners.id),
  team: text("team").notNull().default("management"), // management | riyadh | pakistan
  locale: text("locale").notNull().default("en"),
  active: boolean("active").notNull().default(true),
  // Commission: paid only when a partner enables it for this member, worked out in the commission calculator
  // and paid out via an approved payout (never automatically). commissionBps is the default rate (1000 = 10%),
  // commissionBasis whether it's on profit (margin) or revenue, commissionFrom the first date they earn it.
  commissionEnabled: boolean("commission_enabled").notNull().default(false),
  commissionBps: integer("commission_bps").notNull().default(0),
  commissionBasis: text("commission_basis").notNull().default("profit"), // profit | revenue
  commissionFrom: date("commission_from"), // null = from the beginning

  // Set when someone else chose the password (new member, reset): they must pick their own before doing anything.
  mustChangePassword: boolean("must_change_password").notNull().default(false),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  // Set for people at a corporate client: they sign in to the same Mada Ops but only ever see their company's
  // workspace (/adminwork/portal). Staff have no client.
  clientId: uuid("client_id").references((): AnyPgColumn => clients.id),
  clientRole: text("client_role"), // admin | approver | requester | viewer
  createdAt: createdAt(),
}, (t) => [
  index("users_client_idx").on(t.clientId),
  // One login per partner: a partner is one director vote, never two.
  uniqueIndex("users_one_per_partner").on(t.partnerId).where(sql`${t.partnerId} IS NOT NULL`),
]);

export const sessions = pgTable("sessions", {
  id: text("id").primaryKey(), // sha256 of the token
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  ip: text("ip"),
  userAgent: text("user_agent"),
  createdAt: createdAt(),
});

// Issuance authority Bader grants to named staff (the "TTP" control).
export const delegations = pgTable("delegations", {
  id: id(),
  userId: uuid("user_id").notNull().references(() => users.id),
  grantedBy: uuid("granted_by").notNull().references(() => users.id),
  scope: text("scope").notNull().default("retail"), // retail | all
  maxTicket: money("max_ticket").notNull(),
  dailyCap: money("daily_cap").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  revokedBy: uuid("revoked_by").references(() => users.id),
  note: text("note"),
  createdAt: createdAt(),
});

/* ───────────── Clients & sales ───────────── */

export const clients = pgTable("clients", {
  id: id(),
  name: text("name").notNull(),
  type: text("type").notNull(), // retail | contracted | noncontracted
  phone: text("phone"),
  email: text("email"),
  contactPerson: text("contact_person"),
  creditLimit: money("credit_limit").notNull().default(0),
  paymentTermsDays: integer("payment_terms_days").notNull().default(0),
  contractRef: text("contract_ref"),
  notes: text("notes"),
  createdBy: uuid("created_by").references(() => users.id),
  // Corporate workspace: what this client sees when its people sign in.
  portalEnabled: boolean("portal_enabled").notNull().default(false),
  portalSlug: text("portal_slug"), // their sign-in link: /corporate/<slug>
  portalColor: text("portal_color"),
  portalLogoId: uuid("portal_logo_id"), // an attachment (entity_type client_logo)
  portalServices: jsonb("portal_services").notNull().default({}), // { lease: "price" | "quote", daily: "quote", ... }
  // Client price = supplier cost × (1 + markup). Null: the catalog's list price. Per-vehicle overrides win over both.
  portalMarkupBps: integer("portal_markup_bps"),
  portalTerms: integer("portal_terms").array().notNull().default([24, 36, 48]),
  portalHiddenVehicles: text("portal_hidden_vehicles").array().notNull().default([]),
  // Plans from a requester need an approver at the client before they reach Mada.
  portalNeedsApproval: boolean("portal_needs_approval").notNull().default(true),
  // Names (usually staff or partners) that must never appear anywhere this client can see.
  hiddenNames: text("hidden_names").array().notNull().default([]),
  accountManagerId: uuid("account_manager_id").references((): AnyPgColumn => users.id),
  createdAt: createdAt(),
}, (t) => [index("clients_name_idx").on(t.name), uniqueIndex("clients_portal_slug_once").on(t.portalSlug).where(sql`${t.portalSlug} IS NOT NULL`)]);

export const bookings = pgTable("bookings", {
  id: id(),
  ref: text("ref").notNull().unique(),
  channel: text("channel").notNull(), // retail | corporate
  account: text("account"),           // the bank account a payment was received into; null until money is received (pay-later / cash)
  serviceType: text("service_type").notNull(), // flight | hotel | visa | package | transport | event | other
  clientId: uuid("client_id").notNull().references(() => clients.id),
  passengers: text("passengers").notNull(),
  paxCount: integer("pax_count").notNull().default(1),
  description: text("description"),
  // Structured answers for the service (visa type, hotel dates, meal plan, ...). description is built from them.
  details: jsonb("details"),
  // Everyone on the sale: [{ name, passport?, nationality?, expiry?, dob? }]. passengers/paxCount are derived from it.
  travellers: jsonb("travellers"),
  supplier: text("supplier"),
  pnr: text("pnr"),
  ticketNumbers: text("ticket_numbers"),
  travelDate: date("travel_date"),
  netCost: money("net_cost").notNull(),
  // Whether the supplier's cost has been settled. Until then the booking sits in "money we owe".
  supplierPaid: boolean("supplier_paid").notNull().default(false),
  supplierPayDue: date("supplier_pay_due"),             // when we plan to pay the supplier (unpaid costs only); drives the ops agent
  cyclePortalId: uuid("cycle_portal_id").references((): AnyPgColumn => portals.id), // unpaid cost sitting on this B2B portal's weekly cycle (e.g. iTrip, paid every Monday)
  // A director has confirmed how this flight was bought (IATA/BSP vs direct). New sales set this on
  // creation; older tickets default to false so they can be reviewed once and routed correctly.
  supplierReviewed: boolean("supplier_reviewed").notNull().default(false),
  // Flights are billed by IATA through BSP: their cost rolls into the 15-day BSP closing instead of a direct payable.
  viaBsp: boolean("via_bsp").notNull().default(false),
  bspClosingId: uuid("bsp_closing_id"),
  sellPrice: money("sell_price").notNull(),
  vatAmount: money("vat_amount").notNull().default(0),
  // The salesperson's commission rate when the sale was made, frozen so later rate changes don't rewrite history.
  commissionBps: integer("commission_bps").notNull().default(0),
  status: text("status").notNull().default("pending_issue"), // draft | pending_issue | issued | returned | void | refunded
  onCredit: boolean("on_credit").notNull().default(false),
  creditApprovalId: uuid("credit_approval_id"),
  dueDate: date("due_date"),
  businessDate: date("business_date").notNull(), // Riyadh calendar day it belongs to
  preparedBy: uuid("prepared_by").notNull().references(() => users.id),
  // Who actually made the sale (gets the credit and commission). Defaults to the preparer; a sale entered on
  // someone else's behalf is credited to the person picked here. Falls back to preparedBy where null.
  soldBy: uuid("sold_by").references(() => users.id),
  // Set once a commission payout covering this sale is recorded, so the same sale is never paid twice.
  commissionPaymentId: uuid("commission_payment_id"),
  issuedBy: uuid("issued_by").references(() => users.id),
  issuedAt: timestamp("issued_at", { withTimezone: true }),
  issuedUnderDelegation: uuid("issued_under_delegation"),
  returnNote: text("return_note"),
  recognizedCycleId: uuid("recognized_cycle_id"),
  invoiceId: uuid("invoice_id"),
  // A monthly lease bill raised from a corporate workspace request: which request, and which month of the term.
  portalRequestId: uuid("portal_request_id"),
  portalMonth: integer("portal_month"),
  leaseId: uuid("lease_id"),                   // set when this booking is a vehicle-lease invoice (FK added in migration)
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("bookings_status_idx").on(t.status),
  index("bookings_bdate_idx").on(t.businessDate),
  index("bookings_client_idx").on(t.clientId),
]);

export const payments = pgTable("payments", {
  id: id(),
  bookingId: uuid("booking_id").references(() => bookings.id),
  clientId: uuid("client_id").notNull().references(() => clients.id),
  account: text("account").notNull(), // retail | corporate
  method: text("method").notNull(), // cash | mada | card | transfer
  amount: money("amount").notNull(),
  reference: text("reference"),
  collectedAt: timestamp("collected_at", { withTimezone: true }).notNull().defaultNow(),
  businessDate: date("business_date").notNull(),
  clearedOn: date("cleared_on"), // date funds cleared in the bank; drives the Day-25 cut-off
  clearedBy: uuid("cleared_by").references(() => users.id),
  // Cash receipts don't land in a bank — they're physically held by a staff member. For a cash payment
  // `account` is the sentinel "cash" (so it never counts toward a bank balance) and this names who holds it.
  cashHolder: uuid("cash_holder").references(() => users.id),
  recordedBy: uuid("recorded_by").notNull().references(() => users.id),
  createdAt: createdAt(),
}, (t) => [index("payments_booking_idx").on(t.bookingId), index("payments_cleared_idx").on(t.clearedOn), index("payments_cash_holder_idx").on(t.cashHolder)]);

// Money paid OUT to a supplier for a booking's cost. Source is a company bank, or a partner's own cash
// (which then becomes owed back to that partner, after the other directors approve).
export const supplierPayments = pgTable("supplier_payments", {
  id: id(),
  bookingId: uuid("booking_id").notNull().references(() => bookings.id),
  supplier: text("supplier").notNull(),
  amount: money("amount").notNull(),
  source: text("source").notNull(), // bank | partner | portal
  account: text("account"),         // bank key, when source = bank
  partnerId: uuid("partner_id").references(() => partners.id), // when source = partner
  portalId: uuid("portal_id").references((): AnyPgColumn => portals.id), // when source = portal (a B2B platform)
  method: text("method").notNull().default("transfer"), // cash | transfer
  status: text("status").notNull().default("settled"),  // settled | pending_approval
  approvalId: uuid("approval_id"),
  reference: text("reference"),
  paidOn: date("paid_on").notNull(),
  recordedBy: uuid("recorded_by").notNull().references(() => users.id),
  createdAt: createdAt(),
}, (t) => [index("supplier_payments_booking_idx").on(t.bookingId), index("supplier_payments_account_idx").on(t.account), index("supplier_payments_portal_idx").on(t.portalId)]);

// A B2B supplier platform we buy travel through (TBO, iTrip, …). It behaves like an account with a running
// balance (derived, never stored): positive = prepaid funds we hold with the platform, negative = credit
// we've used and owe them. creditLimit caps how far negative the balance may go.
export const portals = pgTable("portals", {
  id: id(),
  name: text("name").notNull(),
  creditLimit: money("credit_limit").notNull().default(0), // how much credit the platform extends (0 = prepaid only)
  settlement: text("settlement").notNull().default("credit"), // credit = each sale draws the credit line; cycle = weekly post-paid account settled every cycleDay (iTrip)
  cycleDay: integer("cycle_day").notNull().default(1),     // 0=Sun … 6=Sat: the weekday the cycle is paid (1 = Monday)
  active: boolean("active").notNull().default(true),
  notes: text("notes"),
  sort: integer("sort").notNull().default(0),
  createdBy: uuid("created_by").notNull().references(() => users.id),
  createdAt: createdAt(),
});

// Every money event on a portal except a sale's usage (that lives on supplier_payments with source=portal):
//  - fund:       a deposit from a company bank or a partner, or a repayment of used credit (+balance).
//  - penalty:    a cancellation fee the platform kept on a refunded booking (−balance; a real cost).
//  - adjustment: a manual correction (±balance).
export const portalLedger = pgTable("portal_ledger", {
  id: id(),
  portalId: uuid("portal_id").notNull().references(() => portals.id),
  kind: text("kind").notNull(),             // fund | penalty | adjustment
  direction: text("direction").notNull(),   // in (+balance) | out (−balance)
  amount: money("amount").notNull(),
  source: text("source"),                   // bank | partner, for a fund
  account: text("account"),                 // bank key, when source = bank
  partnerId: uuid("partner_id").references(() => partners.id), // when source = partner
  bookingId: uuid("booking_id").references(() => bookings.id), // the refunded booking, for a penalty
  status: text("status").notNull().default("settled"), // settled | pending_approval | cancelled
  approvalId: uuid("approval_id"),
  reference: text("reference"),
  note: text("note"),
  entryDate: date("entry_date").notNull(),
  recordedBy: uuid("recorded_by").notNull().references(() => users.id),
  createdAt: createdAt(),
}, (t) => [index("portal_ledger_portal_idx").on(t.portalId), index("portal_ledger_status_idx").on(t.status)]);

// A commission payout to one team member for the sales they made in a period. Decided by a director, then
// paid out of a company bank. Every sale it covers is stamped (bookings.commissionPaymentId) so it's paid once.
export const commissionPayments = pgTable("commission_payments", {
  id: id(),
  ref: text("ref").notNull().unique(),
  memberId: uuid("member_id").notNull().references(() => users.id),
  periodStart: date("period_start").notNull(),
  periodEnd: date("period_end").notNull(),
  basis: text("basis").notNull(),            // profit | revenue
  rateBps: integer("rate_bps").notNull(),    // the rate applied (500 = 5%)
  baseAmount: money("base_amount").notNull(),// the revenue or margin it was computed on
  amount: money("amount").notNull(),         // the commission itself
  salesCount: integer("sales_count").notNull().default(0),
  account: text("account"),                  // which company bank it's paid from
  status: text("status").notNull().default("pending_approval"), // pending_approval | paid | cancelled
  approvalId: uuid("approval_id"),
  note: text("note"),
  requestedBy: uuid("requested_by").notNull().references(() => users.id),
  paidOn: date("paid_on"),
  createdAt: createdAt(),
}, (t) => [index("commission_payments_member_idx").on(t.memberId), index("commission_payments_status_idx").on(t.status)]);

/* ───────────── Approvals ───────────── */

export const approvalRequests = pgTable("approval_requests", {
  id: id(),
  ref: text("ref").notNull().unique(),
  kind: text("kind").notNull(), // credit | expense | refund | credit_limit | settlement
  entityType: text("entity_type").notNull(),
  entityId: uuid("entity_id").notNull(),
  title: text("title").notNull(),
  amount: money("amount").notNull().default(0),
  reason: text("reason"),
  requestedBy: uuid("requested_by").notNull().references(() => users.id),
  requiredApprovals: integer("required_approvals").notNull(),
  requiresAll: boolean("requires_all").notNull().default(false),
  approverPool: text("approver_pool").notNull(), // directors | permission:<perm>
  rule: text("rule").notNull(), // human readable rule that applied, frozen at request time
  // For governance changes (equity, thresholds, advances): exactly what will be applied once everyone agrees.
  payload: jsonb("payload"),
  status: text("status").notNull().default("pending"), // pending | approved | rejected | cancelled
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [index("approvals_status_idx").on(t.status)]);

export const approvalDecisions = pgTable("approval_decisions", {
  id: id(),
  requestId: uuid("request_id").notNull().references(() => approvalRequests.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id),
  decision: text("decision").notNull(), // approve | reject
  remark: text("remark"),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("approval_decision_once").on(t.requestId, t.userId)]);

/* ───────────── Expenses, partner ledger ───────────── */

export const expenses = pgTable("expenses", {
  id: id(),
  ref: text("ref").notNull().unique(),
  category: text("category").notNull(),
  description: text("description").notNull(),
  justification: text("justification").notNull(),
  vendor: text("vendor"),
  amount: money("amount").notNull(),
  vatAmount: money("vat_amount").notNull().default(0),
  expenseDate: date("expense_date").notNull(),
  paidBy: text("paid_by").notNull(), // retail | corporate | partner
  partnerId: uuid("partner_id").references(() => partners.id),
  isStartup: boolean("is_startup").notNull().default(false),
  status: text("status").notNull().default("pending"), // pending | approved | rejected
  approvalId: uuid("approval_id"),
  submittedBy: uuid("submitted_by").notNull().references(() => users.id),
  // The Day-25 cycle whose P&L counted this expense, so late approvals land in the next cycle and nothing counts twice.
  recognizedCycleId: uuid("recognized_cycle_id"),
  createdAt: createdAt(),
}, (t) => [index("expenses_status_idx").on(t.status), index("expenses_date_idx").on(t.expenseDate)]);

export const ledgerEntries = pgTable("ledger_entries", {
  id: id(),
  partnerId: uuid("partner_id").notNull().references(() => partners.id),
  // advance, expense   → company owes partner more (+)
  // repayment          → company paid back (−)
  // dividend           → profit paid out (does not change balance owed)
  type: text("type").notNull(),
  amount: money("amount").notNull(),
  description: text("description").notNull(),
  sourceType: text("source_type"),
  sourceId: uuid("source_id"),
  cycleId: uuid("cycle_id"),
  entryDate: date("entry_date").notNull(),
  createdBy: uuid("created_by").notNull().references(() => users.id),
  createdAt: createdAt(),
}, (t) => [index("ledger_partner_idx").on(t.partnerId)]);

/* ───────────── Controls: daily close, BSP, settlement ───────────── */

export const dailyCloses = pgTable("daily_closes", {
  id: id(),
  businessDate: date("business_date").notNull(),
  team: text("team").notNull(), // riyadh | pakistan
  status: text("status").notNull().default("submitted"), // submitted | verified | flagged
  cashExpected: money("cash_expected").notNull().default(0),
  cashCounted: money("cash_counted").notNull().default(0),
  snapshot: jsonb("snapshot").notNull(),
  note: text("note"),
  submittedBy: uuid("submitted_by").notNull().references(() => users.id),
  submittedAt: timestamp("submitted_at", { withTimezone: true }).notNull().defaultNow(),
  lateSubmission: boolean("late_submission").notNull().default(false),
  verifiedBy: uuid("verified_by").references(() => users.id),
  verifiedAt: timestamp("verified_at", { withTimezone: true }),
  verifyNote: text("verify_note"),
}, (t) => [uniqueIndex("daily_close_once").on(t.businessDate, t.team)]);

export const bspObligations = pgTable("bsp_obligations", {
  id: id(),
  period: text("period").notNull(),
  dueDate: date("due_date").notNull(),
  amount: money("amount").notNull(),
  account: text("account").notNull().default("corporate"),
  status: text("status").notNull().default("upcoming"), // upcoming | paid
  paidOn: date("paid_on"),
  note: text("note"),
  createdBy: uuid("created_by").notNull().references(() => users.id),
  createdAt: createdAt(),
});

export const bankAccounts = pgTable("bank_accounts", {
  key: text("key").primaryKey(), // stable internal id; directors add accounts in Banks & cash
  name: text("name").notNull(),  // display label, e.g. "BSF (B2C)"
  bank: text("bank"),
  iban: text("iban"),
  openingBalance: money("opening_balance").notNull().default(0),
  openingDate: date("opening_date").notNull(),
  sort: integer("sort").notNull().default(0),
});

// A 15-day IATA/BSP closing: the total owed to IATA for flights issued in the window, and how it was settled.
export const bspClosings = pgTable("bsp_closings", {
  id: id(),
  periodStart: date("period_start").notNull(),
  periodEnd: date("period_end").notNull(),
  dueDate: date("due_date").notNull(),        // period end + standard payment days
  amount: money("amount").notNull(),          // frozen at settlement time
  status: text("status").notNull().default("pending_approval"), // pending_approval | paid
  source: text("source").notNull(),           // bank | partner
  account: text("account"),                   // retail | corporate, when source = bank
  partnerId: uuid("partner_id").references(() => partners.id),
  approvalId: uuid("approval_id"),
  reference: text("reference"),
  paidOn: date("paid_on"),
  settledBy: uuid("settled_by").notNull().references(() => users.id),
  createdAt: createdAt(),
}, (t) => [index("bsp_closings_period_idx").on(t.periodEnd)]);

// Manual money movements on a bank account that aren't a sale or expense: deposits, withdrawals, transfers.
export const bankTransactions = pgTable("bank_transactions", {
  id: id(),
  account: text("account").notNull(),        // retail | corporate
  direction: text("direction").notNull(),    // in | out
  kind: text("kind").notNull(),              // deposit | withdrawal | transfer | adjustment
  amount: money("amount").notNull(),
  counterparty: text("counterparty"),        // the other account, for a transfer
  note: text("note"),
  // The partner who physically made the deposit / withdrawal / transfer (for attribution).
  partnerId: uuid("partner_id").references(() => partners.id),
  txnDate: date("txn_date").notNull(),
  recordedBy: uuid("recorded_by").notNull().references(() => users.id),
  createdAt: createdAt(),
}, (t) => [index("bank_txn_account_idx").on(t.account)]);

/* ───────────── Cash custody ───────────── */
// Physical cash held by staff. Cash sale receipts are attributed to a holder (payments.cashHolder); this
// ledger records what happens to that cash afterwards — handed from one person to another, deposited into a
// company bank, or corrected. Cash-on-hand per person = their cash receipts + ledger in − ledger out.
export const cashLedger = pgTable("cash_ledger", {
  id: id(),
  kind: text("kind").notNull(),                       // handover | deposit | adjustment
  // handover: fromUser → toUser. deposit: fromUser → toAccount (a company bank). adjustment: one side set.
  fromUser: uuid("from_user").references(() => users.id),
  toUser: uuid("to_user").references(() => users.id),
  toAccount: text("to_account"),                      // bank key, for a deposit
  amount: money("amount").notNull(),
  note: text("note"),
  entryDate: date("entry_date").notNull(),
  recordedBy: uuid("recorded_by").notNull().references(() => users.id),
  createdAt: createdAt(),
}, (t) => [index("cash_ledger_from_idx").on(t.fromUser), index("cash_ledger_to_idx").on(t.toUser)]);

export const settlementCycles = pgTable("settlement_cycles", {
  id: id(),
  label: text("label").notNull(),
  startDate: date("start_date").notNull(),
  endDate: date("end_date").notNull(), // the 25th
  status: text("status").notNull().default("draft"), // draft | pending_approval | approved | paid
  inputs: jsonb("inputs").notNull(),
  figures: jsonb("figures").notNull(),
  approvalId: uuid("approval_id"),
  createdBy: uuid("created_by").notNull().references(() => users.id),
  createdAt: createdAt(),
  paidAt: timestamp("paid_at", { withTimezone: true }),
}, (t) => [uniqueIndex("cycle_end_once").on(t.endDate)]);

/* ───────────── Tasks ───────────── */

// Work assigned to a person: who, what, by when, and where it stands. Optionally tied to a sale, client or expense.
export const tasks = pgTable("tasks", {
  id: id(),
  ref: text("ref").notNull().unique(),
  title: text("title").notNull(),
  notes: text("notes"),
  status: text("status").notNull().default("open"), // open | in_progress | waiting | done | cancelled
  priority: text("priority").notNull().default("normal"), // normal | high | urgent
  assigneeId: uuid("assignee_id").notNull().references(() => users.id),
  createdBy: uuid("created_by").notNull().references(() => users.id),
  dueDate: date("due_date"),
  waitingOn: text("waiting_on"), // what it's stuck on, while status is "waiting"
  checklist: jsonb("checklist").notNull().default([]), // [{ id, text, done }]
  linkType: text("link_type"), // booking | client | expense
  linkId: uuid("link_id"),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  completedBy: uuid("completed_by").references(() => users.id),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("tasks_assignee_status_idx").on(t.assigneeId, t.status),
  index("tasks_due_idx").on(t.dueDate),
  index("tasks_link_idx").on(t.linkType, t.linkId),
]);

/* ───────────── Website leads ───────────── */

// Enquiries from the public website (chat bot and enquiry forms). Written by the public intake endpoint, worked by staff.
export const leads = pgTable("leads", {
  id: id(),
  ref: text("ref").notNull().unique(),
  source: text("source").notNull(), // chat | form
  // The chat's conversation id: it sends a partial lead once it has a phone, then updates the same row.
  sessionKey: text("session_key"),
  name: text("name"),
  email: text("email"),
  phone: text("phone"),
  services: text("services").array().notNull().default([]),
  details: jsonb("details").notNull().default({}), // { question: answer }
  message: text("message"),
  questions: jsonb("questions").notNull().default([]), // what they asked the chat bot
  lang: text("lang"), // en | ar
  page: text("page"), // the website page it came from
  status: text("status").notNull().default("new"), // new | contacted | qualified | won | lost
  assignedTo: uuid("assigned_to").references(() => users.id),
  notes: text("notes"),
  clientId: uuid("client_id").references(() => clients.id), // set once the lead becomes a client
  userAgent: text("user_agent"),
  ipHash: text("ip_hash"), // sha256 of the sender's IP; the raw address is never stored
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("leads_status_idx").on(t.status),
  index("leads_created_idx").on(t.createdAt),
  index("leads_session_idx").on(t.source, t.sessionKey),
  index("leads_ip_idx").on(t.ipHash, t.createdAt),
]);

/* ───────────── Cross-cutting: remarks, files, audit, settings ───────────── */

export const remarks = pgTable("remarks", {
  id: id(),
  entityType: text("entity_type").notNull(),
  entityId: uuid("entity_id").notNull(),
  userId: uuid("user_id").notNull().references(() => users.id),
  body: text("body").notNull(),
  createdAt: createdAt(),
}, (t) => [index("remarks_entity_idx").on(t.entityType, t.entityId)]);

export const attachments = pgTable("attachments", {
  id: id(),
  entityType: text("entity_type").notNull(),
  entityId: uuid("entity_id").notNull(),
  filename: text("filename").notNull(),
  mime: text("mime").notNull(),
  size: integer("size").notNull(),
  data: bytea("data").notNull(),
  uploadedBy: uuid("uploaded_by").notNull().references(() => users.id),
  createdAt: createdAt(),
}, (t) => [index("attachments_entity_idx").on(t.entityType, t.entityId)]);

// Append-only: the app never updates or deletes rows here (enforced by trigger in migration 0001).
export const auditEvents = pgTable("audit_events", {
  id: serial("id").primaryKey(),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  actorId: uuid("actor_id").references(() => users.id),
  action: text("action").notNull(),
  entityType: text("entity_type").notNull(),
  entityId: text("entity_id"),
  entityRef: text("entity_ref"),
  summary: text("summary").notNull(),
  changes: jsonb("changes"),
  ip: text("ip"),
}, (t) => [
  index("audit_at_idx").on(t.at),
  index("audit_entity_idx").on(t.entityType, t.entityId),
  index("audit_actor_idx").on(t.actorId),
]);

export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedBy: uuid("updated_by").references(() => users.id),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const counters = pgTable("counters", {
  key: text("key").primaryKey(),
  value: integer("value").notNull().default(0),
});

/* ───────────── Corporate workspace ───────────── */

// Vehicles Mada offers on long-term lease. Costs are the supplier's monthly rate per term and never reach a client.
export const vehicles = pgTable("vehicles", {
  id: id(),
  key: text("key").notNull().unique(),
  make: text("make").notNull(),
  model: text("model").notNull(),
  trim: text("trim"),
  category: text("category").notNull(),   // e.g. Full-size SUV
  year: integer("year").notNull(),
  engine: text("engine"),
  drive: text("drive"),                   // 4×4 | 4×2
  fuel: text("fuel"),
  seats: integer("seats"),
  image: text("image"),                   // path under /adminwork, e.g. /vehicles/tahoe.png
  supplier: text("supplier"),
  cost: jsonb("cost").notNull().default({}),   // { "24": halalas, "36": ... } per month
  price: jsonb("price").notNull().default({}), // list price per month, same shape
  onRequest: boolean("on_request").notNull().default(false),
  active: boolean("active").notNull().default(true),
  sort: integer("sort").notNull().default(0),
  createdAt: createdAt(),
});

// A price agreed with one client for one vehicle and term. Wins over markup and list price.
export const clientVehiclePrices = pgTable("client_vehicle_prices", {
  id: id(),
  clientId: uuid("client_id").notNull().references(() => clients.id),
  vehicleId: uuid("vehicle_id").notNull().references(() => vehicles.id),
  term: integer("term").notNull(),
  price: money("price").notNull(),
}, (t) => [uniqueIndex("client_vehicle_price_once").on(t.clientId, t.vehicleId, t.term)]);

// A plan a client sent from their workspace: the cars, the term and where they go.
export const portalRequests = pgTable("portal_requests", {
  id: id(),
  ref: text("ref").notNull().unique(),
  clientId: uuid("client_id").notNull().references(() => clients.id),
  // awaiting_approval → submitted → confirmed → delivering → active → completed; or declined | cancelled
  status: text("status").notNull().default("awaiting_approval"),
  lines: jsonb("lines").notNull(), // [{ vehicleId, key, name, qty, unitPrice, unitCost }]
  term: integer("term").notNull(),
  monthly: money("monthly").notNull(),
  monthlyCost: money("monthly_cost").notNull().default(0),
  delivery: jsonb("delivery").notNull().default({}), // { place, address, city, contact, window }
  note: text("note"),
  requestedBy: uuid("requested_by").notNull().references(() => users.id),
  approvedBy: uuid("approved_by").references(() => users.id),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  confirmedBy: uuid("confirmed_by").references(() => users.id),
  confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
  deliveredAt: timestamp("delivered_at", { withTimezone: true }),
  decisionNote: text("decision_note"),
  monthsBilled: integer("months_billed").notNull().default(0),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("portal_requests_client_idx").on(t.clientId), index("portal_requests_status_idx").on(t.status)]);

// One conversation per client company. side: client | mada | system. Mada replies are always shown as "Mada team".
export const portalMessages = pgTable("portal_messages", {
  id: id(),
  clientId: uuid("client_id").notNull().references(() => clients.id),
  requestId: uuid("request_id").references(() => portalRequests.id),
  authorId: uuid("author_id").references(() => users.id),
  side: text("side").notNull(),
  kind: text("kind").notNull().default("message"), // message | price | call | issue | quote | status
  body: text("body").notNull(),
  handledAt: timestamp("handled_at", { withTimezone: true }), // client messages: when Mada answered or closed it
  createdAt: createdAt(),
}, (t) => [index("portal_messages_client_idx").on(t.clientId, t.createdAt)]);

/* ───────────── Letterhead letters ───────────── */
// Official letters written on the company letterhead, stamped and signed, then printed/saved as PDF.
// bodyHtml is the sanitised rich-text body; design holds the placed stamp and signature (positions as
// percentages of the page, so they survive any screen size and print true to the A4 layout).
export const letters = pgTable("letters", {
  id: id(),
  ref: text("ref").notNull().unique(),             // LH-1001, …
  subject: text("subject").notNull(),
  recipient: text("recipient"),
  letterDate: date("letter_date").notNull(),
  bodyHtml: text("body_html").notNull().default(""),
  design: jsonb("design").notNull().default({}),   // { stamp?: {x,y,w}, signature?: {x,y,w,kind,src?,text?,font?} }
  createdBy: uuid("created_by").notNull().references(() => users.id),
  createdAt: createdAt(),
}, (t) => [index("letters_created_idx").on(t.createdAt)]);

/* ───────────── Branded customer documents ───────────── */
// Mada-branded itineraries / e-tickets, hotel vouchers and payment receipts, filled in by hand and
// printed or saved as PDF. The type-specific fields live in `data`; a ledger row is kept for every one.
export const documents = pgTable("documents", {
  id: id(),
  ref: text("ref").notNull().unique(),               // TKT-1001 | VCHR-1001 | RCPT-1001
  type: text("type").notNull(),                       // itinerary | voucher | receipt
  title: text("title").notNull(),                     // short label for the ledger
  forName: text("for_name"),                          // passenger / guest / client — who it's for
  docDate: date("doc_date").notNull(),
  data: jsonb("data").notNull().default({}),          // all the type-specific fields
  createdBy: uuid("created_by").notNull().references(() => users.id),
  createdAt: createdAt(),
}, (t) => [index("documents_created_idx").on(t.createdAt), index("documents_type_idx").on(t.type)]);

/* ───────────── Client statements ───────────── */
// A consolidated statement of account for a corporate client: the tickets issued to them over a period,
// on one branded A4 document. Each included booking is tagged with this statement's id (bookings.invoice_id)
// so it isn't billed twice. `showCost` records whether the printed statement includes our cost + margin.
export const clientStatements = pgTable("client_statements", {
  id: id(),
  ref: text("ref").notNull().unique(),               // STMT-1001
  clientId: uuid("client_id").notNull().references(() => clients.id),
  title: text("title").notNull().default("Statement of Account"),
  periodStart: date("period_start"),
  periodEnd: date("period_end"),
  showCost: boolean("show_cost").notNull().default(false),
  note: text("note"),
  subtotal: money("subtotal").notNull().default(0),   // Σ selling price of the included tickets
  costTotal: money("cost_total").notNull().default(0),// Σ our net cost
  ticketCount: integer("ticket_count").notNull().default(0),
  status: text("status").notNull().default("issued"), // issued | cancelled
  createdBy: uuid("created_by").notNull().references(() => users.id),
  createdAt: createdAt(),
}, (t) => [index("client_statements_client_idx").on(t.clientId, t.createdAt)]);

/* ───────────── Refunds ───────────── */
// A refund has two legs that don't happen at the same time. The CUSTOMER leg is money we send back now (from
// a bank, cash, a card reversal, or a credit note). The SUPPLIER leg is what the supplier returns to us —
// often later, and either as money back to a bank or as a reversal onto a B2B credit line. We track its state
// (received | due | waived) and, while due, keep a follow-up reminder so it isn't forgotten.
export const refunds = pgTable("refunds", {
  id: id(),
  ref: text("ref").notNull().unique(),                  // RF-1001
  bookingId: uuid("booking_id").notNull().references(() => bookings.id),
  reason: text("reason"),
  // Customer leg — happens now.
  customerAmount: money("customer_amount").notNull().default(0),   // what we actually returned to the client
  customerMethod: text("customer_method").notNull().default("transfer"), // transfer | cash | card | credit_note
  customerAccount: text("customer_account"),            // bank key, for transfer/card
  customerHolder: uuid("customer_holder").references(() => users.id), // who paid it out, for a cash refund
  customerDate: date("customer_date").notNull(),
  clientFee: money("client_fee").notNull().default(0),  // what we kept from the client
  // Supplier leg — may be pending.
  supplierStatus: text("supplier_status").notNull().default("due"), // received | due | waived
  supplierMethod: text("supplier_method").notNull().default("bank"), // bank | credit
  supplierAmount: money("supplier_amount").notNull().default(0),     // what the supplier returns (cost − penalty)
  supplierFee: money("supplier_fee").notNull().default(0),           // penalty the supplier keeps
  supplierAccount: text("supplier_account"),            // bank key, for a bank reversal
  supplierPortalId: uuid("supplier_portal_id").references(() => portals.id), // portal, for a credit reversal
  supplierDueDate: date("supplier_due_date"),           // when we expect it back (drives the reminder)
  supplierReceivedDate: date("supplier_received_date"),
  reminderTaskId: uuid("reminder_task_id").references(() => tasks.id),
  createdBy: uuid("created_by").notNull().references(() => users.id),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("refunds_booking_idx").on(t.bookingId), index("refunds_supplier_status_idx").on(t.supplierStatus)]);

/* ───────────── Sale imports ───────────── */
// A booking captured from outside (a forwarded/BCC'd supplier email, or an uploaded confirmation) that becomes
// a ready-filled DRAFT sale. The booking details (PNR, pax, flights, supplier) are parsed automatically; the
// agent supplies the cost + selling price + client (via a short code in the email, or on the confirm screen).
// Nothing hits the books until an agent confirms it into a real sale.
export const saleImports = pgTable("sale_imports", {
  id: id(),
  ref: text("ref").notNull().unique(),               // IMP-1001
  source: text("source").notNull().default("upload"), // email | upload
  status: text("status").notNull().default("pending"), // pending | confirmed | dismissed
  fromEmail: text("from_email"),
  fromName: text("from_name"),                        // sender display name, for attribution when email ≠ a user
  subject: text("subject"),
  rawText: text("raw_text"),                          // the email body / pasted text, for reference
  serviceType: text("service_type").notNull().default("flight"),
  supplier: text("supplier"),
  pnr: text("pnr"),
  ticketNumbers: text("ticket_numbers"),
  passengers: text("passengers"),
  travellers: jsonb("travellers").notNull().default([]),
  description: text("description"),
  travelDate: date("travel_date"),
  details: jsonb("details").notNull().default({}),    // parsed itinerary, carried onto the booking/document
  netCost: money("net_cost"),                         // parsed from the code if given, else null
  sellPrice: money("sell_price"),
  clientHint: text("client_hint"),                    // text from the code, e.g. "KEO"
  matchedClientId: uuid("matched_client_id").references(() => clients.id),
  bookingId: uuid("booking_id").references(() => bookings.id), // set once confirmed into a sale
  createdBy: uuid("created_by").references(() => users.id),    // null for an email import (no signed-in user)
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("sale_imports_status_idx").on(t.status, t.createdAt)]);

// Learned client matching: a booking import carries a free-text client hint ("KEO", "al noor"). When a human
// confirms the import against a specific client, we remember hint → client so the same hint auto-matches next
// time — turning a review into an auto-confirm. One row per normalised hint; the latest confirmed client wins.
export const clientAliases = pgTable("client_aliases", {
  id: id(),
  hint: text("hint").notNull(),                       // normalised: lowercased, spaces collapsed
  clientId: uuid("client_id").notNull().references(() => clients.id, { onDelete: "cascade" }),
  timesSeen: integer("times_seen").notNull().default(1),
  createdBy: uuid("created_by").references(() => users.id), // who last confirmed this mapping (null for cron/auto)
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("client_aliases_hint_idx").on(t.hint)]);

// Ops Agent: a scheduled sweep of the whole operation that flags everything needing attention (overdue
// collections, over-limit clients, unpaid supplier costs, thin margins, stale imports, unverified closes,
// supplier refunds due) into one digest, and opens follow-up tasks. Each run is one row.
export const opsRuns = pgTable("ops_runs", {
  id: id(),
  ref: text("ref").notNull().unique(),                 // OPS-1001
  trigger: text("trigger").notNull().default("manual"), // manual | cron
  findings: jsonb("findings").notNull().default([]),    // [{ kind, severity, title, detail, linkType, linkId, amount }]
  stats: jsonb("stats").notNull().default({}),          // { overdue: n, overLimit: n, ... }
  tasksCreated: integer("tasks_created").notNull().default(0),
  createdBy: uuid("created_by").references(() => users.id), // null when the cron ran it
  createdAt: createdAt(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
}, (t) => [index("ops_runs_created_idx").on(t.createdAt)]);

/* ───────────── Credential vault ─────────────
 * A directory of the company's platform logins (Amadeus, Akbar, iTrip, banks, email…). Directors manage and
 * see everything; others see only the entries explicitly shared with them. The password and private notes are
 * stored ENCRYPTED (AES-256-GCM, key in the VAULT_KEY env secret) and only ever decrypted on an explicit
 * "reveal", which is logged. Who holds the OTP / authenticator, who may view, who changed the password and who
 * revealed it are all tracked (holders + the audit trail). Secrets never appear in audit summaries or logs. */
export const vaultItems = pgTable("vault_items", {
  id: id(),
  name: text("name").notNull(),                         // "Amadeus PCC — main", "Akbar portal"
  platform: text("platform"),                           // grouping label: Amadeus, Akbar, Bank, Email…
  parentId: uuid("parent_id").references((): AnyPgColumn => vaultItems.id, { onDelete: "set null" }), // sub-account → main
  url: text("url"),
  username: text("username"),
  secretCipher: text("secret_cipher"),                  // encrypted password (null = none stored)
  noteCipher: text("note_cipher"),                      // encrypted private notes
  hint: text("hint"),                                   // non-secret reminder, e.g. "card ends 1234"
  authMethod: text("auth_method").notNull().default("none"), // none|sms_otp|email_otp|authenticator|backup_codes|hardware_key
  otpContact: text("otp_contact"),                      // where the OTP lands (masked phone / mailbox)
  otpHolderId: uuid("otp_holder_id").references(() => users.id),            // who receives the SMS/call OTP
  authenticatorHolderId: uuid("authenticator_holder_id").references(() => users.id), // who holds the 2FA app/key
  archived: boolean("archived").notNull().default(false),
  sort: integer("sort").notNull().default(0),
  lastPasswordChangeAt: timestamp("last_password_change_at", { withTimezone: true }),
  lastPasswordChangeBy: uuid("last_password_change_by").references(() => users.id),
  createdBy: uuid("created_by").references(() => users.id),
  updatedBy: uuid("updated_by").references(() => users.id),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("vault_items_platform_idx").on(t.platform), index("vault_items_parent_idx").on(t.parentId)]);

// Who (besides directors) may see a vault entry, and whether they may reveal its secret.
export const vaultAccess = pgTable("vault_access", {
  id: id(),
  itemId: uuid("item_id").notNull().references(() => vaultItems.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  canReveal: boolean("can_reveal").notNull().default(false), // false = sees the entry, not the password
  grantedBy: uuid("granted_by").references(() => users.id),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("vault_access_once").on(t.itemId, t.userId), index("vault_access_user_idx").on(t.userId)]);

/* ───────────── Vehicle leasing (fleet lease-in) ─────────────
 * Vehicles Mada leases IN from external partners and assigns to clients. The supplier side (who we lease from,
 * the payment schedule and advances) lives here; money we pay out posts a bank_transactions row (kind 'lease')
 * so the bank balance stays right, and money we charge the client is raised as a transport booking so it flows
 * into receivables like any other sale. */
export const leaseSuppliers = pgTable("lease_suppliers", {
  id: id(),
  name: text("name").notNull(),
  contact: text("contact"),
  phone: text("phone"),
  notes: text("notes"),
  active: boolean("active").notNull().default(true),
  createdBy: uuid("created_by").references(() => users.id),
  createdAt: createdAt(),
});

export const leases = pgTable("leases", {
  id: id(),
  ref: text("ref").notNull().unique(),                 // LSE-1001
  status: text("status").notNull().default("active"),  // draft | active | ended | terminated
  supplierId: uuid("supplier_id").references(() => leaseSuppliers.id), // who we lease the car IN from
  clientId: uuid("client_id").references(() => clients.id),            // who it's assigned to (e.g. KEO)
  portalRequestId: uuid("portal_request_id").references((): AnyPgColumn => portalRequests.id), // optional link to a portal lease
  vehicleId: uuid("vehicle_id").references(() => vehicles.id),         // optional catalog link
  // Physical vehicle
  make: text("make"), model: text("model"), year: integer("year"), color: text("color"),
  plate: text("plate"),                               // number plate
  istimara: text("istimara"),                         // registration (istimara) number
  istimaraExpiry: date("istimara_expiry"),
  vin: text("vin"),
  // Assigned driver
  driverName: text("driver_name"), driverPhone: text("driver_phone"), driverIdNo: text("driver_id_no"),
  // Supplier (lease-in) terms
  supplierMonthly: money("supplier_monthly").notNull().default(0),
  termMonths: integer("term_months").notNull().default(12),
  startDate: date("start_date"),
  endDate: date("end_date"),
  supplierBillDay: integer("supplier_bill_day").notNull().default(1),   // day of month the supplier payment is due
  supplierPaidThroughMonth: integer("supplier_paid_through_month").notNull().default(0), // advances: months already paid
  // Client (sub-lease) terms
  clientMonthly: money("client_monthly").notNull().default(0),
  clientTermMonths: integer("client_term_months").notNull().default(12),
  clientBillOffsetDays: integer("client_bill_offset_days").notNull().default(30), // "client pays N days later"
  clientBilledThroughMonth: integer("client_billed_through_month").notNull().default(0),
  autoBill: boolean("auto_bill").notNull().default(true),  // ops agent raises each client month automatically when it falls due
  // Insurance on the current car, mirrored here for the list view (the authoritative copy is the current lease_vehicles row).
  insuranceCompany: text("insurance_company"), insurancePolicyNo: text("insurance_policy_no"), insuranceExpiry: date("insurance_expiry"),
  note: text("note"),
  createdBy: uuid("created_by").references(() => users.id),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("leases_status_idx").on(t.status), index("leases_client_idx").on(t.clientId), index("leases_supplier_idx").on(t.supplierId)]);

// Money we pay the lease partner — one row per payment; an advance covers several months (months > 1).
export const leasePayments = pgTable("lease_payments", {
  id: id(),
  leaseId: uuid("lease_id").notNull().references(() => leases.id, { onDelete: "cascade" }),
  months: integer("months").notNull().default(1),    // how many lease months this payment covers (rent only)
  kind: text("kind").notNull().default("rent"),       // rent | deposit | penalty | other | refund (refund = money back in)
  amount: money("amount").notNull(),
  dueDate: date("due_date"),
  paidDate: date("paid_date"),                        // null = scheduled/upcoming
  account: text("account"),                           // bank the money left (null until paid)
  reference: text("reference"),
  bankTxnId: uuid("bank_txn_id"),                     // the bank_transactions row this posted
  status: text("status").notNull().default("paid"),   // paid | scheduled | cancelled
  paidBy: uuid("paid_by").references(() => users.id),  // who physically made the payment
  groupId: uuid("group_id"),                           // ties split lines of one payment together
  recordedBy: uuid("recorded_by").references(() => users.id),
  note: text("note"),
  createdAt: createdAt(),
}, (t) => [index("lease_payments_lease_idx").on(t.leaseId), index("lease_payments_group_idx").on(t.groupId)]);

// Incidents on a leased car: tickets/fines, repairs, maintenance. Each can be included (no cost), paid to a
// vendor from a bank, and/or charged on to the client (which raises a transport booking).
export const leaseEvents = pgTable("lease_events", {
  id: id(),
  leaseId: uuid("lease_id").notNull().references(() => leases.id, { onDelete: "cascade" }),
  type: text("type").notNull(),                       // traffic_ticket | repair | maintenance | accident | toll | fine | other
  eventDate: date("event_date").notNull(),
  description: text("description").notNull(),
  ticketNo: text("ticket_no"),
  included: boolean("included").notNull().default(false), // covered by the lease — no cost to us
  supplierCost: money("supplier_cost").notNull().default(0), // what we paid a vendor/supplier
  supplierPaid: boolean("supplier_paid").notNull().default(false),
  supplierAccount: text("supplier_account"),
  supplierBankTxnId: uuid("supplier_bank_txn_id"),
  clientCharge: money("client_charge").notNull().default(0),  // what we bill the client
  clientBookingId: uuid("client_booking_id").references(() => bookings.id),
  leaseDriverId: uuid("lease_driver_id").references((): AnyPgColumn => leaseDrivers.id), // who was driving
  leaseVehicleId: uuid("lease_vehicle_id").references((): AnyPgColumn => leaseVehicles.id), // which car (original or substitute)
  status: text("status").notNull().default("open"),   // open | closed
  recordedBy: uuid("recorded_by").references(() => users.id),
  note: text("note"),
  createdAt: createdAt(),
}, (t) => [index("lease_events_lease_idx").on(t.leaseId)]);

// Drivers assigned to a lease over time. Several can be active at once (shifts); one is primary (mirrored onto the lease).
export const leaseDrivers = pgTable("lease_drivers", {
  id: id(),
  leaseId: uuid("lease_id").notNull().references(() => leases.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  phone: text("phone"),
  idNo: text("id_no"),                      // iqama / national ID
  idExpiry: date("id_expiry"),              // iqama expiry
  licenseNo: text("license_no"),
  licenseExpiry: date("license_expiry"),
  assignedFrom: date("assigned_from"),
  assignedTo: date("assigned_to"),          // null = still assigned
  isPrimary: boolean("is_primary").notNull().default(false),
  note: text("note"),
  createdBy: uuid("created_by").references(() => users.id),
  createdAt: createdAt(),
}, (t) => [index("lease_drivers_lease_idx").on(t.leaseId)]);

// Vehicles that served a lease over time. Exactly one is current (assignedTo null); a substitute or permanent
// replacement ends the previous car's period and becomes current. Each carries its own documents.
export const leaseVehicles = pgTable("lease_vehicles", {
  id: id(),
  leaseId: uuid("lease_id").notNull().references(() => leases.id, { onDelete: "cascade" }),
  role: text("role").notNull().default("primary"),   // primary | substitute | replacement
  make: text("make"), model: text("model"), year: integer("year"), color: text("color"),
  plate: text("plate"), istimara: text("istimara"), istimaraExpiry: date("istimara_expiry"), vin: text("vin"),
  insuranceCompany: text("insurance_company"), insurancePolicyNo: text("insurance_policy_no"), insuranceExpiry: date("insurance_expiry"),
  assignedFrom: date("assigned_from"),
  assignedTo: date("assigned_to"),          // null = the car currently on the road
  reason: text("reason"),                   // why it changed, e.g. "accident — original in repair"
  note: text("note"),
  createdBy: uuid("created_by").references(() => users.id),
  createdAt: createdAt(),
}, (t) => [index("lease_vehicles_lease_idx").on(t.leaseId)]);
