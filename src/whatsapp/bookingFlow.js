'use strict';

/**
 * bookingFlow.js  (v2)
 * ─────────────────────────────────────────────────────────────
 * State machine: ASK_TYPE → ASK_NAME → ASK_SESSION → ASK_TIME_SLOT → CONFIRM → DONE
 *
 * New in v2:
 *  • Patient type asked before name
 *  • 10-minute time slots per session
 *  • Concurrent booking conflict handling (optimistic lock)
 *  • Full slots: "No slots available" message
 *  • Clear fallback for unrecognised input at every step
 * ─────────────────────────────────────────────────────────────
 */

const { getEligibleBookingDates } = require('../appointments/bookingRules');
const {
  getAvailableSlots,
  tryLockSlot,
  confirmSlot,
  releaseSlot,
  buildSlotMenu,
  formatSlotLabel,
} = require('../appointments/slotManager');
const { AppointmentService } = require('../sheets/appointmentService');
const { MetaSender } = require('./metaSender');
const clinic = require('../config/clinic.config');

// ─── Session store ────────────────────────────────────────────
const sessions = new Map();
const SESSION_TTL_MS = 30 * 60 * 1000; // 30 min

// ─── Public API ───────────────────────────────────────────────

const BookingFlow = {

  async handle(from, messageText) {
    _pruneExpiredSessions();

    const text = (messageText || '').trim();
    const tl = text.toLowerCase();

    if (tl === 'cancel' || tl === 'menu' || tl === 'stop') {
      const session = sessions.get(from);
      if (session?.lockedSlot) {
        releaseSlot(session.visitDateIN, session.selectedSession, session.lockedSlot);
      }
      _clearSession(from);
      await MetaSender.sendText(
        from,
        `Booking cancel kar di gayi. 😊\n\nMain menu ke liye *menu* type karein.`
      );
      return;
    }

    const session = sessions.get(from);
    if (!session) return BookingFlow.startFresh(from);

    switch (session.step) {
      case 'ASK_TYPE':         return _handleAskType(from, text, session);
      case 'ASK_NAME':         return _handleAskName(from, text, session);
      case 'ASK_SESSION':      return _handleAskSession(from, text, session);
      case 'ASK_TIME_SLOT':    return _handleAskTimeSlot(from, text, session);
      case 'CONFIRM':          return _handleConfirm(from, text, session);
      case 'DONE':
        _clearSession(from);
        return BookingFlow.startFresh(from);
      default:
        return BookingFlow.startFresh(from);
    }
  },

  async startFresh(from) {
    const eligibilityCheck = getEligibleBookingDates();

    if (!eligibilityCheck.allowed) {
      _clearSession(from);
      return MetaSender.sendText(from, eligibilityCheck.message);
    }

    // Ensure both tabs exist
    await AppointmentService.ensureTabs();

    // Get the primary (first) eligible date
    const primaryDate = eligibilityCheck.primaryDate;

    const session = {
      step: 'ASK_TYPE',
      patientType: null,
      fee: null,
      patientName: null,
      selectedSession: null,    // 'Morning' | 'Evening'
      selectedTimeSlot: null,   // '09:30'
      lockedSlot: null,
      visitDateFormatted: primaryDate.dateFormatted,
      visitDateIN: primaryDate.dateStr,
      visitDayName: primaryDate.dayName,
      targetTab: primaryDate.tab,  // Which tab to save to ('Appointments' or 'Upcoming')
      eligibleDates: eligibilityCheck.eligibleDates,  // All options for fallback
      createdAt: Date.now(),
    };
    sessions.set(from, session);

    try {
      await MetaSender.sendInteractiveList(from, {
        body:
          `Namaste! 🙏 Appointment book karne ke liye swagat hai.\n\n` +
          `📅 *${primaryDate.dateFormatted}* (${primaryDate.dayName})\n\n` +
          `Naya patient ho ya purana?`,
        button: 'Type select karein',
        sections: [{
          title: 'Patient Type',
          rows: [
            { id: 'type_naya', title: '✨ Naya Patient', description: `₹${clinic.fees.naya} (First visit)` },
            { id: 'type_purana', title: '👥 Purana Patient', description: `₹${clinic.fees.purana} (Follow-up)` },
          ],
        }],
      });
    } catch {
      await MetaSender.sendText(from,
        `Namaste! 🙏 Appointment book karein.\n\n` +
        `Patient type choose karein:\n` +
        `1) ✨ Naya — ₹${clinic.fees.naya}\n` +
        `2) 👥 Purana — ₹${clinic.fees.purana}`
      );
    }
  },

  isActive(from) {
    const s = sessions.get(from);
    if (!s) return false;
    if (Date.now() - s.createdAt > SESSION_TTL_MS) {
      // Previously the lock was left in place here, permanently blocking
      // this slot for everyone until the process restarted.
      if (s.lockedSlot) releaseSlot(s.visitDateIN, s.selectedSession, s.lockedSlot);
      sessions.delete(from);
      return false;
    }
    return true;
  },

  cancel(from) {
    const s = sessions.get(from);
    if (s?.lockedSlot) releaseSlot(s.visitDateIN, s.selectedSession, s.lockedSlot);
    _clearSession(from);
  },
};

