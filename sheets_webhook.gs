/**
 * Reddit lead finder → Google Sheet.
 *
 * Setup (about 3 minutes):
 *  1. Create a Google Sheet. Menu: Extensions → Apps Script.
 *  2. Delete the sample code, paste this whole file, click Save.
 *  3. Deploy → New deployment → gear icon → Web app.
 *       Execute as: Me
 *       Who has access: Anyone
 *     Click Deploy, allow the permissions, copy the Web app URL (ends in /exec).
 *  4. Put that URL in the GitHub secret SHEETS_WEBHOOK_URL.
 *
 * "Anyone" means anyone who has the URL can add rows, so keep it secret like a
 * password. It can only append leads; it can't read or delete your sheet.
 *
 * If you edit this script later: Deploy → Manage deployments → edit (pencil)
 * → Version: New version → Deploy. The URL stays the same.
 */

const SHEET_NAME = 'Leads';
const HEADERS = [
  'Found at', 'Score', 'Subreddit', 'Title', 'Need', 'Why', 'Author',
  'Post', 'Draft reply', 'Status', 'Notes', 'Post ID',
];
const STATUSES = ['new', 'replied', 'in talks', 'won', 'lost', 'skip'];

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const d = JSON.parse(e.postData.contents);
    if (!d.id || !d.url) return json_({ ok: false, error: 'missing id or url' });

    const sheet = getSheet_();
    const idCol = HEADERS.indexOf('Post ID') + 1;
    const last = sheet.getLastRow();
    if (last > 1) {
      const dup = sheet.getRange(2, idCol, last - 1, 1)
        .createTextFinder(String(d.id)).matchEntireCell(true).findNext();
      if (dup) return json_({ ok: true, duplicate: true });
    }

    sheet.appendRow([
      new Date(d.found_at || Date.now()),
      d.score === null || d.score === undefined ? '' : Number(d.score),
      safe_('r/' + d.subreddit),
      safe_(d.title),
      safe_(d.need),
      safe_(d.reason),
      safe_('u/' + d.author),
      safe_(d.url),
      safe_(d.reply),
      'new',
      '',
      safe_(d.id),
    ]);
    const row = sheet.getLastRow();
    sheet.getRange(row, HEADERS.indexOf('Status') + 1).setDataValidation(
      SpreadsheetApp.newDataValidation().requireValueInList(STATUSES, true).build()
    );
    return json_({ ok: true, duplicate: false });
  } catch (err) {
    return json_({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

// Open the web app URL in a browser to check the deployment works.
function doGet() {
  return json_({ ok: true, message: 'Lead sheet webhook is running.' });
}

function getSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) sheet = ss.insertSheet(SHEET_NAME);
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(HEADERS);
    sheet.getRange(1, 1, 1, HEADERS.length).setFontWeight('bold');
    sheet.setFrozenRows(1);
    sheet.setColumnWidth(HEADERS.indexOf('Title') + 1, 320);
    sheet.setColumnWidth(HEADERS.indexOf('Draft reply') + 1, 420);
  }
  return sheet;
}

// Reddit text is untrusted: a title starting with "=" would run as a formula.
function safe_(v) {
  const s = v === null || v === undefined ? '' : String(v);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
