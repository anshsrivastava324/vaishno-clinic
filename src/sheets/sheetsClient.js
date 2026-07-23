'use strict';

const { google } = require('googleapis');

let cachedSheetsClient = null;

async function getSheetsClient() {
  if (cachedSheetsClient) return cachedSheetsClient;

  const auth = new google.auth.GoogleAuth({
    credentials: {
      client_email: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
      private_key: process.env.GOOGLE_PRIVATE_KEY?.replace(/\\n/g, '\n'),
    },
    scopes: ['https://www.googleapis.com/auth/spreadsheets'],
  });

  const client = await auth.getClient();
  cachedSheetsClient = google.sheets({ version: 'v4', auth: client });
  return cachedSheetsClient;
}

function getSheetId() {
  const sheetId = process.env.GOOGLE_SHEET_ID;
  if (!sheetId) throw new Error('GOOGLE_SHEET_ID is missing in environment');
  return sheetId;
}

module.exports = { getSheetsClient, getSheetId };
