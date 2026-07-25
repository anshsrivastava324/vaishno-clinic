module.exports = {
  name: "Ansh's Clinic",
  doctor: 'Ansh Srivastava',
  address: 'MMMUT, Gorakhpur, UP',
  googleMapsLink: 'https://maps.app.goo.gl/M8QaYAeup8hazPNr9',
  fallbackPhone: process.env.FALLBACK_NUMBER || '+915514001532',
  ownerPhone: process.env.OWNER_WHATSAPP_NUMBER || process.env.FALLBACK_NUMBER || '+915514001532',

  fees: { naya: 600, purana: 400 },

  openDays: [1, 2, 3, 4, 5], // Mon–Fri

  // Updated: Morning 9:00 AM – 1:00 PM (10-min slots = 24 slots)
  morningSlot: {
    label: 'Morning',
    time: '9:00 AM – 1:00 PM',
    startHour: 9,
    startMin: 0,
    endHour: 13,
    endMin: 0,
  },

  // Evening: 3:00 PM – 6:00 PM (10-min slots = 18 slots)
  eveningSlot: {
    label: 'Evening',
    time: '3:00 PM – 6:00 PM',
    startHour: 15,
    startMin: 0,
    endHour: 18,
    endMin: 0,
  },

  slotDurationMins: 10,

  // Evening reminder at 8 PM IST daily
  reminderCronIST: '0 20 * * 1-5', // Mon–Fri only
};
