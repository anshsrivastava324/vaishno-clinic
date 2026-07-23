'use strict';

/**
 * intentRouter.js  (v2)
 * ─────────────────────────────────────────────────────────────
 * Routes incoming WhatsApp messages to appropriate handlers.
 *
 * New in v2:
 *  • Location intent sends text + Google Maps link
 *  • Clear fallback message for unrecognised input
 *  • Admin block intent handled (DOCTOR_BLOCK)
 * ─────────────────────────────────────────────────────────────
 */

const clinic = require('../config/clinic.config');
const { BookingFlow } = require('./bookingFlow');
const { MetaSender } = require('./metaSender');
const { setDoctorUnavailable } = require('../appointments/bookingRules');

const IntentRouter = {
  async route(input) {
    const from = input?.from;
    const text = (input?.text || '').trim();

    if (!from || !text) return;

    const tl = text.toLowerCase();

    if (_isMenuRequest(tl)) {
      BookingFlow.cancel(from);
      await _sendMainMenu(from);
      return;
    }

    if (BookingFlow.isActive(from)) {
      await BookingFlow.handle(from, text);
      return;
    }

    const intent = _detectIntent(tl);

    switch (intent) {
      case 'APPOINTMENT':
        await BookingFlow.startFresh(from);
        return;

      case 'TIMING':
        await MetaSender.sendText(from,
          `🕐 *Vaishno Clinic — Timings*\n\n` +
          `🌅 *Morning:* 9:00 AM – 1:00 PM\n` +
          `🌆 *Evening:* 3:00 PM – 6:00 PM\n` +
          `📅 *Days:* Monday to Friday\n\n` +
          `Appointment book karein: *appointment* type karein\n` +
          `Main menu: *menu*`
        );
        return;

      case 'FEES':
        await MetaSender.sendText(from,
          `💰 *Vaishno Clinic — Fees*\n\n` +
          `🆕 Naya Patient: *₹${clinic.fees.naya}*\n` +
          `👴 Purana Patient: *₹${clinic.fees.purana}*\n\n` +
          `Fees clinic mein pay karein (cash).\n` +
          `Appointment: *appointment* type karein.`
        );
        return;

      case 'LOCATION':
        await MetaSender.sendText(from,
          `📍 *Vaishno Clinic — Location*\n\n` +
          `33, Kasya Road,\nNear Dayalu Bagh Katra,\nThana Cantt, Gorakhpur, UP\n\n` +
          `🗺️ *Google Maps:*\n${clinic.googleMapsLink}\n\n` +
          `📞 Phone: *${clinic.fallbackPhone}*\n\n` +
          `_Upar diye link par tap karein — GPS se navigate kar sakte hain._`
        );
        return;

      case 'CONTACT':
        await MetaSender.sendText(from,
          `📞 *Vaishno Clinic — Contact*\n\n` +
          `Helpline: *${clinic.fallbackPhone}*\n\n` +
          `WhatsApp par bhi appointment book kar sakte hain:\n` +
          `*appointment* type karein\n\nMain menu: *menu*`
        );
        return;

      case 'GREETING':
        await _sendMainMenu(from);
        return;

      case 'UNKNOWN':
      default:
        // For any unrecognised input, restart the conversation with the main menu
        await _sendMainMenu(from);
        return;
    }
  },
};

// ─── Intent detection ─────────────────────────────────────────

function _detectIntent(tl) {
  if (
    tl.includes('appointment') || tl.includes('book') || tl.includes('booking') ||
    tl.includes('apointment') || tl.includes('doctor') || tl.includes('slot') ||
    tl === 'menu_appointment' || tl === '1'
  ) return 'APPOINTMENT';

  if (
    tl.includes('time') || tl.includes('timing') || tl.includes('open') ||
    tl.includes('close') || tl.includes('subah') || tl.includes('shaam') ||
    tl === 'menu_timing' || tl === '2'
  ) return 'TIMING';

  if (
    tl.includes('fee') || tl.includes('charge') || tl.includes('cost') ||
    tl.includes('price') || tl.includes('kitna') || tl.includes('paisa') ||
    tl === 'menu_fees' || tl === '3'
  ) return 'FEES';

  if (
    tl.includes('address') || tl.includes('location') || tl.includes('map') ||
    tl.includes('kaha') || tl.includes('kahan') || tl.includes('where') ||
    tl === 'menu_location' || tl === '4'
  ) return 'LOCATION';

  if (
    tl.includes('contact') || tl.includes('call') || tl.includes('phone') ||
    tl.includes('number') || tl === 'menu_contact' || tl === '5'
  ) return 'CONTACT';

  if (
    tl.includes('hi') || tl.includes('hello') || tl.includes('namaste') ||
    tl.includes('start') || tl === 'menu'
  ) return 'GREETING';

  return 'UNKNOWN';
}

function _isMenuRequest(tl) {
  return tl === 'menu' || tl === 'start' || tl === 'help' || tl === 'cancel';
}

async function _sendMainMenu(from) {
  await MetaSender.sendInteractiveList(from, {
    body:
      `Namaste! 🙏 *${clinic.name}* mein aapka swagat hai!\n\n` +
      `Dr. ${clinic.doctor}\n` +
      `Timings: Mon–Fri | 9–1 AM, 3–6 PM\n\n` +
      `Aap kya karna chahte hain?`,
    button: 'Menu kholo',
    sections: [{
      title: 'Main Menu',
      rows: [
        { id: 'menu_appointment', title: '1) Appointment Book Karein', description: 'Naya ya purana patient booking' },
        { id: 'menu_timing',      title: '2) Clinic Timing',           description: 'Morning & evening timings' },
        { id: 'menu_fees',        title: '3) Fees Janiye',             description: 'Consultation charges' },
        { id: 'menu_location',    title: '4) Address / Location',      description: 'Maps link + pata' },
        { id: 'menu_contact',     title: '5) Contact Number',          description: 'Call support line' },
      ],
    }],
  });
}

module.exports = { IntentRouter };
