'use strict';

/**
 * appointmentService.js
 * ─────────────────────────────────────────────────────────────
 * Google Sheets persistence layer for appointments.
 *
 * Sheet columns A:J (10 columns):
 *  A  Appointment ID
 *  B  Name
 *  C  Phone Number (unique)
 *  D  Date for booking
 *  E  Slot timing (Morning|09:00)
 *  F  Patient type (Naya/Purana)
 *  G  Fee
 *  H  Status (Pending/Treated/Cancelled)
 *  I  Slot booking timeline
 *  J  Notes
 * ─────────────────────────────────────────────────────────────
 */

const { getSheetsClient, getSheetId } = require('./sheetsClient');

const SHEET_HEADERS = [
  'Appointment ID',
  'Name',
  'Phone Number',
  'Date for booking',
  'Slot timing',
  'Patient type',
  'Fee',
  'Status',
  'Slot booking timeline',
  'Notes',
];

class AppointmentService {
  static async _getSheets() {
    return getSheetsClient();
  }



  static async ensureHeaders() {
    try {
      const sheets = await AppointmentService._getSheets();
      const spreadsheetId = getSheetId();
      
      // Ensure headers for the main "Appointments" tab
      const res = await sheets.spreadsheets.values.get({
        spreadsheetId,
        range: `Appointments!A1:J1`,
      });

      const firstRow = res.data.values?.[0] || [];
      const hasHeaders = firstRow.length > 0 && firstRow[0] && String(firstRow[0]).toLowerCase().startsWith('appointment');

      if (!hasHeaders) {
        await sheets.spreadsheets.values.update({
          spreadsheetId,
          range: `Appointments!A1:J1`,
          valueInputOption: 'USER_ENTERED',
          requestBody: {
            values: [SHEET_HEADERS],
          },
        });
        console.log('[AppointmentService] ✅ Headers ensured for Appointments tab');
      }
    } catch (err) {
      console.warn('[AppointmentService] ⚠️ Failed to ensure headers:', err.message);
    }
  }

  /**
   * Ensure two key tabs exist: "Appointments" (today) and "Upcoming" (tomorrow)
   * Safe to call multiple times - only creates if they don't exist.
   * Tabs are stored in Google Sheets (cloud) and persist permanently.
   */
  static async ensureTabs() {
    try {
      const sheets = await AppointmentService._getSheets();
      const spreadsheetId = getSheetId();

      const meta = await sheets.spreadsheets.get({ 
        spreadsheetId, 
        fields: 'sheets.properties' 
      });

      const sheetsMeta = meta.data.sheets || [];
      const existingTabs = new Set(sheetsMeta.map(s => s.properties?.title).filter(Boolean));

      const requiredTabs = ['Appointments', 'Upcoming', 'Archive'];
      const tabsToCreate = requiredTabs.filter(tab => !existingTabs.has(tab));

      if (tabsToCreate.length === 0) {
        console.log('[AppointmentService] ✅ Both tabs already exist in Google Sheet (persistent in cloud)');
        return { status: 'tabs_already_exist', tabs: Array.from(existingTabs) };
      }

      const requests = tabsToCreate.map(title => ({
        addSheet: { properties: { title } },
      }));

      const addResp = await sheets.spreadsheets.batchUpdate({
        spreadsheetId,
        requestBody: { requests },
      });

      const createdTabs = [];
      for (const reply of addResp.data.replies || []) {
        const newTab = reply.addSheet?.properties?.title;
        if (newTab) {
          createdTabs.push(newTab);
          console.log(`[AppointmentService] 🆕 Created tab: "${newTab}" (now in Google Sheet permanently)`);
          
          // Add headers to the new tab
          await sheets.spreadsheets.values.update({
            spreadsheetId,
            range: `${newTab}!A1:J1`,
            valueInputOption: 'USER_ENTERED',
            requestBody: { values: [SHEET_HEADERS] },
          });

          // Apply Patient-type / Status dropdown validation to the new tab
          try {
            await AppointmentService.applyDropdownValidation(newTab);
          } catch (valErr) {
            console.warn(`[AppointmentService] ⚠️ Dropdown validation failed for "${newTab}":`, valErr.message);
          }
        }
      }

      return { 
        status: 'tabs_created',
        created: createdTabs,
        note: 'Tabs are now stored in Google Sheets (cloud) and will persist even if server crashes'
      };
    } catch (err) {
      console.error('[AppointmentService] ❌ ensureTabs failed:', err.message);
      return { status: 'error', error: err.message };
    }
  }

