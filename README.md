# Vaishno Clinic WhatsApp AI — v2.0

AI receptionist for Ansh's Clinic, Gorakhpur with granular slot booking, concurrency handling, evening reminders, and admin controls.
AI receptionist for Ansh's Clinic, Gorakhpur — WhatsApp booking bot with granular slot booking, concurrency-safe locking, evening reminders, and admin controls, backed by Google Sheets.

##Click on the link to use: 

<a href="https://wa.me/915514001532?text=Hi">https://wa.me/915514001532?text=Hi</>

## What's New in v2.0

| Feature | Status |
|---|---|
| Patient type (Naya/Purana) asked first | ✅ |
| 10-minute granular time slots | ✅ |
| Available slots shown before confirmation | ✅ |
| Concurrent booking conflict handling | ✅ |
| Timing updated to 9 AM – 1 PM (morning) | ✅ |
| Concurrent booking conflict handling (optimistic lock) | ✅ |
| Timing: Morning 9 AM–1 PM, Evening 3–6 PM | ✅ |
| Clear fallback for unrecognised messages | ✅ |
| Location: text + Google Maps link | ✅ |
| Evening 8 PM pending-patient reminder | ✅ |
| Doctor block-tomorrow via admin API | ✅ |
| Mark treated via Budibase / API | ✅ |
| Cancel appointment via Budibase / API | ✅ |
| Doctor block-tomorrow via admin API (today's bookings unaffected) | ✅ |
| Mark treated / cancel via Budibase or API (both Appointments & Upcoming tabs) | ✅ |
| Automatic "Appointments" / "Upcoming" / "Archive" tab creation | ✅ |
| Colored dropdown validation on Patient type & Status columns | ✅ |
| Tab-aware slot availability (no double-booking of tomorrow's slots) | ✅ |
| Session-lock auto-release on abandoned bookings | ✅ |

---

@@ -41,11 +43,41 @@ metaWebhook.js  ──► intentRouter.js
                         │
                         ▼
                   Google Sheets
                (Appointments / Upcoming / Archive)
```

---

## Booking Flow (v2)
## Project structure

```
src/
  server.js
  config/
    clinic.config.js
  whatsapp/
    metaWebhook.js
    metaSender.js
    bookingFlow.js
    intentRouter.js
  appointments/
    bookingRules.js
    slotManager.js
  sheets/
    appointmentService.js
    sheetsClient.js
  reminders/
    cleanupOldAppointments.js
    eveningReminder.js
package.json
package-lock.json
.env.example
.gitignore
```

---

## Booking Flow

```
Patient sends "appointment"
@@ -69,76 +101,145 @@ Patient sends "appointment"
    [DONE]         Saved to Google Sheet, slot confirmed
```

Bookings made **before 12 noon** go to today's date (`Appointments` tab, if slots exist); bookings made **after 12 noon** go to tomorrow (`Upcoming` tab). Every night at midnight, `Upcoming` rows are migrated into `Appointments`.

---

## Google Sheet Structure — Columns A:J

Applies to all three tabs (`Appointments`, `Upcoming`, `Archive`):

| Col | Field | Notes |
|---|---|---|
| A | Appointment ID | APT-YYYYMMDD-XXXX |
| A | Appointment ID | `APT-YYYYMMDD-XXXX` |
| B | Name | Patient full name |
| C | Phone Number | Unique WhatsApp number |
| C | Phone Number | WhatsApp number |
| D | Date for booking | Appointment date (en-IN locale) |
| E | Slot timing | Stored as `Morning|09:30` |
| F | Patient type | Naya / Purana |
| E | Slot timing | Stored as `Morning\|09:30` |
| F | Patient type | Dropdown: `Naya` / `Purana` |
| G | Fee | 600 / 400 |
| H | Status | Pending / Treated / Cancelled |
| H | Status | Dropdown: `Pending` / `Treated` / `Cancelled` |
| I | Slot booking timeline | Timestamp when booked |
| J | Notes | Free text, owner-editable |

Columns **F** and **H** render as colored dropdown chips in the Sheets UI — set up automatically for any tab the bot creates, and retrofittable onto an existing sheet (see [Admin API](#admin-api-endpoints)).

---

## Environment Variables (.env)

```env
PORT=3000
FALLBACK_NUMBER=9305536078
OWNER_WHATSAPP_NUMBER=91XXXXXXXXXX   # Doctor's WhatsApp (with country code, no +)
NODE_ENV=production

META_WHATSAPP_TOKEN=...
META_PHONE_NUMBER_ID=...
META_VERIFY_TOKEN=...
META_API_VERSION=v20.0

GOOGLE_SHEET_ID=...
GOOGLE_SERVICE_ACCOUNT_EMAIL=...
GOOGLE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"
GOOGLE_SHEET_ID=...
GOOGLE_SHEET_TAB_NAME=Appointments

FALLBACK_NUMBER=9305536078
OWNER_WHATSAPP_NUMBER=91XXXXXXXXXX   # Doctor's WhatsApp, country code + number, NO plus sign

ADMIN_SECRET=your-secret-key-here    # Keep this private
CLEANUP_HOUR=3                       # 0-23 IST, daily archive/purge run time
```

**Notes:**
- `OWNER_WHATSAPP_NUMBER` must be digits only (`9175210XXXXX`), no leading `+` — Meta's Graph API rejects a `+`-prefixed `to` field.
- `PORT` is only used for local development. On Render (or any PaaS), leave it unset — the platform injects its own and the app already falls back to it via `process.env.PORT || 3000`.
- There is no `SERVER_URL` variable — nothing in the codebase reads it. It's only needed if you're wiring up a tunnel (e.g. Cloudflare/ngrok) for local testing, and isn't required once deployed behind a stable host like Render.

---

## Local Development

```bash
npm install
cp .env.example .env
# fill in .env with your credentials
npm run dev          # nodemon, auto-restart
# or
npm start             # plain node
```

Health check: `curl http://localhost:3000/health`

For local WhatsApp webhook testing you'll need a tunnel (Cloudflare Tunnel, ngrok, etc.) pointing at your local port, since Meta requires a public HTTPS callback URL.

---

## Deploying to Render

1. **Push to GitHub** — make sure `.gitignore` excludes `.env` and `node_modules/`.
2. **Google Sheet setup** — enable the Google Sheets API, create a service account + JSON key, create your sheet, and share it with the service account's `client_email` (Editor access). Copy the sheet ID from its URL.
3. **Create the Render Web Service** — connect your repo, set:
   - Build Command: `npm install`
   - Start Command: `npm start`
4. **Set environment variables** on Render — every key from the `.env` block above, **except `PORT`**.
5. **Deploy**, then check `/health` on your Render URL.
6. **Initialize the sheet:**
   ```bash
   curl "https://<your-app>.onrender.com/admin/setup?secret=<ADMIN_SECRET>"
   curl "https://<your-app>.onrender.com/admin/setup-dropdowns?secret=<ADMIN_SECRET>"
   ```
7. **Point Meta's webhook** (WhatsApp → Configuration → Webhook) at:
   ```
   https://<your-app>.onrender.com/whatsapp/webhook
   ```
   Verify token must match `META_VERIFY_TOKEN`.
8. Send a test WhatsApp message to confirm the bot responds, then decommission any tunnel you were using for local testing.

> ⚠️ **Render free tier sleeps after ~15 minutes idle**, which kills the in-process timers for the evening reminder, midnight tab migration, and daily archive/purge. Use a paid Starter instance, or an external pinger (UptimeRobot / cron-job.org) hitting `/health` every 5–10 minutes as a stopgap.

---

## Admin API Endpoints

All admin endpoints require `{ "secret": "<ADMIN_SECRET>" }` in the body (POST) or `?secret=` (GET).

### Block / Unblock tomorrow
### Setup / initialize tabs
```http
GET /admin/setup?secret=...
```
Ensures `Appointments`, `Upcoming`, and `Archive` tabs all exist. Safe to call repeatedly.

### Apply dropdown validation to existing tabs
```http
GET /admin/setup-dropdowns?secret=...
```
Retrofits the Patient-type / Status colored-dropdown validation onto tabs that predate this feature. New tabs get it automatically via `/admin/setup`.

### Block / unblock tomorrow
```http
POST /admin/block-tomorrow
{ "secret": "...", "block": true, "message": "Doctor on leave tomorrow." }
```
Response: `{ "success": true, "blocked": true }`
Auto-resets at midnight.
Only affects **tomorrow's** bookings — today's bookings remain open regardless. Auto-resets at midnight.

### Mark appointment treated
```http
POST /admin/mark-treated
{ "secret": "...", "appointmentId": "APT-20260602-0042" }
```
Checks both `Appointments` and `Upcoming` tabs.

### Cancel appointment
```http
POST /admin/cancel-appointment
{ "secret": "...", "appointmentId": "APT-20260602-0042" }
```
Checks both `Appointments` and `Upcoming` tabs. A cancelled slot's phone number is no longer blocked from rebooking the same date.

### Trigger evening reminder manually
```http
POST /admin/trigger-reminder
{ "secret": "..." }
```
Sends the pending-patient WhatsApp summary to `OWNER_WHATSAPP_NUMBER` immediately.

### Get today's appointments (JSON)
```http
@@ -150,14 +251,19 @@ GET /admin/today?secret=...
GET /admin/status?secret=...
```

### Diagnostic — list all tabs
```http
GET /admin/debug/tabs?secret=...
```

---

## Evening Reminder System

- Runs automatically every weekday at **8:00 PM IST**
- Scans Google Sheet for today's `Pending` appointments
- Scans the `Appointments` tab for today's `Pending` appointments
- Sends a WhatsApp summary to `OWNER_WHATSAPP_NUMBER`
- If all treated: sends a "all done!" message
- If everyone's treated: sends an "all done" message instead
- Can also be triggered manually via Budibase or `POST /admin/trigger-reminder`

---
@@ -168,112 +274,38 @@ GET /admin/status?secret=...
**Evening** — 3:00 PM to 6:00 PM → **18 slots** of 10 min each

Concurrency:
- When user selects a slot, it is **immediately locked** in memory
- If two users pick the same slot simultaneously, the second gets "slot already taken" and sees updated list
- Lock is confirmed after successful Google Sheet write
- Lock is released if user cancels or session expires

---

## Budibase Dashboard Setup (Free Tier)

### Step 1 — Connect Google Sheets
1. Budibase → Data → Add data source → Google Sheets
2. Connect the same Google Sheet (share with Budibase service account email)
3. Select the `Appointments` tab

### Step 2 — Build the main table screen
- Create a new screen: "Today's Appointments"
- Add a Table component bound to your sheet data
- Filter: `Date = TODAY()` (use Budibase formula: `{{ date.today() }}`)
- Display columns: Time Slot, Session, Name, Phone, Type, Fee, Status, Booked At

### Step 3 — Mark as Treated button
- Add a Button column to the table
- Button text: "Mark Treated"
- On click → HTTP request:
  - Method: POST
  - URL: `https://your-server.com/admin/mark-treated`
  - Body: `{ "secret": "{{YOUR_ADMIN_SECRET}}", "appointmentId": "{{row.id}}" }`

### Step 4 — Cancel button
- Same as above but URL: `/admin/cancel-appointment`

### Step 5 — Block Tomorrow button (top of page)
- Add a Button component
- On click → HTTP request:
  - POST `/admin/block-tomorrow`
  - Body: `{ "secret": "...", "block": true, "message": "Doctor unavailable." }`

### Step 6 — Trigger Reminder button
- POST `/admin/trigger-reminder`
- Body: `{ "secret": "..." }`

### Step 7 — Metrics cards
Add 4 Stats components:
- Total: `COUNT(Appointments where Date = today)`
- Pending: `COUNT where Status = Pending`
- Treated: `COUNT where Status = Treated`
- Revenue: `SUM(Fee) where Status = Treated AND Date = today`

### Step 8 — Filters
- Session filter: Morning / Evening buttons → filter table
- Status filter: Pending / Treated / All
- Search: Name / Phone
- When a user selects a slot, it's **immediately locked** in memory
- If two users pick the same slot simultaneously, the second gets "slot already taken" and sees the updated list
- The lock is confirmed after a successful Google Sheet write
- The lock is released if the user cancels, or if their session expires (checked both on next interaction and on a background 5-minute sweep, so an abandoned booking never leaves a slot permanently stuck)
- Availability checks read from the correct tab for the date being booked (`Appointments` for today, `Upcoming` for tomorrow) so tomorrow's confirmed bookings are never missed

---

## Quick Start

```bash
# Install
npm install

# Configure
cp .env.example .env
# Edit .env with your credentials

# Start
npm start
## Booking date rules

# Health check
curl http://localhost:3000/health

# Test reminder
curl -X POST http://localhost:3000/admin/trigger-reminder \
  -H "Content-Type: application/json" \
  -d '{"secret":"your-secret"}'
```
- **Before 12 noon:** today is offered first (if the clinic is open today); tomorrow is also offered unless it's a weekend or the doctor has blocked it.
- **After 12 noon:** only tomorrow is offered — fails with a clear message if tomorrow is a weekend or doctor-blocked.
- **Weekends:** clinic is closed both Saturday and Sunday. Messaging on either day returns the closed message.
- A doctor block on **tomorrow** never affects **today's** availability.

---

## Fallback Behaviour

If a user sends anything unrecognised:
Unrecognised message anywhere outside a booking flow:
> "Maafi chahta hoon, mujhe yeh samajh nahi aaya... Kripya neeche diye options mein se koi reply karein: 1) appointment 2) timing 3) fees 4) address 5) contact"

At each step inside booking, if the input doesn't match:
- Step-specific re-prompt with clear instructions
- "Cancel karne ke liye: cancel" always shown
Inside the booking flow, any unrecognised input at a step clears the session and restarts from the main menu, with a short apology message. Type `cancel` at any point to exit a booking in progress.

---

## Slot capacity planning

| Scenario | Morning capacity | Evening capacity |
|---|---|---|
| 10-min slots | 24 patients | 18 patients |
| 15-min slots (change `slotDurationMins`) | 16 patients | 12 patients |
| 10-min slots (default) | 24 patients | 18 patients |
| 15-min slots | 16 patients | 12 patients |
| 20-min slots | 12 patients | 9 patients |

To change slot duration: edit `src/config/clinic.config.js` → `slotDurationMins`.

---

## Notes for production

- Replace in-memory session store (`Map`) with Redis for multi-instance deployments
- Add HTTPS (Nginx / Caddy) in front of the Express server
- Set `NODE_ENV=production` and use PM2 for process management
- Rotate `ADMIN_SECRET` regularly
- Enable Google Sheets API quota monitoring