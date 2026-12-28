import "server-only";
import { db, schema, type Tx } from "@/db";

// Every governance number lives here so partners can change it without a code release.
export const DEFAULT_SETTINGS = {
  creditDualLimit: 2_000_000,       // SAR 20,000: up to this, any 2 directors approve; above, all directors
  expenseDualLimit: 2_000_000,      // expenses above this need 2 verifiers
  repaymentPctBps: 3000,            // Priority 3: 30% of what is left after the IATA reserve goes to partner repayments
  iataBuffer: 2_000_000,            // SAR 20,000 safety buffer on top of upcoming BSP debits
  iataReserveHeld: 0,               // reserve currently set aside (updated by each approved settlement)
  targetMarginBps: 800,             // 8%: margins below this show amber in the POS
  closeHour: 22,                    // 10:00 PM Riyadh
  cutoffDay: 25,
  bspPaymentDays: 14,               // IATA BSP: standard days from a 15-day closing to the payment due date
  bspGraceDays: 1,                  // one grace day the partners may use before a BSP payment counts as overdue
  cashMoveLimit: 2_000_000,         // SAR 20,000: a bank deposit/withdrawal/transfer under this needs 1 director, at or above it all directors
  refundApprovals: 1,
  saleEditMarginLimit: 500_00,      // SAR 500: a manager may correct an issued sale outright if it moves the margin by less than this; a bigger change needs a director's approval
  supplierRefundDays: 7,            // a pending supplier refund gets a follow-up reminder this many days out
  autoConfirmImports: 0,            // 1 = the ops agent auto-confirms a clean import (matched client, sane margin, known sender, no duplicate PNR) into a sale with no human click; 0 = every import waits for review
  autoBillLeases: 0,                // 1 = the ops agent raises each vehicle-lease client month as a sale automatically when it falls due; 0 = months are billed by hand
};
export type Settings = typeof DEFAULT_SETTINGS;

export async function getSettings(tx: Tx | typeof db = db): Promise<Settings> {
  const rows = await tx.select().from(schema.settings);
  const s = { ...DEFAULT_SETTINGS } as Record<string, unknown>;
  for (const r of rows) if (r.key in s) s[r.key] = r.value;
  return s as Settings;
}

export async function setSetting(tx: Tx, key: keyof Settings, value: number, userId: string) {
  await tx.insert(schema.settings).values({ key, value, updatedBy: userId })
    .onConflictDoUpdate({ target: schema.settings.key, set: { value, updatedBy: userId, updatedAt: new Date() } });
}
