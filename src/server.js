require('dotenv').config();

const express = require('express');
const bodyParser = require('body-parser');
const path = require('path');

const metaWebhook = require('./whatsapp/metaWebhook');
const { setDoctorUnavailable, isDoctorUnavailableTomorrow } = require('./appointments/bookingRules');
const { AppointmentService } = require('./sheets/appointmentService');
const { archiveOldAppointments, purgeOldArchivedAppointments } = require('./reminders/cleanupOldAppointments');
// Start the cleanup scheduler (archives >3-day rows daily, purges >30-day archived rows)
require('./reminders/cleanupOldAppointments');
const { sendEveningReminder } = require('./reminders/eveningReminder');
// Start the evening reminder scheduler (8 PM IST, Mon-Fri)
require('./reminders/eveningReminder');
const { invalidateCache } = require('./appointments/slotManager');

const app = express();
const PORT = process.env.PORT || 3000;

// app.use(bodyParser.json());
// app.use(bodyParser.urlencoded({ extended: true }));

// app.use(bodyParser.json());
// app.use(bodyParser.urlencoded({ extended: true }));

// app.use((req, res, next) => {
//     console.log("REQUEST:", req.method, req.originalUrl);
//     next();
// });

// ─── WhatsApp webhook ─────────────────────────────────────────
app.use('/whatsapp', metaWebhook);

// ─── Admin: Setup / Initialize tabs ─────────────────────────
/**
 * GET /admin/setup?secret=...
 * Ensures both "Appointments" and "Upcoming" tabs exist in Google Sheet.
 * Safe to call multiple times (idempotent).
 */
app.get('/admin/setup', async (req, res) => {
  if (req.query.secret !== process.env.ADMIN_SECRET) {
    return res.status(403).json({ error: 'Unauthorized' });
  }

  try {
    const result = await AppointmentService.ensureTabs();
    return res.json({
      success: true,
      message: 'Tabs initialized. Both "Appointments" and "Upcoming" tabs now exist in Google Sheet.',
      result,
    });
  } catch (err) {
    return res.status(500).json({
      success: false,
      error: err.message,
    });
  }
});

// ─── Admin: Apply dropdown validation to existing tabs ────────
/**
 * GET /admin/setup-dropdowns?secret=...
 * Retrofits the Patient-type (Naya/Purana) and Status
 * (Pending/Treated/Cancelled) dropdown validation onto tabs that already
 * existed before this feature was added. New tabs get it automatically
 * via ensureTabs(), so you only need to run this once for old sheets.
 */
