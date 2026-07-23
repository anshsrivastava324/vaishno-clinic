'use strict';

/**
 * applyDropdowns.js
 * ─────────────────────────────────────────────────────────────
 * One-off standalone script — run this locally to retrofit the
 * Patient-type (Naya/Purana) and Status (Pending/Treated/Cancelled)
 * dropdown validation onto your EXISTING Google Sheet tabs, without
 * needing to redeploy or wait on Render.
 *
 * Usage:
 *   1. Put this file in your project's `src/` folder (same level as
 *      server.js), so it can reach the same node_modules.
 *   2. Make sure your local .env has GOOGLE_SERVICE_ACCOUNT_EMAIL,
 *      GOOGLE_PRIVATE_KEY, and GOOGLE_SHEET_ID set (same values as Render).
 *   3. Run:  node applyDropdowns.js
 * ─────────────────────────────────────────────────────────────
 */

require('dotenv').config();
const { google } = require('googleapis');

const TABS = ['Appointments', 'Upcoming', 'Archive'];
const MAX_ROWS = 5000;

async function getSheetsClient() {
  const auth = new google.auth.GoogleAuth({
    credentials: {
      client_email: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
      private_key: process.env.GOOGLE_PRIVATE_KEY?.replace(/\\n/g, '\n'),
    },
    scopes: ['https://www.googleapis.com/auth/spreadsheets'],
  });
  const client = await auth.getClient();
  return google.sheets({ version: 'v4', auth: client });
}

function buildValidationRequests(sheetId) {
  return [
    // Column F (index 5) — Patient type
    {
      setDataValidation: {
        range: {
          sheetId,
          startRowIndex: 1,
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
          showCustomUi: true,
          strict: true,
        },
      },
    },
    // Column H (index 7) — Status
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
}

async function main() {
  const spreadsheetId = process.env.GOOGLE_SHEET_ID;
  if (!spreadsheetId) {
    console.error('❌ GOOGLE_SHEET_ID missing from .env');
    process.exit(1);
  }

  const sheets = await getSheetsClient();

  const meta = await sheets.spreadsheets.get({ spreadsheetId, fields: 'sheets.properties' });
  const titleToId = {};
  for (const s of meta.data.sheets || []) {
    titleToId[s.properties.title] = s.properties.sheetId;
  }

  for (const tabName of TABS) {
    const sheetId = titleToId[tabName];
    if (typeof sheetId !== 'number') {
      console.warn(`⚠️  Tab "${tabName}" not found — skipping.`);
      continue;
    }

    try {
      await sheets.spreadsheets.batchUpdate({
        spreadsheetId,
        requestBody: { requests: buildValidationRequests(sheetId) },
      });
      console.log(`✅ Dropdown validation applied to "${tabName}"`);
    } catch (err) {
      console.error(`❌ Failed on "${tabName}":`, err.message);
    }
  }

  console.log('\nDone. Refresh the Google Sheet tab in your browser to see the dropdown chips.');
}

main().catch(err => {
  console.error('❌ Script failed:', err.message);
  process.exit(1);
});