// ─── Step handlers ────────────────────────────────────────────

async function _handleAskType(from, text, session) {
  const tl = text.toLowerCase();

  const isPurana =
    text === 'type_purana' || tl === '1' ||
    tl.includes('purana') || tl.includes('old') || tl.includes('pehle') ||
    tl.includes('haan') || tl.includes('han') || tl.includes('yes');

  const isNaya =
    text === 'type_naya' || tl === '2' ||
    tl.includes('naya') || tl.includes('new') || tl.includes('first') ||
    tl.includes('nahi') || tl.includes('no') || tl.includes('pehli baar');

  if (isPurana) {
    session.patientType = 'Purana';
    session.fee = clinic.fees.purana;
    session.step = 'ASK_NAME';
    _saveSession(from, session);
    await MetaSender.sendText(from,
      `Theek hai! Purana patient — *₹${clinic.fees.purana}* 😊\n\n` +
      `Ab apna *poora naam* batayein please:\n_(e.g. Ramesh Kumar)_`
    );
    return;
  }

  if (isNaya) {
    session.patientType = 'Naya';
    session.fee = clinic.fees.naya;
    session.step = 'ASK_NAME';
    _saveSession(from, session);
    await MetaSender.sendText(from,
      `Welcome! Naya patient — *₹${clinic.fees.naya}* 🙏\n\n` +
      `Apna *poora naam* batayein please:\n_(e.g. Priya Sharma)_`
    );
    return;
  }

  // Fallback
  // On invalid input, restart the conversation with the main menu
  if (session?.lockedSlot) releaseSlot(session.visitDateIN, session.selectedSession, session.lockedSlot);
  _clearSession(from);
  await MetaSender.sendText(from, `Maafi chahta hoon, mujhe aapka message samajh nahi aaya. Main wapas se shuru kar raha hoon. 😊`);
  return BookingFlow.startFresh(from);
}

async function _handleAskName(from, text, session) {
  const looksLikeName = text.length >= 2 && !/^\d+$/.test(text) && !/^[1-5]$/.test(text.trim());

  if (!looksLikeName) {
    if (session?.lockedSlot) releaseSlot(session.visitDateIN, session.selectedSession, session.lockedSlot);
    _clearSession(from);
    await MetaSender.sendText(from, `Maafi chahta hoon, mujhe aapka message samajh nahi aaya. Main wapas se shuru kar raha hoon. 😊`);
    return BookingFlow.startFresh(from);
  }

  session.patientName = text.trim()
    .split(' ')
    .map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(' ');

  session.step = 'ASK_SESSION';
  _saveSession(from, session);

  try {
    await MetaSender.sendInteractiveList(from, {
      body:
        `Shukriya *${session.patientName} ji*! 😊\n\n` +
        `📅 *${session.visitDateFormatted} (${session.visitDayName})*\n\n` +
        `Subah ke liye chahiye ya Shaam ke liye?`,
      button: 'Session chunein',
      sections: [{
        title: 'Session',
        rows: [
          { id: 'session_morning', title: '🌅 Subah / Morning', description: clinic.morningSlot.time },
          { id: 'session_evening', title: '🌆 Shaam / Evening', description: clinic.eveningSlot.time },
        ],
      }],
    });
  } catch {
    await MetaSender.sendText(from,
      `Theek hai *${session.patientName} ji*!\n\nReply karein:\n` +
      `1) 🌅 Subah / Morning — ${clinic.morningSlot.time}\n` +
      `2) 🌆 Shaam / Evening — ${clinic.eveningSlot.time}`
    );
  }
}

