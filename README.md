# Vaishno Clinic WhatsApp AI — v2.0

AI receptionist for Vaishno Clinic, Gorakhpur with granular slot booking, concurrency handling, evening reminders, and admin controls.

## What's New in v2.0

| Feature | Status |
|---|---|
| Patient type (Naya/Purana) asked first | ✅ |
| 10-minute granular time slots | ✅ |
| Available slots shown before confirmation | ✅ |
| Concurrent booking conflict handling | ✅ |
| Timing updated to 9 AM – 1 PM (morning) | ✅ |
| Clear fallback for unrecognised messages | ✅ |
| Location: text + Google Maps link | ✅ |
| Evening 8 PM pending-patient reminder | ✅ |
| Doctor block-tomorrow via admin API | ✅ |
| Mark treated via Budibase / API | ✅ |
| Cancel appointment via Budibase / API | ✅ |

---

## Architecture

```
WhatsApp user
     │
     ▼
Meta Cloud API
     │
     ▼
metaWebhook.js  ──► intentRouter.js
                         │
              ┌──────────┼──────────────┐
              ▼          ▼              ▼
        bookingFlow  slotManager  bookingRules
              │          │              │
              └──────────┼──────────────┘
                         ▼
                  appointmentService
                         │
                         ▼
                   Google Sheets
```

---

## Booking Flow (v2)

```
Patient sends "appointment"
        │
        ▼
   [ASK_TYPE]      Patient type: Naya (₹600) / Purana (₹400)
        │
        ▼
   [ASK_NAME]      Full name
        │
        ▼
  [ASK_SESSION]    Morning (9–1 PM) or Evening (3–6 PM)
        │
        ▼
[ASK_TIME_SLOT]    Shows available 10-min slots → user picks one
        │           (slot locked immediately to prevent race conditions)
        ▼
   [CONFIRM]       Summary card with Yes / No
        │
        ▼
    [DONE]         Saved to Google Sheet, slot confirmed
```

---

## Google Sheet Structure — Columns A:J

| Col | Field | Notes |
|---|---|---|
| A | Appointment ID | APT-YYYYMMDD-XXXX |
| B | Name | Patient full name |
| C | Phone Number | Unique WhatsApp number |
| D | Date for booking | Appointment date (en-IN locale) |
| E | Slot timing | Stored as `Morning|09:30` |
| F | Patient type | Naya / Purana |
| G | Fee | 600 / 400 |
| H | Status | Pending / Treated / Cancelled |
| I | Slot booking timeline | Timestamp when booked |
| J | Notes | Free text, owner-editable |

---

## Environment Variables (.env)

```env
PORT=3000
FALLBACK_NUMBER=9305536078
OWNER_WHATSAPP_NUMBER=91XXXXXXXXXX   # Doctor's WhatsApp (with country code, no +)

META_WHATSAPP_TOKEN=...
META_PHONE_NUMBER_ID=...
META_VERIFY_TOKEN=...
META_API_VERSION=v20.0

GOOGLE_SERVICE_ACCOUNT_EMAIL=...
GOOGLE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"
GOOGLE_SHEET_ID=...
GOOGLE_SHEET_TAB_NAME=Appointments

ADMIN_SECRET=your-secret-key-here    # Keep this private
```

---

## Admin API Endpoints

All admin endpoints require `{ "secret": "<ADMIN_SECRET>" }` in the body (POST) or `?secret=` (GET).

### Block / Unblock tomorrow
```http
POST /admin/block-tomorrow
{ "secret": "...", "block": true, "message": "Doctor on leave tomorrow." }
```
Response: `{ "success": true, "blocked": true }`
Auto-resets at midnight.

### Mark appointment treated
```http
POST /admin/mark-treated
{ "secret": "...", "appointmentId": "APT-20260602-0042" }
```

### Cancel appointment
```http
POST /admin/cancel-appointment
{ "secret": "...", "appointmentId": "APT-20260602-0042" }
```

### Trigger evening reminder manually
```http
POST /admin/trigger-reminder
{ "secret": "..." }
```

### Get today's appointments (JSON)
```http
GET /admin/today?secret=...
```

### Doctor block status
```http
GET /admin/status?secret=...
```

---

## Evening Reminder System

- Runs automatically every weekday at **8:00 PM IST**
- Scans Google Sheet for today's `Pending` appointments
- Sends a WhatsApp summary to `OWNER_WHATSAPP_NUMBER`
- If all treated: sends a "all done!" message
- Can also be triggered manually via Budibase or `POST /admin/trigger-reminder`

---

## Slot System

**Morning** — 9:00 AM to 1:00 PM → **24 slots** of 10 min each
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

# Health check
curl http://localhost:3000/health

# Test reminder
curl -X POST http://localhost:3000/admin/trigger-reminder \
  -H "Content-Type: application/json" \
  -d '{"secret":"your-secret"}'
```

---

## Fallback Behaviour

If a user sends anything unrecognised:
> "Maafi chahta hoon, mujhe yeh samajh nahi aaya... Kripya neeche diye options mein se koi reply karein: 1) appointment 2) timing 3) fees 4) address 5) contact"

At each step inside booking, if the input doesn't match:
- Step-specific re-prompt with clear instructions
- "Cancel karne ke liye: cancel" always shown

---

## Slot capacity planning

| Scenario | Morning capacity | Evening capacity |
|---|---|---|
| 10-min slots | 24 patients | 18 patients |
| 15-min slots (change `slotDurationMins`) | 16 patients | 12 patients |
| 20-min slots | 12 patients | 9 patients |

To change slot duration: edit `src/config/clinic.config.js` → `slotDurationMins`.

---

## Notes for production

- Replace in-memory session store (`Map`) with Redis for multi-instance deployments
- Add HTTPS (Nginx / Caddy) in front of the Express server
- Set `NODE_ENV=production` and use PM2 for process management
- Rotate `ADMIN_SECRET` regularly
- Enable Google Sheets API quota monitoring
