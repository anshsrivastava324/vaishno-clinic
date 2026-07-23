'use strict';

/**
 * bookingRules.js
 * ─────────────────────────────────────────────────────────────
 * Smart booking rules:
 * - Before 12 noon: Try to book for TODAY. If no slots, offer tomorrow.
 * - After 12 noon: Book for TOMORROW only.
 * 
 * Two-sheet system:
 * - "Appointments" (Main): Today's patients
 * - "Upcoming" (Next): Tomorrow's patients
 * 
 * Daily migration at midnight moves "Upcoming" → "Appointments"
 * ─────────────────────────────────────────────────────────────
 */

const clinic = require('../config/clinic.config');

// ─── Doctor unavailability override ──────────────────────────
let _doctorUnavailableForTomorrow = false;
let _doctorUnavailableMessage = null;

function setDoctorUnavailable(unavailable, customMsg) {
  _doctorUnavailableForTomorrow = !!unavailable;
  _doctorUnavailableMessage = customMsg || null;
}

function isDoctorUnavailableTomorrow() {
  return _doctorUnavailableForTomorrow;
}

// Auto-reset at midnight
function _scheduleAutoReset() {
  const now = new Date();
  const midnight = new Date(now);
  midnight.setDate(now.getDate() + 1);
  midnight.setHours(0, 0, 1, 0);
  const msUntilMidnight = midnight - now;

  setTimeout(() => {
    _doctorUnavailableForTomorrow = false;
    _doctorUnavailableMessage = null;
    console.log('[BookingRules] Doctor unavailability flag auto-reset at midnight.');
    _scheduleAutoReset(); // re-schedule for next day
  }, msUntilMidnight);
}
_scheduleAutoReset();

// ─── Helper: Get current time in IST ──────────────────────────

function _getISTHourAndMinute() {
  const now = new Date();
  const istOffset = 5.5 * 60 * 60 * 1000; // IST is UTC+5:30
  const istTime = new Date(now.getTime() + istOffset);
  return {
    hour: istTime.getUTCHours(),
    minute: istTime.getUTCMinutes(),
  };
}

function _isBeforeNoon() {
  const { hour, minute } = _getISTHourAndMinute();
  const minutesSinceMidnight = hour * 60 + minute;
  const noonInMinutes = 12 * 60; // 12:00 noon
  return minutesSinceMidnight < noonInMinutes;
}

// ─── Main rule: Determine which date(s) to offer ────────────────

/**
 * Determines booking eligibility and target date(s).
 * Returns an object with:
 *   - eligibleDates: array of available booking dates (in priority order)
 *   - primaryDate: the first eligible date object
 *   - message: HTML/text message for user (if not allowed)
 * 
 * Before noon: [today, tomorrow] (tomorrow dropped if weekend or doctor-blocked)
 * After noon: [tomorrow] (fails with a message if weekend or doctor-blocked)
 *
 * NOTE: A doctor block on "tomorrow" must NEVER prevent booking "today" —
 * previously this function returned `allowed:false` for the doctor-block
 * case unconditionally, which also blocked same-day (before-noon) bookings.
 * It now only removes tomorrow from the eligible list.
 */
function getEligibleBookingDates() {
  const today = new Date();
  const todayDay = today.getDay(); // 0 = Sunday ... 6 = Saturday
  const tomorrow = new Date(today);
  tomorrow.setDate(today.getDate() + 1);
  const tomorrowDay = tomorrow.getDay();

  // Clinic is closed today (Saturday OR Sunday).
  // Previously only Saturday was checked here, so a message sent on a
  // Sunday would fall through and still offer "today" as bookable.
  if (todayDay === 0 || todayDay === 6) {
    const todayName = todayDay === 0 ? 'Sunday' : 'Saturday';
    return {
      allowed: false,
      reason: 'today_is_weekend',
      message:
        `Aaj *${todayName}* hai aur clinic band hai. 🏥\n` +
        `Weekend (Saturday-Sunday) clinic band rehti hai.\n\n` +
        `*Somwar (Monday)* subah se appointment book kar sakte hain.\n\n` +
        `Zaruri ho to: 📞 *${clinic.fallbackPhone}*`,
    };
  }

  const days = ['Ravivar', 'Somvar', 'Mangalvar', 'Budhvar', 'Guruvar', 'Shukrawar', 'Shanivar'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  const isBeforeNoon = _isBeforeNoon();
  const eligibleDates = [];

  const tomorrowIsWeekend = tomorrowDay === 0 || tomorrowDay === 6;
  const tomorrowInfo = {
    date: tomorrow,
    dateStr: tomorrow.toLocaleDateString('en-IN'),
    dateFormatted: `${tomorrow.getDate()} ${months[tomorrow.getMonth()]} ${tomorrow.getFullYear()}`,
    dayName: days[tomorrowDay],
    tab: 'Upcoming',
  };

  if (isBeforeNoon) {
    // Today is always offered — today's eligibility never depends on the
    // doctor's "tomorrow" block.
    eligibleDates.push({
      date: today,
      dateStr: today.toLocaleDateString('en-IN'),
      dateFormatted: `${today.getDate()} ${months[today.getMonth()]} ${today.getFullYear()}`,
      dayName: days[todayDay],
      tab: 'Appointments', // Main tab for today
    });

    // Only offer tomorrow if it's not a weekend and the doctor hasn't blocked it
    if (!tomorrowIsWeekend && !_doctorUnavailableForTomorrow) {
      eligibleDates.push(tomorrowInfo);
    }
  } else {
    // After noon: tomorrow is the only relevant date.
    if (tomorrowIsWeekend) {
      const dayName = tomorrowDay === 6 ? 'Saturday' : 'Sunday';
      return {
        allowed: false,
        reason: 'next_day_closed',
        message:
          `Kal *${dayName}* hai aur clinic band rehti hai. ❌\n\n` +
          `Agle weekday ke liye appointment book karein.\n\n` +
          `• Timing: Subah 9–1, Shaam 3–6\n` +
          `• Fees: Naya ₹${clinic.fees.naya} | Purana ₹${clinic.fees.purana}\n` +
          `• Contact: 📞 *${clinic.fallbackPhone}*`,
      };
    }

    if (_doctorUnavailableForTomorrow) {
      return {
        allowed: false,
        reason: 'doctor_unavailable',
        message:
          _doctorUnavailableMessage ||
          `Kal ke liye appointment available nahi hai. 🙏\n` +
          `Hum kal uplabdh nahi rahenge.\n\n` +
          `Kripya agli available date ke liye message karein ya seedha call karein: 📞 *${clinic.fallbackPhone}*`,
      };
    }

    eligibleDates.push(tomorrowInfo);
  }

  if (eligibleDates.length === 0) {
    return {
      allowed: false,
      reason: 'no_eligible_dates',
      message: `Maafi chahta hoon, koi eligible date nahi mila. Kripya baad mein try karein. 📞 *${clinic.fallbackPhone}*`,
    };
  }

  return {
    allowed: true,
    eligibleDates,
    primaryDate: eligibleDates[0], // Primary choice
  };
}

module.exports = { 
  canBookAppointment: getEligibleBookingDates,  // Renamed for clarity
  getEligibleBookingDates,
  setDoctorUnavailable, 
  isDoctorUnavailableTomorrow,
  _isBeforeNoon, // Exported for testing
};