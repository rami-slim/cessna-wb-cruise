/** @OnlyCurrentDoc */
// Limits this script to this one spreadsheet: it cannot open any other file or service in the account.
/**
 * Shared people and profiles for the Cessna Weight and Balance and Cruise Power app.
 *
 * Lives in the Google Sheet (Extensions → Apps Script) and is deployed as a web app:
 * "Execute as: Me", "Who has access: Anyone". The sheet itself stays private.
 * Every request must carry the passphrase. The first device that connects chooses it;
 * only a salted hash is kept, in Script Properties. To change the passphrase, delete
 * PASS_HASH in Project Settings → Script Properties and connect again.
 *
 * Keep the same deployment when updating this code (Deploy → Manage deployments →
 * Edit → New version) so the web app address in the app never changes.
 */
var PEOPLE = 'People', PROFILES = 'Profiles';
var PEOPLE_HEAD = ['Name', 'Weight (lb)', 'Updated'];
var PROFILE_HEAD = ['Profile', 'Pilot', 'Front passenger', 'Rear passenger 1', 'Rear passenger 2', 'Baggage A or 1 (lb)', 'Baggage B or 2 (lb)'];
var SEATS = ['pilot', 'pax', 'rear1', 'rear2'];

function doGet() { return out_({ ok: false, error: 'This address is for the Cessna app. Open the app to connect.' }); }

function doPost(e) {
  var req;
  try { req = JSON.parse(e.postData.contents); } catch (err) { return out_({ ok: false, error: 'Bad request.' }); }
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var props = PropertiesService.getScriptProperties();
    var salt = props.getProperty('SALT');
    if (!salt) { salt = Utilities.getUuid(); props.setProperty('SALT', salt); }
    var key = String(req.key || '');
    var given = hash_(salt, key), stored = props.getProperty('PASS_HASH');
    if (!stored) {
      if (key.length < 8) return out_({ ok: false, error: 'Choose a passphrase of at least 8 characters.' });
      props.setProperty('PASS_HASH', given);
    } else if (given !== stored) {
      Utilities.sleep(1500);
      return out_({ ok: false, error: 'Wrong passphrase.' });
    }
    if (req.action === 'write') write_(req.data || {});
    return out_({ ok: true, data: read_() });
  } finally {
    lock.releaseLock();
  }
}

function hash_(salt, key) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + '|' + key, Utilities.Charset.UTF_8);
  return Utilities.base64Encode(bytes);
}

function out_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function sheet_(name, head) {
  var ss = SpreadsheetApp.getActive(), sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  if (sh.getLastRow() === 0) { sh.appendRow(head); sh.setFrozenRows(1); sh.getRange(1, 1, 1, head.length).setFontWeight('bold'); }
  return sh;
}

function rows_(sh, width) {
  var n = sh.getLastRow() - 1;
  if (n < 1) return [];
  return sh.getRange(2, 1, n, width).getValues().filter(function (r) { return String(r[0]).trim() !== ''; });
}

function iso_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, 'UTC', 'yyyy-MM-dd');
  return String(v || '');
}

function read_() {
  var people = rows_(sheet_(PEOPLE, PEOPLE_HEAD), 3).map(function (r) {
    return { name: String(r[0]).trim(), w: String(r[1]), d: iso_(r[2]) };
  });
  var names = {};
  people.forEach(function (p) { names[p.name.toLowerCase()] = p.name; });
  var profiles = rows_(sheet_(PROFILES, PROFILE_HEAD), 7).map(function (r) {
    var seats = {};
    SEATS.forEach(function (k, i) {
      var v = String(r[1 + i]).trim(), who = names[v.toLowerCase()];
      seats[k] = who ? { who: who, w: '' } : { who: 'Custom', w: v === '' ? '' : String(Number(v) || 0) };
    });
    return { name: String(r[0]).trim(), seats: seats, bagA: String(r[5] === '' ? '0' : r[5]), bagB: String(r[6] === '' ? '0' : r[6]) };
  });
  return { people: people, profiles: profiles };
}

function write_(data) {
  var sh = sheet_(PEOPLE, PEOPLE_HEAD);
  var people = (data.people || []).map(function (p) {
    return [String(p.name), Number(p.w) || 0, p.d ? new Date(p.d + 'T12:00:00Z') : new Date()];
  });
  replace_(sh, people, 3);
  if (people.length) sh.getRange(2, 3, people.length, 1).setNumberFormat('mmm d, yyyy');
  var pr = (data.profiles || []).map(function (p) {
    var row = [String(p.name)];
    SEATS.forEach(function (k) {
      var s = (p.seats || {})[k] || {};
      row.push(s.who && s.who !== 'Custom' ? s.who : (s.w === '' || s.w == null ? '' : Number(s.w) || 0));
    });
    row.push(Number(p.bagA) || 0, Number(p.bagB) || 0);
    return row;
  });
  replace_(sheet_(PROFILES, PROFILE_HEAD), pr, 7);
}

function replace_(sh, rows, width) {
  var last = sh.getLastRow();
  if (last > 1) sh.getRange(2, 1, last - 1, width).clearContent();
  if (rows.length) sh.getRange(2, 1, rows.length, width).setValues(rows);
}

/** One-time setup: names the file and tabs. Safe to run again. Add people in the sheet or the app. */
function setup() {
  var ss = SpreadsheetApp.getActive();
  ss.rename('Cessna app — people and profiles');
  var first = ss.getSheets()[0];
  if (!ss.getSheetByName(PEOPLE)) first.setName(PEOPLE);
  sheet_(PEOPLE, PEOPLE_HEAD).autoResizeColumns(1, 3);
  sheet_(PROFILES, PROFILE_HEAD);
}