  /**
   * Apply dropdown data validation to a tab:
   *  - Column F (Patient type): Naya / Purana
   *  - Column H (Status): Pending / Treated / Cancelled
   * Google renders these as the colored-chip dropdown seen in the Sheets UI.
   * Safe to call repeatedly — it just overwrites the existing rule on those
   * columns, it never touches any data already in the cells.
   */
  static async applyDropdownValidation(tabName) {
    const sheets = await AppointmentService._getSheets();
    const spreadsheetId = getSheetId();

    const meta = await sheets.spreadsheets.get({ spreadsheetId, fields: 'sheets.properties' });
    const sheetMeta = (meta.data.sheets || []).find(s => s.properties?.title === tabName);
    if (!sheetMeta) {
      throw new Error(`Tab "${tabName}" not found — run ensureTabs() first`);
    }
    const sheetId = sheetMeta.properties.sheetId;

    const MAX_ROWS = 5000; // header + plenty of headroom for future rows

    const requests = [
      // Column F (index 5, 0-based) — Patient type
      {
        setDataValidation: {
          range: {
            sheetId,
            startRowIndex: 1, // skip header row
            endRowIndex: MAX_ROWS,
            startColumnIndex: 5,
            endColumnIndex: 6,
          },
          rule: {
            condition: {
              type: 'ONE_OF_LIST',
              values: [
                { userEnteredValue: 'Naya' },
                { userEnteredValue: 'Purana' },
              ],
            },
            showCustomUi: true, // renders as a dropdown chip in the cell
            strict: true,       // reject values outside the list
          },
        },
      },
      // Column H (index 7, 0-based) — Status
      {
        setDataValidation: {
          range: {
            sheetId,
            startRowIndex: 1,
            endRowIndex: MAX_ROWS,
            startColumnIndex: 7,
            endColumnIndex: 8,
          },
          rule: {
            condition: {
              type: 'ONE_OF_LIST',
              values: [
                { userEnteredValue: 'Pending' },
                { userEnteredValue: 'Treated' },
                { userEnteredValue: 'Cancelled' },
              ],
            },
            showCustomUi: true,
            strict: true,
          },
        },
      },
    ];

    await sheets.spreadsheets.batchUpdate({
      spreadsheetId,
      requestBody: { requests },
    });

    console.log(`[AppointmentService] ✅ Dropdown validation applied to "${tabName}" (Patient type + Status)`);
    return { status: 'validation_applied', tab: tabName };
  }

  /**
   * Apply dropdown validation to all three known tabs in one call.
   * Used for retrofitting an existing sheet that predates this feature.
   */
  static async applyDropdownValidationToAllTabs() {
    const results = {};
    for (const tab of ['Appointments', 'Upcoming', 'Archive']) {
      try {
        results[tab] = await AppointmentService.applyDropdownValidation(tab);
      } catch (err) {
        results[tab] = { status: 'error', error: err.message };
      }
    }
    return results;
  }

  /**
   * Get all rows from a specific tab
   */
  static async getRowsFromTab(tabName = 'Appointments') {
    try {
      const sheets = await AppointmentService._getSheets();
      const spreadsheetId = getSheetId();

      const res = await sheets.spreadsheets.values.get({
        spreadsheetId,
        range: `${tabName}!A:Z`,
      });

      return res.data.values || [];
    } catch (err) {
      console.warn(`[AppointmentService] Failed to get rows from tab "${tabName}":`, err.message);
      return [];
    }
  }

  /**
   * Get available slots for a specific date and tab
   * Returns count of booked slots for that date
   */
  static async getBookedSlotsCount(dateStr, tabName = 'Appointments') {
    try {
      const rows = await AppointmentService.getRowsFromTab(tabName);
      let booked = 0;
      for (let i = 1; i < rows.length; i++) { // Skip header (index 0)
        const row = rows[i] || [];
        if (AppointmentService.getDateFromRow(row) === dateStr) {
          booked++;
        }
      }
      return booked;
    } catch (err) {
      console.warn('[AppointmentService] Failed to count booked slots:', err.message);
      return 0;
    }
  }