app.get('/admin/setup-dropdowns', async (req, res) => {
  if (req.query.secret !== process.env.ADMIN_SECRET) {
    return res.status(403).json({ error: 'Unauthorized' });
  }

  try {
    const result = await AppointmentService.applyDropdownValidationToAllTabs();
    return res.json({ success: true, result });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// ─── Admin: Diagnostic - List all tabs ──────────────────────
/**
 * GET /admin/debug/tabs?secret=...
 * Shows what tabs actually exist in the Google Sheet.
 */
app.get('/admin/debug/tabs', async (req, res) => {
  if (req.query.secret !== process.env.ADMIN_SECRET) {
    return res.status(403).json({ error: 'Unauthorized' });
  }

  try {
    const sheets = await AppointmentService._getSheets();
    const spreadsheetId = require('./sheets/sheetsClient').getSheetId();
    
    const meta = await sheets.spreadsheets.get({
      spreadsheetId,
      fields: 'sheets.properties'
    });

    const tabs = (meta.data.sheets || []).map(s => ({
      title: s.properties?.title,
      id: s.properties?.sheetId,
      index: s.properties?.index,
    }));

    return res.json({
      spreadsheetId,
      sheetName: 'Appointments',
      tabsFound: tabs.length,
      tabs,
      sheetsUrl: `https://docs.google.com/spreadsheets/d/${spreadsheetId}`,
    });
  } catch (err) {
    return res.status(500).json({
      success: false,
      error: err.message,
    });
  }
});

// ─── Health check ─────────────────────────────────────────────
app.get('/health', (req, res) =>
  res.json({
    status: 'ok',
    clinic: "Ansh's Clinic",
    version: '2.0',
    doctorBlockedTomorrow: isDoctorUnavailableTomorrow(),
    timestamp: new Date().toISOString(),
  })
);

// ─── Admin: Block tomorrow's appointments ─────────────────────
/**
 * POST /admin/block-tomorrow
 * Body: { secret: "...", block: true|false, message?: "custom msg" }
 * Budibase can call this via HTTP action button.
 */
app.post('/admin/block-tomorrow', (req, res) => {
  const { secret, block, message } = req.body;

  if (secret !== process.env.ADMIN_SECRET) {
    return res.status(403).json({ error: 'Unauthorized' });
  }

  setDoctorUnavailable(!!block, message || null);

  console.log(`[Admin] Doctor unavailable tomorrow: ${block}`);
  return res.json({
    success: true,
    blocked: !!block,
    message: block
      ? 'Tomorrow appointments are now BLOCKED. New booking requests will be rejected.'
      : 'Tomorrow appointments are now OPEN.',
  });
});

// ─── Admin: Mark appointment as treated ──────────────────────
/**
 * POST /admin/mark-treated
 * Body: { secret: "...", appointmentId: "APT-..." }
 */
app.post('/admin/mark-treated', async (req, res) => {
  const { secret, appointmentId } = req.body;

  if (secret !== process.env.ADMIN_SECRET) {
    return res.status(403).json({ error: 'Unauthorized' });
  }

  if (!appointmentId) {
    return res.status(400).json({ error: 'appointmentId required' });
  }

  const ok = await AppointmentService.markTreated(appointmentId);
  invalidateCache(); // refresh slot availability
  return res.json({ success: ok, appointmentId });
});

// ─── Admin: Cancel an appointment ────────────────────────────
/**
 * POST /admin/cancel-appointment
 * Body: { secret: "...", appointmentId: "APT-..." }
 */
app.post('/admin/cancel-appointment', async (req, res) => {
  const { secret, appointmentId } = req.body;

  if (secret !== process.env.ADMIN_SECRET) {
    return res.status(403).json({ error: 'Unauthorized' });
  }

  if (!appointmentId) {
    return res.status(400).json({ error: 'appointmentId required' });
  }

  const ok = await AppointmentService.cancelAppointment(appointmentId);
  invalidateCache();
  return res.json({ success: ok, appointmentId });
});

// ─── Admin: Today's appointments ──────────────────────────────
/**
 * GET /admin/today?secret=...
 */
app.get('/admin/today', async (req, res) => {
  if (req.query.secret !== process.env.ADMIN_SECRET) {
    return res.status(403).json({ error: 'Unauthorized' });
  }

  const today = new Date().toLocaleDateString('en-IN');
  const rows = await AppointmentService.getAppointmentsForDate(today);

  const appointments = rows
    .map(row => AppointmentService.toAppointmentObject(row))
    .filter(Boolean);

  return res.json({ date: today, count: appointments.length, appointments });
});

// ─── Admin: Trigger evening reminder manually ────────────────
/**
 * POST /admin/trigger-reminder
 * Body: { secret: "..." }
 * Sends the pending-patient summary to OWNER_WHATSAPP_NUMBER right now.
 */
app.post('/admin/trigger-reminder', async (req, res) => {
  const { secret } = req.body;

  if (secret !== process.env.ADMIN_SECRET) {
    return res.status(403).json({ error: 'Unauthorized' });
  }

  const result = await sendEveningReminder();
  return res.json({ success: !!result.sent, ...result });
});

// ─── Admin: Doctor status toggle ─────────────────────────────
/**
 * GET /admin/status?secret=...
 */
app.get('/admin/status', (req, res) => {
  if (req.query.secret !== process.env.ADMIN_SECRET) {
    return res.status(403).json({ error: 'Unauthorized' });
  }
  return res.json({ doctorBlockedTomorrow: isDoctorUnavailableTomorrow() });
});

// ─── Start ────────────────────────────────────────────────────
function startServer(port = PORT) {
  console.log('[Server] Starting initialization...');

  // Previously ensureHeaders/ensureTabs and the archive/purge chain all
  // fired in parallel without awaiting each other. On a brand-new sheet
  // the archive job could run (and read/create tabs) before ensureTabs()
  // had finished creating "Appointments"/"Upcoming", causing noisy warnings
  // and an unreliable first-boot state. Now everything is sequenced.
  (async () => {
    try {
      // Initialize headers for main tab (harmless no-op if tab doesn't exist yet)
      await AppointmentService.ensureHeaders();

      // Initialize/ensure all three tabs exist in Google Sheet
      await AppointmentService.ensureTabs();
      console.log('✅ Tabs verified/created: "Appointments", "Upcoming" & "Archive" tabs are now in Google Sheet');
    } catch (err) {
      console.error('❌ Header/tab init failed:', err);
    }

    // Now that tabs definitely exist: archive old rows, then purge very old ones
    try {
      const archiveRes = await archiveOldAppointments(3);
      console.log('Startup archive result:', archiveRes);
    } catch (err) {
      console.error('Startup archive failed:', err);
    }

    try {
      const purgeRes = await purgeOldArchivedAppointments(30);
      console.log('Startup purge result:', purgeRes);
    } catch (err) {
      console.error('Startup purge failed:', err);
    }
  })();

  return app.listen(port, () =>
    console.log(`🏥 Ansh's Clinic AI v2.0 running on port ${port}\n` +
                `📋 Tabs setup: http://localhost:${port}/admin/setup?secret=${process.env.ADMIN_SECRET}`)
  );
}

if (require.main === module) {
  startServer();
}

module.exports = { app, startServer };