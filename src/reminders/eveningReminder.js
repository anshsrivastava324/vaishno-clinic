'use strict';

/**
 * eveningReminder.js
 * ─────────────────────────────────────────────────────────────
 * NEW FILE — this feature was listed as done (✅) in the README and
 * referenced by a documented `/admin/trigger-reminder` endpoint, but no
 * code for it existed anywhere in the project. This implements it:
 *
 *  - Scans the "Appointments" tab for today's still-Pending patients
 *  - Sends a WhatsApp summary to OWNER_WHATSAPP_NUMBER at 8:00 PM IST,
 *    Monday–Friday
 *  - If everyone's been treated, sends an "all done" message instead
 *  - Exposes sendEveningReminder() for the manual admin trigger route
 * ─────────────────────────────────────────────────────────────
 */

const clinic = require('../config/clinic.config');
const { AppointmentService } = require('../sheets/appointmentService');
const { MetaSender } = require('../whatsapp/metaSender');

/**
 * Build and send the evening pending-patient summary to the doctor's
 * WhatsApp number. Safe to call multiple times (idempotent — just re-sends
 * the current snapshot).
 */
async function sendEveningReminder() {
  try {
    const ownerPhone = clinic.ownerPhone;
    if (!ownerPhone) {
      console.warn('[EveningReminder] OWNER_WHATSAPP_NUMBER not configured, skipping.');
      return { sent: false, reason: 'no_owner_phone' };
    }

    const todayStr = new Date().toLocaleDateString('en-IN');
    const pendingRows = await AppointmentService.getPendingForDate(todayStr, 'Appointments');

    if (!pendingRows || pendingRows.length === 0) {
      await MetaSender.sendText(ownerPhone,
        `✅ *${clinic.name} — Evening Update*\n\n` +
        `${todayStr} ke saare patients treated ho chuke hain. Sab done! 🎉`
      );
      return { sent: true, pending: 0 };
    }

    const lines = pendingRows
      .map((row, i) => {
        const appt = AppointmentService.toAppointmentObject(row);
        if (!appt) return null;
        const time = appt.timeSlot || '';
        return `${i + 1}. ${appt.name} — ${appt.session} ${time} (${appt.patientType})`;
      })
      .filter(Boolean);

    await MetaSender.sendText(ownerPhone,
      `⏰ *${clinic.name} — Evening Reminder*\n\n` +
      `${todayStr} ke *${lines.length}* patient(s) abhi bhi *Pending* hain:\n\n` +
      lines.join('\n') +
      `\n\nBudibase / API se treated mark karein.`
    );

    return { sent: true, pending: lines.length };
  } catch (err) {
    console.error('[EveningReminder] Failed to send reminder:', err.message);
    return { sent: false, error: err.message };
  }
}

// ─── Scheduler: 8:00 PM IST, Monday–Friday ─────────────────────
let _lastReminderKey = null;

async function _maybeRunReminder() {
  try {
    const now = new Date();
    const istOffset = 5.5 * 60 * 60 * 1000; // IST offset in ms
    const ist = new Date(now.getTime() + istOffset);
    const hour = ist.getUTCHours();
    const minute = ist.getUTCMinutes();
    const day = ist.getUTCDay(); // 0=Sun ... 6=Sat (IST-shifted)
    const todayKey = ist.toISOString().slice(0, 10);

    if (day >= 1 && day <= 5 && hour === 20 && minute === 0 && _lastReminderKey !== todayKey) {
      _lastReminderKey = todayKey;
      console.log(`[EveningReminder] Running scheduled 8 PM reminder for ${todayKey}`);
      const result = await sendEveningReminder();
      console.log('[EveningReminder] Result:', result);
    }
  } catch (err) {
    console.error('[EveningReminder] Scheduler error:', err.message || err);
  }
}

// Check every minute for the 8 PM IST window
const _intervalId = setInterval(_maybeRunReminder, 60 * 1000);

module.exports = {
  sendEveningReminder,
  start: () => _intervalId,
  stop: () => clearInterval(_intervalId),
};