async function _handleAskSession(from, text, session) {
  const tl = text.toLowerCase();

  let chosen = null;
  if (text === 'session_morning' || tl === '1' || tl.includes('morning') || tl.includes('subah') || tl.includes('savere')) {
    chosen = 'Morning';
  } else if (text === 'session_evening' || tl === '2' || tl.includes('evening') || tl.includes('shaam')) {
    chosen = 'Evening';
  }

  if (!chosen) {
    if (session?.lockedSlot) releaseSlot(session.visitDateIN, session.selectedSession, session.lockedSlot);
    _clearSession(from);
    await MetaSender.sendText(from, `Maafi chahta hoon, mujhe aapka message samajh nahi aaya. Main wapas se shuru kar raha hoon. 😊`);
    return BookingFlow.startFresh(from);
  }

  session.selectedSession = chosen;

  // Load available 10-min slots (must check the correct tab — today's
  // bookings live in "Appointments", tomorrow's in "Upcoming")
  const available = await getAvailableSlots(chosen, session.visitDateIN, session.targetTab);

  if (available.length === 0) {
    // No slots left for this session — suggest the other or next day
    const other = chosen === 'Morning' ? 'Shaam / Evening' : 'Subah / Morning';
    await MetaSender.sendText(from,
      `😔 *${chosen} session ke liye koi slot available nahi hai* kal ke liye.\n\n` +
      `Aap *${other}* session try kar sakte hain — reply karein:\n` +
      `1) 🌅 Subah / Morning\n` +
      `2) 🌆 Shaam / Evening\n\n` +
      `Ya agli available date ke liye wait karein. Shukriya! 🙏\n` +
      `Koi sawaal: 📞 *${clinic.fallbackPhone}*`
    );
    // Keep step at ASK_SESSION so they can try the other
    session.selectedSession = null;
    _saveSession(from, session);
    return;
  }

  session.step = 'ASK_TIME_SLOT';
  session.availableSlots = available; // cache for validation
  _saveSession(from, session);

  const { rows, textLines } = buildSlotMenu(chosen, available);
  const sessionEmoji = chosen === 'Morning' ? '🌅' : '🌆';

  try {
    await MetaSender.sendInteractiveList(from, {
      body:
        `${sessionEmoji} *${chosen} session* ke liye available slots:\n\n` +
        `📅 ${session.visitDateFormatted}\n\n` +
        `Kaunsa time theek rahega?`,
      button: 'Slot chunein',
      sections: [{
        title: `Available Slots (${available.length})`,
        rows,
      }],
    });
  } catch {
    await MetaSender.sendText(from,
      `${sessionEmoji} *${chosen} session* — Available slots:\n\n${textLines}\n\n` +
      `Number reply karein (e.g. 1, 2, 3...)\n` +
      `_Cancel: cancel_`
    );
  }
}

