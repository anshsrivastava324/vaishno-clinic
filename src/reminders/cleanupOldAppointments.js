'use strict';

// Load environment variables when this module is executed directly (helps one-off CLI runs)
require('dotenv').config();

/**
 * cleanupOldAppointments.js
 * -------------------------
 * Archive rows older than N days to an "Archive" sheet and delete them
 * from the main appointments tab. Uses the existing AppointmentService
 * Google Sheets client to perform operations.
 */

const { AppointmentService } = require('../sheets/appointmentService');
const { getSheetsClient, getSheetId } = require('../sheets/sheetsClient');

const DEFAULT_ARCHIVE_TAB = process.env.GOOGLE_SHEET_ARCHIVE_TAB || 'Archive';

function _parseIndianDate(dateStr) {
  if (!dateStr) return null;
  // Expecting formats like 'DD/MM/YYYY' or 'D/M/YYYY' produced by toLocaleDateString('en-IN')
  const parts = String(dateStr).trim().split(/[^0-9]+/).filter(Boolean);
  if (parts.length < 3) return null;
  let [d, m, y] = parts;
  d = parseInt(d, 10);
  m = parseInt(m, 10) - 1; // monthIndex
  y = parseInt(y, 10);
  if (y < 100) y += 2000;
  const dt = new Date(y, m, d);
  if (isNaN(dt.getTime())) return null;
  return dt;
}

async function archiveOldAppointments(days = 3, archiveTabName = DEFAULT_ARCHIVE_TAB) {
  try {
    const sheets = await AppointmentService._getSheets();
    const spreadsheetId = getSheetId();
    const rows = await AppointmentService.getRowsFromTab('Appointments');
    const tab = 'Appointments';

    const meta = await sheets.spreadsheets.get({ spreadsheetId, fields: 'sheets.properties' });
    const sheetsMeta = meta.data.sheets || [];
    const titleToId = {};
    for (const s of sheetsMeta) {
      const p = s.properties || {};
      titleToId[p.title] = p.sheetId;
    }

    if (!titleToId[archiveTabName]) {
      const addResp = await sheets.spreadsheets.batchUpdate({
        spreadsheetId,
        requestBody: {
          requests: [
            { addSheet: { properties: { title: archiveTabName } } },
          ],
        },
      });
      const added = addResp.data.replies?.[0]?.addSheet?.properties;
      if (added && added.title) {
        titleToId[added.title] = added.sheetId;
        console.log('[Cleanup] Created archive sheet:', added.title);
      }
    }

    if (!rows || rows.length <= 1) {
      console.log('[Cleanup] No rows older than ' + days + ' days.');
      return { archived: 0 };
    }

    const today = new Date();
    // Find candidate rows (data rows start at index 1 because index 0 is headers)
    const toArchive = [];
    for (let i = 1; i < rows.length; i++) {
      const row = rows[i] || [];
      const dateStr = AppointmentService.getDateFromRow(row);
      const dt = _parseIndianDate(dateStr);
      if (!dt) continue;
      // compute diff in days (date-only)
      const diff = Math.floor((today.setHours(0,0,0,0) - new Date(dt.getFullYear(), dt.getMonth(), dt.getDate()).getTime()) / (1000*60*60*24));
      if (diff > days) {
        toArchive.push({ rowIndex: i + 1, values: row }); // sheet row number = i+1
      }
    }

    if (toArchive.length === 0) {
      console.log('[Cleanup] No rows older than', days, 'days.');
      return { archived: 0 };
    }

    const archiveSheetId = titleToId[archiveTabName];
    if (!archiveSheetId) throw new Error('Archive sheet id not found/created');

    // Append rows to Archive sheet (preserve full row arrays)
    const archiveValues = toArchive.map(a => a.values.map(v => (v === undefined ? '' : v)));
    await sheets.spreadsheets.values.append({
      spreadsheetId,
      range: `${archiveTabName}!A:Z`,
      valueInputOption: 'USER_ENTERED',
      requestBody: { values: archiveValues },
    });

    // Delete rows from main sheet. Delete in descending order to avoid shifting indices
    const deleteRequests = [];
    // Find sheetId for main tab
    const mainSheetId = titleToId[tab];
    if (typeof mainSheetId === 'undefined' || mainSheetId === null) throw new Error('Main sheetId not found for tab: ' + tab);

    // Sort descending by rowIndex
    toArchive.sort((a, b) => b.rowIndex - a.rowIndex);
    for (const a of toArchive) {
      // deleteDimension uses 0-based indexes, and endIndex is exclusive
      const startIndex = a.rowIndex - 1;
      const endIndex = startIndex + 1;
      deleteRequests.push({
        deleteDimension: {
          range: { sheetId: mainSheetId, dimension: 'ROWS', startIndex, endIndex },
        },
      });
    }

    await sheets.spreadsheets.batchUpdate({
      spreadsheetId,
      requestBody: { requests: deleteRequests },
    });

    console.log(`[Cleanup] Archived and deleted ${toArchive.length} rows to '${archiveTabName}'.`);
    return { archived: toArchive.length };
  } catch (err) {
    console.error('[Cleanup] archiveOldAppointments failed:', err.message || err);
    return { archived: 0, error: err.message };
  }
}

/**
 * Purge archived appointments older than N days from the Archive tab.
 * (Keeps patients for 30 days in Archive before permanent deletion)
 * @param {number} retentionDays - how long to keep in archive (default 30)
 * @param {string} archiveTabName - name of archive sheet
 */
