# Automatic sale logging — the Import inbox

Agents book on Amadeus, iTrip, TBO and the B2B portals (Akbar Travel, etc.). Re-typing every
booking into Mada Ops is the slow, error-prone step. The **Import inbox** removes it: a booking
arrives, lands here pre-filled, and an agent confirms it in one screen — the sale, the payment and
the supplier cost are all recorded in one go.

Nothing is ever booked automatically. Every import is a **draft** until a human confirms it, so a
stray email can never create money movements on its own.

## The one thing we can't read: the selling price

A supplier's confirmation shows the **net cost**, never what we charge the customer. So the agent
adds a short note (plain language — not a rigid code) and we read the rest:

```
from Akbar Travel purchased at SAR 1070 for KEO sold at 1123
```

All of these are understood (case-insensitive):
- **Net cost:** `COST / BUY / NET / purchased at / bought at / from <supplier> at …`
- **Selling price:** `SELL / SELLING / PRICE / SP / sold at / sold for …`
- **Supplier:** `from <name>` / `supplier: <name>` — mapped to a known B2B portal (Akbar Travel, TBO,
  iTrip, …); if it's one of our portals, the supplier cost defaults to being drawn on that portal.
- **Client:** `CLIENT / for / customer <name>` — matched to an existing client automatically.
- Compact form still works: `C1070 S1123`.

Anything missing is just left blank on the draft and filled in on the confirm screen. The agent
always reviews before confirming, so the note is a convenience, not a requirement.

### Zero-touch: auto-confirm clean bookings

Turn on **Auto-confirm clean imports** (Finance → Ops agent) and a booking that arrives with a **matched
client, a sane non-negative margin, a known sender, and no duplicate PNR** becomes a sale **automatically,
with no clicks** — the moment it's received. Anything that doesn't meet all four tests still waits for
review. Auto-confirmed sales book **on credit with the supplier left unpaid**, so no money moves without a
human: collection and supplier payment are recorded as usual afterwards (and the Ops agent flags them).
It's off by default; a director turns it on.

## What we read from the attachment

We **parse** each PDF to find the e-ticket (ignoring invoices, logos and signatures) and pull out the
**PNR, ticket numbers, passengers, route and travel date**. For familiar airline/Amadeus e-tickets the
full itinerary is read; for other layouts we still sniff out the PNR, ticket number and route (validated
against real IATA codes) so the confirm screen is pre-filled rather than blank.

## Three ways a booking gets into the inbox

1. **Forward or BCC to the shared mailbox** (the automated path — see below). Attach the e-ticket
   PDF and/or put the code in the body.
2. **Paste it by hand** on the Import inbox page (right-hand "Capture a booking" panel).
3. **Attach the e-ticket PDF** on that same panel — we read the PNR, passengers and route from it.

## What we read from the PDF

When an airline e-ticket / itinerary PDF is attached we extract the **PNR, ticket numbers,
passengers and each flight leg** (same parser used by Tickets & receipts). The route and travel date
are pre-filled from the first leg. The customer still only needs the `SELL`/`COST` code.

---

## Setting up the automated mailbox (Microsoft Outlook + Power Automate)

We use Outlook, so the shared mailbox is wired to the webhook with a free Power Automate flow. One-time setup:

### 1. Set the webhook secret

In the Vercel project (and your local `.env`), set a long random value:

```
INBOUND_EMAIL_SECRET=<a long random string>
```

Generate one with `openssl rand -hex 24`. If this is unset, the webhook rejects everything — that's
intentional.

The endpoint is:

```
POST https://www.madatrips.sa/adminwork/api/inbound-email
```

### 2. Create the Power Automate flow

1. Go to **make.powerautomate.com** → **Create** → **Automated cloud flow**.
2. Trigger: **Office 365 Outlook → When a new email arrives (V3)**.
   - Folder: the shared mailbox / folder agents forward to (e.g. `bookings@madatrips.sa`).
   - (Optional) **Include Attachments: Yes** so e-ticket PDFs come through.
3. Add an action: **HTTP** (Premium) *or* **"Post to a webhook"** if you prefer a no-premium option.
   - **Method:** `POST`
   - **URI:** `https://www.madatrips.sa/adminwork/api/inbound-email`
   - **Headers:**
     - `Content-Type: application/json`
     - `x-mada-secret: <the same INBOUND_EMAIL_SECRET value>`
   - **Body:**
     ```json
     {
       "from": "@{triggerOutputs()?['body/from']}",
       "subject": "@{triggerOutputs()?['body/subject']}",
       "body": "@{triggerOutputs()?['body/bodyPreview']}",
       "attachments": @{triggerOutputs()?['body/attachments']}
     }
     ```
     Use `body/body` instead of `body/bodyPreview` if you want the full email text (it's HTML; we
     strip the tags automatically).
4. Save. Send a test email to the mailbox with `COST 100 SELL 150 CLIENT KEO` in the body and check
   it appears in the Import inbox.

### Payload reference

The webhook matches field names loosely, so most no-code tools work without fiddling. It accepts:

```json
{
  "from": "agent@madatrips.sa",
  "subject": "EK booking RUH-DXB",
  "body": "…plain text or HTML… COST 1800 SELL 2200 CLIENT KEO",
  "attachments": [
    { "name": "eticket.pdf", "contentType": "application/pdf", "contentBytes": "<base64>" }
  ]
}
```

- Authentication: send the secret as the `x-mada-secret` header, an `Authorization: Bearer <secret>`
  header, or a `?key=<secret>` query parameter. Wrong/missing secret → `401`.
- **Attachments:** every PDF is considered, inline images (logos, signatures) are skipped, and the
  **e-ticket is picked by parsing** each one — the PDF that reads as a real itinerary wins, with the
  filename only breaking ties. Non-PDFs are ignored.
- **Sender:** the "from" name and address are kept, and the booking is **credited to the agent** whose
  user account matches the sender (exact email, then exact display name). An unrecognised sender leaves
  sold-by for the confirmer to set. So multiple agents can all forward to the same mailbox.
- Response: `{ "ok": true, "ref": "IMP-1001", "id": "…" }`.

### Zapier / Make / Gmail alternative

Any tool that can POST JSON works the same way — point it at the URL, send the `x-mada-secret`
header, and map the sender, subject, body and attachments into the payload above.