async function _handleAskTimeSlot(from, text, session) {
  const tl = text.toLowerCase();
  const available = session.availableSlots || [];

  let chosenSlot = null;

  // Match by slot_time_ ID e.g. "slot_time_0930"
  if (text.startsWith('slot_time_')) {
    const timeCode = text.replace('slot_time_', '');
    const h = timeCode.slice(0, 2);
    const m = timeCode.slice(2, 4);
    chosenSlot = `${h}:${m}`;
  }

  // Match by number (1-10)
  if (!chosenSlot && /^\d+$/.test(text.trim())) {
    const idx = parseInt(text.trim(), 10) - 1;
    if (idx >= 0 && idx < available.length) {
      chosenSlot = available[idx];
    }
  }

  // Match by time format "9:30", "09:30", "9:30 am"
  if (!chosenSlot) {
    const timeMatch = tl.match(/(\d{1,2}):(\d{2})/);
    if (timeMatch) {
      const h = String(parseInt(timeMatch[1], 10)).padStart(2, '0');
      const m = timeMatch[2];
      const candidate = `${h}:${m}`;
      if (available.includes(candidate)) chosenSlot = candidate;
    }
  }

  if (!chosenSlot || !available.includes(chosenSlot)) {
    // Release any lock, clear session and restart the flow
    if (session?.lockedSlot) releaseSlot(session.visitDateIN, session.selectedSession, session.lockedSlot);
    _clearSession(from);
    await MetaSender.sendText(from, `Maafi chahta hoon, mujhe aapka message samajh nahi aaya. Main wapas se shuru kar raha hoon. 😊`);
    return BookingFlow.startFresh(from);
  }

  // ─── Optimistic concurrency lock ─────────────────────────
  const locked = tryLockSlot(session.visitDateIN, session.selectedSession, chosenSlot);
  if (!locked) {
    // Another booking just took this slot
    // Refresh available slots
    const freshAvailable = await getAvailableSlots(session.selectedSession, session.visitDateIN, session.targetTab);
    if (freshAvailable.length === 0) {
      await MetaSender.sendText(from,
        `😔 Yeh slot abhi kisi aur ne book kar liya!\n\n` +
        `*${session.selectedSession} session mein ab koi slot nahi bacha.*\n\n` +
        `Shaam / Morning session try karein ya kal message karein. 🙏\n` +
        `📞 *${clinic.fallbackPhone}*`
      );
      session.step = 'ASK_SESSION';
      session.availableSlots = [];
      _saveSession(from, session);
      return;
    }

    session.availableSlots = freshAvailable;
    _saveSession(from, session);

    const { rows, textLines } = buildSlotMenu(session.selectedSession, freshAvailable);
    try {
      await MetaSender.sendInteractiveList(from, {
        body:
          `😔 Yeh slot abhi kisi aur ne book kar liya! \n\n` +
          `Updated available slots:\n`,
        button: 'Slot chunein',
        sections: [{ title: `Available (${freshAvailable.length})`, rows }],
      });
    } catch {
      await MetaSender.sendText(from,
        `😔 Yeh slot kisi aur ne le liya!\n\nAb available slots:\n${textLines}\n\nNumber reply karein.`
      );
    }
    return;
  }

  session.selectedTimeSlot = chosenSlot;
  session.lockedSlot = chosenSlot;
  session.step = 'CONFIRM';
  _saveSession(from, session);

  const displayTime = formatSlotLabel(chosenSlot);
  const sessionEmoji = session.selectedSession === 'Morning' ? '🌅' : '🌆';

  try {
    await MetaSender.sendInteractiveButtons(from, {
      body:
        `📋 *Appointment Details — Confirm Karein*\n\n` +
        `👤 Naam: *${session.patientName}*\n` +
        `📅 Tarikh: *${session.visitDateFormatted} (${session.visitDayName})*\n` +
        `${sessionEmoji} Session: *${session.selectedSession}*\n` +
        `⏰ Time: *${displayTime}*\n` +
        `👥 Type: *${session.patientType} Patient*\n` +
        `💰 Fees: *₹${session.fee}*\n` +
        `📍 33, Kasya Road, Gorakhpur\n\n` +
        `Sab theek hai? Confirm karein:`,
      buttons: [
        { id: 'confirm_yes', title: '✅ Haan, Confirm!' },
        { id: 'confirm_no',  title: '❌ Badlo / Cancel'  },
      ],
    });
  } catch {
    await MetaSender.sendText(from,
      `Confirm karein:\n\n` +
      `👤 ${session.patientName}\n📅 ${session.visitDateFormatted}\n` +
      `⏰ ${session.selectedSession} — ${displayTime}\n` +
      `💰 ₹${session.fee}\n\nReply: 1=Haan Confirm, 2=Badlo`
    );
  }
}