  /**
   * Move all pending appointments from "Upcoming" tab to "Appointments" tab
   * Called at midnight (or daily startup) to promote tomorrow's bookings to today
   */
  static async moveUpcomingToAppointments() {
    try {
      const sheets = await AppointmentService._getSheets();
      const spreadsheetId = getSheetId();

      // Get all rows from Upcoming tab
      const upcomingRows = await AppointmentService.getRowsFromTab('Upcoming');
      if (upcomingRows.length <= 1) {
        console.log('[AppointmentService] No upcoming appointments to move.');
        return { moved: 0 };
      }

      // Collect non-header rows
      const rowsToMove = [];
      for (let i = 1; i < upcomingRows.length; i++) {
        const row = upcomingRows[i];
        if (row && Array.isArray(row)) {
          rowsToMove.push(row);
        }
      }

      if (rowsToMove.length === 0) {
        console.log('[AppointmentService] No rows to move from Upcoming.');
        return { moved: 0 };
      }

      // Append to Appointments tab
      await sheets.spreadsheets.values.append({
        spreadsheetId,
        range: 'Appointments!A:J',
        valueInputOption: 'USER_ENTERED',
        requestBody: {
          values: rowsToMove,
        },
      });

      // Delete all rows from Upcoming (keep header)
      const meta = await sheets.spreadsheets.get({ 
        spreadsheetId, 
        fields: 'sheets.properties' 
      });

      const upcomingSheetId = meta.data.sheets?.find(s => s.properties?.title === 'Upcoming')?.properties?.sheetId;
      if (typeof upcomingSheetId === 'number') {
        // Delete rows in descending order to avoid shifting
        const deleteRequests = [];
        for (let i = upcomingRows.length - 1; i >= 1; i--) {
          deleteRequests.push({
            deleteDimension: {
              range: {
                sheetId: upcomingSheetId,
                dimension: 'ROWS',
                startIndex: i,
                endIndex: i + 1,
              },
            },
          });
        }

        if (deleteRequests.length > 0) {
          await sheets.spreadsheets.batchUpdate({
            spreadsheetId,
            requestBody: { requests: deleteRequests },
          });
        }
      }

      console.log(`[AppointmentService] Moved ${rowsToMove.length} upcoming appointments to Appointments tab.`);
      return { moved: rowsToMove.length };
    } catch (err) {
      console.error('[AppointmentService] moveUpcomingToAppointments failed:', err.message);
      return { moved: 0, error: err.message };
    }
  }

  static generateId() {
    const date = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    return `APT-${date}-${Math.floor(Math.random() * 9000 + 1000)}`;
  }

  static normalizePhone(phone) {
    return String(phone || '').replace(/\D/g, '');
  }

  static formatSlotTiming(session, timeSlot) {
    return `${session}|${timeSlot}`;
  }

  static parseSlotTiming(slotTiming) {
    const value = String(slotTiming || '').trim();
    if (!value) return { session: '', timeSlot: '' };

    const [session, timeSlot] = value.split('|').map(part => part.trim());
    if (timeSlot) {
      return { session, timeSlot };
    }

    return { session: '', timeSlot: value };
  }

  static getDateFromRow(row) {
    if (!Array.isArray(row)) return '';
    return row[3] || '';  // Column D (index 3)
  }

  static getPhoneFromRow(row) {
    if (!Array.isArray(row)) return '';
    return row[2] || '';  // Column C (index 2)
  }

  static getStatusFromRow(row) {
    if (!Array.isArray(row)) return '';
    return row[7] || '';  // Column H (index 7)
  }

  static getSlotInfoFromRow(row) {
    if (!Array.isArray(row)) return { session: '', timeSlot: '', slotKey: '' };

    const slotTiming = AppointmentService.parseSlotTiming(row[4]);
    return {
      ...slotTiming,
      slotKey: slotTiming.session ? `${slotTiming.session}|${slotTiming.timeSlot}` : slotTiming.timeSlot,
    };
  }

  static toAppointmentObject(row) {
    if (!Array.isArray(row)) return null;
    if (row[0] === 'Appointment ID') return null;

    const slotInfo = AppointmentService.getSlotInfoFromRow(row);
    return {
      appointmentId: row[0] || '',
      name: row[1] || '',
      phone: row[2] || '',
      appointmentDate: row[3] || '',
      slotTiming: slotInfo.slotKey || '',
      session: slotInfo.session || '',
      timeSlot: slotInfo.timeSlot || '',
      patientType: row[5] || '',
      fee: row[6] || '',
      status: row[7] || '',
      slotBookingTimeline: row[8] || '',
      notes: row[9] || '',
    };
  }



