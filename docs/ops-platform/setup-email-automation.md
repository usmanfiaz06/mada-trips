# Setup runbook — turn on automatic sale logging by email

**Goal:** when an agent forwards (or BCCs) a booking to a shared mailbox, it appears pre-filled in Mada
Ops → **Import inbox**, ready to confirm into a sale in one screen.

This is a complete, standalone checklist. Anyone (or an AI agent) can follow it top to bottom. It has
three parts: **(A) Vercel secret**, **(B) the shared mailbox**, **(C) the Power Automate flow**, then
**(D) test** and **(E) troubleshoot**. Expect ~20–30 minutes.

Nothing in the app needs rebuilding — the code is already deployed. This is all configuration.

---

## Prerequisites
- Admin access to the Vercel project that deploys **madatrips.sa**.
- Microsoft 365 with a mailbox you can watch, and permission to create a Power Automate flow (a standard
  M365 Business license includes it).
- 10 minutes with someone who can send a test email.

---

## A. Set the webhook secret in Vercel

The webhook rejects everything until this secret is set. It's the shared password between Outlook and
the app.

1. **Generate a strong secret.** On any machine with a terminal:
   ```
   openssl rand -hex 24
   ```
   Copy the output (48 characters). If you have no terminal, use any password generator, 30+ random
   characters, letters and digits only. **Keep it private** — treat it like a password.

2. **Add it to Vercel.**
   - Go to **vercel.com** → the **mada-trips** project → **Settings** → **Environment Variables**.
   - **Add New:**
     - **Key:** `INBOUND_EMAIL_SECRET`
     - **Value:** the secret from step 1
     - **Environments:** tick **Production** (also Preview/Development if you want to test there).
   - **Save.**

3. **Redeploy** so the new variable takes effect:
   - **Deployments** tab → the latest production deployment → **⋯** menu → **Redeploy**.
   - Wait for it to finish (green).

4. **Confirm it's live.** In a terminal:
   ```
   curl -s https://www.madatrips.sa/adminwork/api/inbound-email
   ```
   Expect: `{"ok":true,"service":"mada import webhook"}` (that's the health check; it's always open).

   The endpoint to send bookings to is:
   ```
   https://www.madatrips.sa/adminwork/api/inbound-email
   ```

---

## B. The shared mailbox

Pick the address agents will forward bookings to. Two options:

- **Simplest:** a dedicated mailbox like `bookings@madatrips.sa` (a shared mailbox or a normal one).
- **Or a folder:** agents forward to an existing mailbox and a rule files them into a `Bookings` folder;
  the flow then watches that folder.

Whichever you choose, note the **mailbox address** and (if used) the **folder name** — the flow needs them.

Tell the agents: *forward the supplier's confirmation (with the e-ticket PDF attached) to this address,
and add one line like* `from Akbar Travel purchased at SAR 1070 for KEO sold at 1123`.

---

## C. Build the Power Automate flow

1. Go to **make.powerautomate.com** → sign in with the M365 account that has the mailbox.
2. **Create** → **Automated cloud flow**.
   - **Flow name:** `Mada — forward bookings to Import inbox`
   - **Trigger:** search **Office 365 Outlook** → choose **When a new email arrives (V3)** → **Create**.
3. **Configure the trigger:**
   - **Folder:** the mailbox/folder from part B (e.g. `Inbox` or `Bookings`).
   - Click **Show advanced options**:
     - **Include Attachments:** **Yes**  ← important, this is how the e-ticket PDF comes through.
     - **Only with Attachments:** leave **No** (notes without a PDF should still come in).
4. **+ New step** → search **HTTP** → choose the **HTTP** action.
   > If **HTTP** is marked Premium and you don't have it, use the connector **"HTTP with Microsoft Entra
   > ID (preauthorized)"** is *not* needed here — instead you can use a free alternative: add the
   > **"Webhook"**/**"HTTP Request"** action from a free connector, or ask IT to enable the standard HTTP
   > action (it's inexpensive and the simplest). The field names below are the same.
5. **Configure the HTTP action:**
   - **Method:** `POST`
   - **URI:**
     ```
     https://www.madatrips.sa/adminwork/api/inbound-email
     ```
   - **Headers** (add two rows):
     | Key | Value |
     |-----|-------|
     | `Content-Type` | `application/json` |
     | `x-mada-secret` | *(paste the secret from part A)* |
   - **Body:** click in the body field and paste this, using the **dynamic content** picker to insert the
     bracketed values (or paste the expressions directly):
     ```json
     {
       "from": "@{triggerOutputs()?['body/from']}",
       "subject": "@{triggerOutputs()?['body/subject']}",
       "body": "@{triggerOutputs()?['body/body']}",
       "attachments": @{triggerOutputs()?['body/attachments']}
     }
     ```
     Notes:
     - `from` gives us the sender → the booking is credited to that agent automatically.
     - `body` is the full email (HTML is fine — the app strips the tags). If you prefer the short preview,
       use `body/bodyPreview` instead.
     - `attachments` must **not** be in quotes (it's a list, not text).
6. **Save.**

---

## D. Test end to end

1. From any mailbox, send an email **to the shared address** with:
   - **Subject:** `test booking`
   - **Body:** `from Akbar Travel purchased at SAR 1070 for KEO sold at 1123`
   - **Attach** a real e-ticket PDF if you have one (optional for the test).
2. Within a minute, open Mada Ops → **Import inbox**. A new card should appear:
   - credited to the **sender** (if their email matches a team member),
   - **cost 1070 / sell 1123**, client **KEO** matched,
   - if a PDF was attached: **PNR, ticket number and route** filled in.
3. Open it, check the figures, **Confirm & create sale**. Done — the sale is logged.

If it appears: **you're live.** Tell the agents the address and the one-line note format.

---

## E. Troubleshoot

| Symptom | Cause / fix |
|---|---|
| Flow runs but the app returns **401** | Secret mismatch. The `x-mada-secret` header in the flow must exactly equal `INBOUND_EMAIL_SECRET` in Vercel. Re-copy; no spaces. |
| Flow runs, app returns **200**, but nothing in the inbox | The email had no usable content (no PDF, no note, empty subject). Add a note line or a PDF. |
| App returns **422 "nothing to import"** | Same as above — the message was effectively empty. |
| Nothing happens at all | Check the flow's **Run history** in Power Automate. If the trigger didn't fire, confirm the folder is right and "Include Attachments" is Yes. |
| **health check** `curl …/inbound-email` fails | The deploy didn't pick up the variable, or the domain is wrong. Redeploy (part A step 3). |
| Booking not credited to the agent | The sender's email didn't match a user. Either add/align their email in **Team**, or the confirmer just picks **Sold by** manually. |
| Price read wrong | Check the note wording. Clear patterns: `purchased at X`, `sold at Y`, `COST X SELL Y`, `C<X> S<Y>`. Numbers can have `SAR`/commas. |

**Security notes**
- The secret is the only thing protecting the endpoint — keep it out of email bodies and screenshots. To
  rotate it: set a new value in Vercel, redeploy, update the flow's header.
- The webhook only *creates drafts*. It can never book a sale on its own — a person always confirms.
- Send the secret three ways if needed: header `x-mada-secret`, or `Authorization: Bearer <secret>`, or
  `?key=<secret>` on the URL. The header is cleanest.