async function _handleConfirm(from, text, session) {
  const tl = text.toLowerCase();

  const isYes =
    text === 'confirm_yes' || tl === '1' ||
    tl.includes('haan') || tl.includes('han') || tl.includes('yes') ||
    tl.includes('confirm') || tl.includes('theek');

  const isNo =
    text === 'confirm_no' || tl === '2' ||
    tl.includes('nahi') || tl.includes('no') || tl.includes('badlo') || tl.includes('cancel');

  if (isNo) {
    // Release the slot lock
    if (session.lockedSlot) {
      releaseSlot(session.visitDateIN, session.selectedSession, session.lockedSlot);
    }
    _clearSession(from);
    await MetaSender.sendText(from,
      `Koi baat nahi! 😊 Dobara shuru karte hain.\n\n` +
      `Appointment book karne ke liye *appointment* type karein,\nya *menu* ke liye *menu* bhejiye.`
    );
    return;
  }

  if (!isYes) {
    if (session?.lockedSlot) releaseSlot(session.visitDateIN, session.selectedSession, session.lockedSlot);
    _clearSession(from);
    await MetaSender.sendText(from, `Maafi chahta hoon, mujhe aapka message samajh nahi aaya. Main wapas se shuru kar raha hoon. 😊`);
    return BookingFlow.startFresh(from);
  }

  // ─── Save to Google Sheets ────────────────────────────────
  const saveResult = await AppointmentService.save({
    name: session.patientName,
    phone: from,
    type: session.patientType,
    session: session.selectedSession,
    timeSlot: session.selectedTimeSlot,
    channel: 'WhatsApp',
    language: 'Hinglish',
    dateStr: session.visitDateIN,
    tab: session.targetTab,  // Use the determined tab
    notes: '',
  });

    const saved = !!saveResult?.ok;

  if (saved) {
    // Confirm the slot in the lock system
    confirmSlot(session.visitDateIN, session.selectedSession, session.selectedTimeSlot);
  } else {
    // Release on failure
    releaseSlot(session.visitDateIN, session.selectedSession, session.lockedSlot);
  }

  session.step = 'DONE';
  _saveSession(from, session);

  const displayTime = formatSlotLabel(session.selectedTimeSlot);
  const sessionEmoji = session.selectedSession === 'Morning' ? '🌅' : '🌆';

  if (saved) {
    // Determine if booking is for today or tomorrow based on tab
    const dateLabel = session.targetTab === 'Appointments' ? 'Aaj (Today)' : 'Kal (Tomorrow)';
    
    await MetaSender.sendText(from,
      `✅ *Appointment Confirm Ho Gayi!*\n\n` +
      `👤 Naam: *${session.patientName}*\n` +
      `📅 Tarikh: *${session.visitDateFormatted}* (${dateLabel})\n` +
      `${sessionEmoji} Session: *${session.selectedSession}*\n` +
      `⏰ Time: *${displayTime}*\n` +
      `💰 Fees: *₹${session.fee}* (clinic mein pay karein)\n` +
      `📍 33, Kasya Road, Near Dayalu Bagh Katra,\n   Thana Cantt, Gorakhpur, UP\n\n` +
      `⚠️ *Please *${displayTime}* par pahunchein* — thodi der baad slot cancel ho sakta hai.\n\n` +
      `Koi sawaal: 📞 *${clinic.fallbackPhone}*\n` +
      `_Main menu: menu_\n\n` +
      `Shukriya! Doctor aapka intezaar karenge. 🙏`
    );
  } else {
      if (saveResult?.reason === 'duplicate_phone') {
        _clearSession(from);
        await MetaSender.sendText(from,
          `Yeh phone number pehle se ek appointment ke liye use ho chuka hai.\n\n` +
          `Har phone number ke liye sirf ek unique booking allow hai.\n\n` +
          `Agar aapko details update karni hain, please clinic se contact karein:\n` +
          `📞 *${clinic.fallbackPhone}*`
        );
        return;
      }

    await MetaSender.sendText(from,
      `✅ Aapki request note ho gayi, *${session.patientName} ji*!\n\n` +
      `📅 ${session.visitDateFormatted} — ${session.selectedSession} ${displayTime}\n` +
      `💰 Fees: ₹${session.fee}\n\n` +
      `⚠️ Sheet save mein thodi problem aayi — seedha call karein:\n📞 *${clinic.fallbackPhone}*\n\nShukriya! 🙏`
    );
  }

  setTimeout(() => _clearSession(from), 5 * 60 * 1000);
}

// ─── Helpers ──────────────────────────────────────────────────

function _saveSession(from, session) {
  session.createdAt = Date.now();
  sessions.set(from, session);
}

function _clearSession(from) {
  sessions.delete(from);
}

function _pruneExpiredSessions() {
  const now = Date.now();
  for (const [key, s] of sessions.entries()) {
    if (now - s.createdAt > SESSION_TTL_MS) {
      if (s.lockedSlot) releaseSlot(s.visitDateIN, s.selectedSession, s.lockedSlot);
      sessions.delete(key);
    }
  }
}

// Previously pruning only ran as a side effect of BookingFlow.handle() being
// called for some OTHER still-active user, so an abandoned booking's slot
// lock could stay stuck indefinitely if no one else was mid-flow. Run it on
// its own timer so locks always get released within a few minutes.
setInterval(_pruneExpiredSessions, 5 * 60 * 1000);

module.exports = { BookingFlow };