async function purgeOldArchivedAppointments(retentionDays = 30, archiveTabName = DEFAULT_ARCHIVE_TAB) {
  try {
    const sheets = await AppointmentService._getSheets();
    const spreadsheetId = getSheetId();

    const meta = await sheets.spreadsheets.get({ spreadsheetId, fields: 'sheets.properties' });
    const sheetsMeta = meta.data.sheets || [];
    const titleToId = {};
    for (const s of sheetsMeta) {
      const p = s.properties || {};
      titleToId[p.title] = p.sheetId;
    }

    // If archive tab doesn't exist, nothing to purge
    if (!titleToId[archiveTabName]) {
      console.log('[Purge] Archive tab not found. Skipping purge.');
      return { purged: 0 };
    }

    // Get all rows from archive
    const res = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: `${archiveTabName}!A:Z`,
    });

    const archivedRows = res.data.values || [];
    if (archivedRows.length <= 1) {
      console.log('[Purge] No data in archive tab.');
      return { purged: 0 };
    }

    const today = new Date();
    const toPurge = [];

    // Find rows older than retention period (skip header at index 0)
    for (let i = 1; i < archivedRows.length; i++) {
      const row = archivedRows[i] || [];
      const dateStr = AppointmentService.getDateFromRow(row);
      const dt = _parseIndianDate(dateStr);
      if (!dt) continue;

      const diff = Math.floor(
        (today.setHours(0, 0, 0, 0) - 
         new Date(dt.getFullYear(), dt.getMonth(), dt.getDate()).getTime()) / 
        (1000 * 60 * 60 * 24)
      );

      if (diff > retentionDays) {
        toPurge.push(i + 1); // sheet row number = i + 1
      }
    }

    if (toPurge.length === 0) {
      console.log(`[Purge] No archived rows older than ${retentionDays} days.`);
      return { purged: 0 };
    }

    // Delete in descending order to avoid index shifting
    const archiveSheetId = titleToId[archiveTabName];
    const deleteRequests = [];
    toPurge.sort((a, b) => b - a);

    for (const rowNum of toPurge) {
      const startIndex = rowNum - 1;
      const endIndex = startIndex + 1;
      deleteRequests.push({
        deleteDimension: {
          range: { sheetId: archiveSheetId, dimension: 'ROWS', startIndex, endIndex },
        },
      });
    }

    await sheets.spreadsheets.batchUpdate({
      spreadsheetId,
      requestBody: { requests: deleteRequests },
    });

    console.log(`[Purge] Permanently deleted ${toPurge.length} archived rows older than ${retentionDays} days.`);
    return { purged: toPurge.length };
  } catch (err) {
    console.error('[Purge] purgeOldArchivedAppointments failed:', err.message || err);
    return { purged: 0, error: err.message };
  }
}

module.exports = { archiveOldAppointments, purgeOldArchivedAppointments };

// ------------------------
// Scheduler: run daily at configured hour (IST)
// ─────────────────────────────────────────────
// 1. At MIDNIGHT (00:00): Move Upcoming → Appointments
// 2. At CLEANUP_HOUR: Archive old appointments + purge very old archived
// ─────────────────────────────────────────────
const SCHEDULE_HOUR = parseInt(process.env.CLEANUP_HOUR || '3', 10); // 0-23 IST
let _lastRunKey = null;
let _lastMidnightKey = null;

async function _maybeRunScheduled() {
  try {
    const now = new Date();
    const istOffset = 5.5 * 60 * 60 * 1000; // IST offset in ms
    const ist = new Date(now.getTime() + istOffset);
    const hour = ist.getUTCHours();
    const minute = ist.getUTCMinutes();
    const todayKey = ist.toISOString().slice(0, 10);

    // ─── MIDNIGHT (00:00 IST): Move Upcoming to Appointments ─────────────
    if (hour === 0 && minute === 0 && _lastMidnightKey !== todayKey) {
      _lastMidnightKey = todayKey;
      console.log(`[Midnight Scheduler] Migrating upcoming appointments to main tab at ${todayKey}`);
      const moveRes = await AppointmentService.moveUpcomingToAppointments();
      console.log('[Midnight Scheduler] Migration result:', moveRes);
    }

    // ─── CLEANUP_HOUR (configured hour): Archive old + Purge ──────────────
    if (hour === SCHEDULE_HOUR && minute === 0 && _lastRunKey !== todayKey) {
      _lastRunKey = todayKey;
      console.log(`[Cleanup Scheduler] Running scheduled cleanup for ${todayKey}`);
      
      // Step 1: Archive appointments older than 3 days
      const archiveRes = await archiveOldAppointments(3);
      console.log('[Cleanup Scheduler] Archive result:', archiveRes);
      
      // Step 2: Purge archived rows older than 30 days
      const purgeRes = await purgeOldArchivedAppointments(30);
      console.log('[Cleanup Scheduler] Purge result:', purgeRes);
    }
  } catch (err) {
    console.error('[Scheduler] error:', err.message || err);
  }
}

// Start a lightweight scheduler that checks every minute.
const _intervalId = setInterval(_maybeRunScheduled, 60 * 1000);

// Run once at startup (non-blocking)
setImmediate(() => { _maybeRunScheduled().catch(() => {}); });

// Expose stop for tests / controlled shutdown
module.exports.start = function() { return _intervalId; };
module.exports.stop = function() { clearInterval(_intervalId); };
