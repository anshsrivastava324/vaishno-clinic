'use strict';

/**
 * slotManager.js
 * ─────────────────────────────────────────────────────────────
 * Generates granular 10-minute time slots for Morning/Evening.
 * Tracks reservations in-memory (with Google Sheets as source of truth).
 * Handles concurrent booking conflicts with a simple lock set.
 * ─────────────────────────────────────────────────────────────
 */

const clinic = require('../config/clinic.config');
const { AppointmentService } = require('../sheets/appointmentService');

// ─── In-memory lock: slotKey → true (slot being reserved right now)
const _locks = new Set();

// ─── In-memory booked slots cache (refreshed from sheet on demand)
// Key: "YYYY-MM-DD|Morning|09:00" → true
const _bookedCache = new Map();
let _cacheLoadedForDate = null;

/**
 * Generate all 10-min slot labels for a session type.
 * @param {'Morning'|'Evening'} sessionType
 * @returns {string[]}  e.g. ["09:00","09:10",...,"12:50"]
 */
function generateSlotLabels(sessionType) {
  const cfg =
    sessionType === 'Morning' ? clinic.morningSlot : clinic.eveningSlot;

  const slots = [];
  let h = cfg.startHour;
  let m = cfg.startMin;

  while (h * 60 + m < cfg.endHour * 60 + cfg.endMin) {
    slots.push(`${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`);
    m += clinic.slotDurationMins;
    if (m >= 60) { h += 1; m -= 60; }
  }

  return slots;
}

/**
 * Format a slot label for display.
 * "09:00" → "9:00 AM",  "13:00" → "1:00 PM"
 */
function formatSlotLabel(label) {
  const [hStr, mStr] = label.split(':');
  let h = parseInt(hStr, 10);
  const m = mStr;
  const period = h >= 12 ? 'PM' : 'AM';
  if (h > 12) h -= 12;
  if (h === 0) h = 12;
  return `${h}:${m} ${period}`;
}

/**
 * Load booked slots for a date from Google Sheets into cache.
 * @param {string} dateStr  e.g. "31/05/2026" (en-IN locale)
 * @param {'Appointments'|'Upcoming'} tab  which tab this date's bookings live in
 */
async function _loadBookedSlotsForDate(dateStr, tab = 'Appointments') {
  try {
    // IMPORTANT: must read from the same tab the date's bookings were saved to.
    // "Today" bookings live in "Appointments", "tomorrow" bookings live in
    // "Upcoming" — reading the wrong tab here previously made confirmed
    // tomorrow slots disappear from the booked cache, allowing double-booking.
    const rows = await AppointmentService.getAppointmentsForDate(dateStr, tab);
    _bookedCache.clear();
    for (const row of rows) {
      const slotInfo = AppointmentService.getSlotInfoFromRow(row);
      const cacheKey = `${dateStr}|${slotInfo.slotKey}`;
      _bookedCache.set(cacheKey, true);
    }
    _cacheLoadedForDate = dateStr;
  } catch (err) {
    console.warn('[SlotManager] Failed to load booked slots from sheet:', err.message);
  }
}

/**
 * Get available slots for a session on a given date.
 * @param {'Morning'|'Evening'} sessionType
 * @param {string} dateStr  — en-IN format e.g. "31/05/2026"
 * @param {'Appointments'|'Upcoming'} tab  which tab this date's bookings live in (default 'Appointments')
 * @returns {Promise<string[]>}  available slot labels
 */
async function getAvailableSlots(sessionType, dateStr, tab = 'Appointments') {
  // Refresh from Sheets every time so newly booked slots are never shown again.
  await _loadBookedSlotsForDate(dateStr, tab);

  const all = generateSlotLabels(sessionType);
  return all.filter(slot => {
    const key = `${dateStr}|${sessionType}|${slot}`;
    return !_bookedCache.has(key) && !_locks.has(key);
  });
}

/**
 * Try to reserve a slot (optimistic lock).
 * Returns true if slot was available and is now locked.
 * Returns false if already taken (race condition).
 * @param {string} dateStr
 * @param {'Morning'|'Evening'} sessionType
 * @param {string} slotLabel  — "09:00"
 */
function tryLockSlot(dateStr, sessionType, slotLabel) {
  const key = `${dateStr}|${sessionType}|${slotLabel}`;
  if (_bookedCache.has(key) || _locks.has(key)) return false;
  _locks.add(key);
  return true;
}

/**
 * Confirm a slot after successful sheet write.
 */
function confirmSlot(dateStr, sessionType, slotLabel) {
  const key = `${dateStr}|${sessionType}|${slotLabel}`;
  _bookedCache.set(key, true);
  _locks.delete(key);
}

/**
 * Release a lock without confirming (on save failure or user cancel).
 */
function releaseSlot(dateStr, sessionType, slotLabel) {
  const key = `${dateStr}|${sessionType}|${slotLabel}`;
  _locks.delete(key);
}

/**
 * Build a WhatsApp-friendly slot menu string.
 * Returns {rows, text} — rows for interactive list, text for fallback.
 */
function buildSlotMenu(sessionType, availableSlots) {
  // WhatsApp list allows max 10 rows per section; split if needed
  const rows = availableSlots.slice(0, 10).map((s, i) => ({
    id: `slot_time_${s.replace(':', '')}`,
    title: `${i + 1}. ${formatSlotLabel(s)}`,
    description: `${sessionType} slot`,
  }));

  const textLines = availableSlots
    .slice(0, 10)
    .map((s, i) => `  ${i + 1}) ${formatSlotLabel(s)}`)
    .join('\n');

  return { rows, textLines };
}

/**
 * Invalidate the cache (call when a manual booking is made outside the bot).
 */
function invalidateCache() {
  _cacheLoadedForDate = null;
  _bookedCache.clear();
}

module.exports = {
  generateSlotLabels,
  formatSlotLabel,
  getAvailableSlots,
  tryLockSlot,
  confirmSlot,
  releaseSlot,
  buildSlotMenu,
  invalidateCache,
};