  /**
   * Save a new appointment row.
   * @param {object} options - booking details
   * @param {string} options.name - patient name
   * @param {string} options.phone - phone number
   * @param {string} options.type - patient type (Naya/Purana)
   * @param {string} options.session - session type (Morning/Evening)
   * @param {string} options.timeSlot - time slot (e.g., "09:30")
   * @param {string} options.channel - booking channel
   * @param {string} options.language - language
   * @param {string} options.dateStr - appointment date (en-IN format)
   * @param {string} options.tab - which tab to save to ("Appointments" or "Upcoming")
   * @param {string} options.notes - additional notes
   */
  static async save({ name, phone, type, session, timeSlot, channel, language, dateStr, tab = 'Appointments', notes = '' }) {
    try {
      const sheets = await AppointmentService._getSheets();
      const spreadsheetId = getSheetId();
      const normalizedPhone = AppointmentService.normalizePhone(phone);
      const appointmentId = AppointmentService.generateId();

      if (!dateStr) {
        throw new Error('dateStr is required');
      }

      // Get existing rows from the target tab
      const tabRows = await AppointmentService.getRowsFromTab(tab);

      // Check for duplicate phone number on same date in the target tab
      // (cancelled appointments don't count as a duplicate — patient can rebook)
      const duplicateRow = tabRows.find(row => {
        if (!row || row[0] === 'Appointment ID') return false;
        const status = AppointmentService.getStatusFromRow(row).toLowerCase();
        if (status === 'cancelled') return false;
        return (
          AppointmentService.getDateFromRow(row) === dateStr &&
          AppointmentService.normalizePhone(AppointmentService.getPhoneFromRow(row)) === normalizedPhone
        );
      });

      if (duplicateRow) {
        return {
          ok: false,
          reason: 'duplicate_phone',
          message: 'This phone number already has an appointment booked for that date.',
        };
      }

      const bookedOn = new Date().toLocaleString('en-IN');
      const fee = type === 'Naya' ? 600 : 400;
      const slotTiming = AppointmentService.formatSlotTiming(session, timeSlot);

      await sheets.spreadsheets.values.append({
        spreadsheetId,
        range: `${tab}!A:J`,
        valueInputOption: 'USER_ENTERED',
        requestBody: {
          values: [[
            appointmentId,                    // A
            name,                             // B
            phone,                            // C
            dateStr,                          // D
            slotTiming,                       // E
            type,                             // F
            fee,                              // G
            'Pending',                        // H
            bookedOn,                         // I
            notes,                            // J
          ]],
        },
      });

      console.log(`✅ Saved to ${tab}: ${name} | ${dateStr} | ${session} ${timeSlot}`);
      return {
        ok: true,
        appointmentId,
        tab,
      };
    } catch (err) {
      console.warn('⚠️ Appointment save failed:', err.message);
      return {
        ok: false,
        reason: 'save_failed',
        message: err.message,
      };
    }
  }

  /**
   * Get all appointments from a tab for a specific date (en-IN format).
   * Defaults to "Appointments" (today's tab) — pass tab: 'Upcoming' for
   * tomorrow's bookings, otherwise slot-availability checks for tomorrow
   * will silently miss bookings that live in the "Upcoming" tab.
   */
  static async getAppointmentsForDate(dateStr, tab = 'Appointments') {
    const rows = await AppointmentService.getRowsFromTab(tab);
    return rows.filter(row => AppointmentService.getDateFromRow(row) === dateStr);
  }

  /**
   * Get pending appointments for a specific date (defaults to "Appointments" tab).
   */
  static async getPendingForDate(dateStr, tab = 'Appointments') {
    const all = await AppointmentService.getAppointmentsForDate(dateStr, tab);
    return all.filter(row => AppointmentService.getStatusFromRow(row).toLowerCase() === 'pending');
  }

  /**
   * Get all rows from "Appointments" tab (for dashboard use).
   */
  static async getAllRows() {
    return AppointmentService.getRowsFromTab('Appointments');
  }

  /**
   * Internal helper: find an appointment by ID across both "Appointments"
   * (today) and "Upcoming" (tomorrow) tabs and update its Status column.
   * Previously this only checked "Appointments", so admins couldn't
   * mark-treated/cancel a booking that hadn't migrated from "Upcoming" yet.
   */
  static async _updateStatusById(appointmentId, status) {
    const sheets = await AppointmentService._getSheets();
    const spreadsheetId = getSheetId();

    for (const tab of ['Appointments', 'Upcoming']) {
      const rows = await AppointmentService.getRowsFromTab(tab);
      const rowIndex = rows.findIndex(row => row[0] === appointmentId);
      if (rowIndex >= 0) {
        await sheets.spreadsheets.values.update({
          spreadsheetId,
          range: `${tab}!H${rowIndex + 1}`,
          valueInputOption: 'USER_ENTERED',
          requestBody: { values: [[status]] },
        });
        return true;
      }
    }

    return false;
  }

  /**
   * Mark an appointment as treated by ID (checks Appointments, then Upcoming).
   */
  static async markTreated(appointmentId) {
    return AppointmentService._updateStatusById(appointmentId, 'Treated');
  }

  /**
   * Cancel an appointment by ID (checks Appointments, then Upcoming).
   */
  static async cancelAppointment(appointmentId) {
    return AppointmentService._updateStatusById(appointmentId, 'Cancelled');
  }
}

module.exports = { AppointmentService };