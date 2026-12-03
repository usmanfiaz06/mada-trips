# Ops Agent

A scheduled sweep of the whole operation. It runs daily, flags everything that needs attention into one
digest (the **Ops agent** page under Finance), and opens follow-up tasks — so nothing slips through.

**Nothing it does moves money or needs reversing.** It only reads, flags, and opens tasks.

## What it checks each run
- **Overdue payments** — issued/booked sales past their due date, still unpaid.
- **Over credit limit** — contracted clients whose balance exceeds their limit.
- **Thin / negative margins** — sales issued in the last 14 days below the target margin (or at a loss).
- **Supplier costs unpaid** — bookings whose supplier hasn't been paid (money we owe).
- **Supplier refunds due** — refunds where the supplier leg is still outstanding.
- **Imports waiting** — import-inbox items pending more than 48 hours.
- **Closes to verify** — daily closes submitted but not yet verified.

## What it does
- Writes a run record (`OPS-nnnn`) with the full digest and stats — visible on the Ops agent page.
- Opens a **"Collect payment"** task for each overdue sale that doesn't already have one, assigned to the
  sale's preparer, due today. This is **idempotent** — re-running never creates duplicates.

## How it runs
- **Daily, automatically:** Vercel Cron hits `GET /adminwork/api/ops-agent` at 04:30 UTC (07:30 Riyadh).
  The schedule lives in `platform/vercel.json` under `crons`.
- **On demand:** the **Run now** button on the Ops agent page (directors / finance).

## Setup
1. In Vercel → project → **Settings → Environment Variables**, add **`CRON_SECRET`** (any long random
   value). Vercel automatically sends it as `Authorization: Bearer <CRON_SECRET>` on cron calls, and the
   endpoint rejects anything else (so the sweep can't be triggered by outsiders).
2. Redeploy. The cron is registered from `platform/vercel.json`.
3. Confirm under Vercel → **Settings → Cron Jobs** that the job is listed, and/or click **Run now** once.

To change the cadence, edit the `schedule` (standard cron) in `platform/vercel.json`. To add more checks
or actions, extend `buildFindings` / `ensureOverdueTasks` in `src/lib/ops-agent.ts`.
