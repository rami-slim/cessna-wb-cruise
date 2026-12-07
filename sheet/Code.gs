/** @OnlyCurrentDoc */
// Limits this script to this one spreadsheet: it cannot open any other file in the account.
// It may also call three outside addresses, listed in appsscript.json: FlightAware (flight
// times), adsb.fi and adsb.lol (flight paths and live positions), and the OurAirports list.
/**
 * Shared people and profiles, and recent flights, for the Cessna Weight and Balance and Cruise Power app.
 *
 * Lives in the Google Sheet (Extensions → Apps Script) and is deployed as a web app:
 * "Execute as: Me", "Who has access: Anyone". The sheet itself stays private.
 * Every request must carry the passphrase. The first device that connects chooses it;
 * only a salted hash is kept, in Script Properties. To change the passphrase, delete
 * PASS_HASH in Project Settings → Script Properties and connect again.
 *
 * Recent flights need a second passphrase (FLIGHTS_HASH, chosen the same way the first time
 * someone unlocks the tab) and the FlightAware key in Script Properties as FLIGHTAWARE_KEY.
 * FlightAware is asked at most once every 3 minutes per airplane and never more than
 * FA_MONTH_LIMIT times a calendar month. A daily timer (dailyFlights) keeps the log going
 * when nobody opens the app.
 *
 * Keep the same deployment when updating this code (Deploy → Manage deployments →
 * Edit → New version) so the web app address in the app never changes.
 */
var PEOPLE = 'People', PROFILES = 'Profiles', FLIGHTS = 'Flights', PATHS = 'Paths', AIRPORTS = 'Airports';
var PEOPLE_HEAD = ['Name', 'Weight (lb)', 'Updated'];
var PROFILE_HEAD = ['Profile', 'Pilot', 'Front passenger', 'Rear passenger 1', 'Rear passenger 2', 'Baggage A or 1 (lb)', 'Baggage B or 2 (lb)'];
var FLIGHT_HEAD = ['Airplane', 'FlightAware flight', 'From', 'From name', 'To', 'To name', 'Takeoff', 'Landing', 'Takeoff estimated', 'Landing estimated', 'Status', 'Updated'];
var PATH_HEAD = ['FlightAware flight', 'Path', 'Gaps', 'Source', 'Saved'];
var AIRPORT_HEAD = ['Code', 'Latitude', 'Longitude', 'Name'];
var SEATS = ['pilot', 'pax', 'rear1', 'rear2'];

// The three airplanes and their transponder (Mode S) addresses
var TAILS = { N5996J: 'a7c209', N1538V: 'a0d8d8', N80847: 'ab0299' };
var REUSE_MS = 3 * 60 * 1000;        // FlightAware answer reused for 3 minutes per airplane
var FA_MONTH_LIMIT = 900;            // hard stop: 900 lookups × $0.005 = $4.50
var FA_PER_MINUTE = 6;               // FlightAware's personal tier allows 10 a minute
var KEEP_DAYS = 56;                  // the app shows 8 weeks
var LIVE_CACHE_S = 5;                // one adsb.fi request per airplane per 5 seconds, however many devices watch

function doGet() { return out_({ ok: false, error: 'This address is for the Cessna app. Open the app to connect.' }); }

function doPost(e) {
  var req;
  try { req = JSON.parse(e.postData.contents); } catch (err) { return out_({ ok: false, error: 'Bad request.' }); }
  var props = PropertiesService.getScriptProperties();
  var bad = checkPass_(props, 'PASS_HASH', req.key, 'Wrong passphrase.');
  if (bad) return out_(bad);
  var a = req.action || 'read';
  if (a === 'read' || a === 'write') {
    var lock = LockService.getScriptLock();
    lock.waitLock(15000);
    try {
      if (a === 'write') write_(req.data || {});
      return out_({ ok: true, data: read_() });
    } finally { lock.releaseLock(); }
  }
  // everything below is Recent Flights and needs the flights passphrase too
  bad = checkPass_(props, 'FLIGHTS_HASH', req.fkey, 'Wrong flights passphrase.');
  if (bad) return out_(bad);
  var tail = String(req.tail || '');
  if (a === 'funlock') return out_({ ok: true });
  if (!TAILS[tail]) return out_({ ok: false, error: 'Unknown airplane.' });
  try {
    if (a === 'flights') return out_({ ok: true, data: flights_(tail, req.have || [], !!req.refresh) });
    if (a === 'live') return out_({ ok: true, data: live_(tail, Number(req.since) || 0) });
  } catch (err) {
    return out_({ ok: false, error: 'Flights are not available right now. ' + String(err && err.message || err).slice(0, 160) });
  }
  return out_({ ok: false, error: 'Unknown request.' });
}

// Trust on first use: the first passphrase given becomes the passphrase. Only a salted hash is kept.
function checkPass_(props, name, key, wrong) {
  var salt = props.getProperty('SALT');
  if (!salt) { salt = Utilities.getUuid(); props.setProperty('SALT', salt); }
  key = String(key || '');
  var given = hash_(salt, key), stored = props.getProperty(name);
  if (!stored) {
    if (key.length < 8) return { ok: false, error: 'Choose a passphrase of at least 8 characters.' };
    var lock = LockService.getScriptLock(); lock.waitLock(15000);
    try { if (!props.getProperty(name)) props.setProperty(name, given); else if (props.getProperty(name) !== given) return { ok: false, error: wrong }; }
    finally { lock.releaseLock(); }
    return null;
  }
  if (given !== stored) { Utilities.sleep(1500); return { ok: false, error: wrong }; }
  return null;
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

// ---------------- People and profiles ----------------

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

// ---------------- Recent flights ----------------

// Monthly FlightAware allowance, kept in Script Properties as "yyyy-MM:count".
function usage_() {
  var props = PropertiesService.getScriptProperties(), month = Utilities.formatDate(new Date(), 'UTC', 'yyyy-MM');
  var v = String(props.getProperty('FA_USAGE') || ''), parts = v.split(':');
  return { month: month, used: parts[0] === month ? Number(parts[1]) || 0 : 0 };
}
function count_() {
  var u = usage_();
  PropertiesService.getScriptProperties().setProperty('FA_USAGE', u.month + ':' + (u.used + 1));
  return u.used + 1;
}
// Per-minute guard so no device can hammer FlightAware.
function minuteOk_() {
  var c = CacheService.getScriptCache(), k = 'fa_min_' + Math.floor(Date.now() / 60000), n = Number(c.get(k) || 0);
  if (n >= FA_PER_MINUTE) return false;
  c.put(k, String(n + 1), 120);
  return true;
}

function askFlightAware_(tail) {
  var key = PropertiesService.getScriptProperties().getProperty('FLIGHTAWARE_KEY');
  if (!key) throw new Error('The FlightAware key is missing from Script Properties.');
  var res = UrlFetchApp.fetch('https://aeroapi.flightaware.com/aeroapi/flights/' + encodeURIComponent(tail) + '?max_pages=1',
    { headers: { 'x-apikey': key }, muteHttpExceptions: true });
  var code = res.getResponseCode();
  if (code === 429) throw new Error('FlightAware is busy; try again in a minute.');
  if (code !== 200) throw new Error('FlightAware answered ' + code + '.');
  return JSON.parse(res.getContentText()).flights || [];
}

function place_(a) {
  if (!a) return { code: '', name: '' };
  var code = a.code_icao || a.code_lid || a.code || '';
  if (/^L /.test(code)) code = ''; // a position, not an airport
  var name = a.name || (a.city ? 'Near ' + a.city : '');
  return { code: code, name: name };
}

// Refresh the log from FlightAware if the saved answer is older than the reuse window.
// Returns a message when the lookup was skipped for a reason the app should show.
function refresh_(tail, force) {
  var props = PropertiesService.getScriptProperties(), lastKey = 'FA_LAST_' + tail;
  var last = Number(props.getProperty(lastKey) || 0);
  if (!force && Date.now() - last < REUSE_MS) return '';
  if (usage_().used >= FA_MONTH_LIMIT) return 'This month\'s FlightAware allowance is used up. Showing saved flights; it resets on the 1st.';
  if (!minuteOk_()) return '';
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    // another request may have refreshed while this one waited
    if (!force && Date.now() - Number(props.getProperty(lastKey) || 0) < REUSE_MS) return '';
    count_();
    props.setProperty(lastKey, String(Date.now()));
    var list = askFlightAware_(tail);
    var sh = sheet_(FLIGHTS, FLIGHT_HEAD), rows = rows_(sh, FLIGHT_HEAD.length), at = {};
    rows.forEach(function (r, i) { at[r[1]] = i; });
    var now = new Date();
    list.forEach(function (f) {
      if (f.cancelled || (!f.actual_off && !f.actual_on)) return; // cancelled, or scheduled and not flown
      var from = place_(f.origin), to = place_(f.destination);
      var off = f.actual_off || f.estimated_off, on = f.actual_on || null, onEst = false;
      // FlightAware sometimes gives a lost flight ("result unknown") a landing equal to its takeoff
      if (on && off && new Date(on).getTime() - new Date(off).getTime() < 60000) on = null;
      if (!on && f.estimated_on && new Date(f.estimated_on).getTime() - new Date(off).getTime() > 60000 &&
          new Date(f.estimated_on).getTime() < Date.now() - 5 * 60000 && !/en route/i.test(f.status || '')) { on = f.estimated_on; onEst = true; }
      // keep a landing already worked out from the track
      var prev = f.fa_flight_id in at ? rows[at[f.fa_flight_id]] : null;
      if (!on && prev && prev[7] instanceof Date && prev[7].getTime() - new Date(off).getTime() > 60000) { on = prev[7]; onEst = true; }
      var row = [tail, f.fa_flight_id, from.code, from.name, to.code, to.name, off ? new Date(off) : '', on ? new Date(on) : '',
        f.actual_off ? '' : 'yes', onEst ? 'yes' : '', String(f.status || ''), now];
      if (f.fa_flight_id in at) rows[at[f.fa_flight_id]] = row; else { at[f.fa_flight_id] = rows.length; rows.push(row); }
    });
    rows.sort(function (a, b) { return new Date(b[6]) - new Date(a[6]); });
    replace_(sh, rows, FLIGHT_HEAD.length);
    if (rows.length) { sh.getRange(2, 7, rows.length, 2).setNumberFormat('ddd mmm d, h:mm am/pm'); sh.getRange(2, 12, rows.length, 1).setNumberFormat('mmm d, h:mm am/pm'); }
  } finally { lock.releaseLock(); }
  return '';
}

// One airplane's flights since cut, newest first. A landing no later than the takeoff means none is known.
function flightRows_(tail, cut) {
  var rows = rows_(sheet_(FLIGHTS, FLIGHT_HEAD), FLIGHT_HEAD.length).filter(function (r) { return r[0] === tail && r[6] instanceof Date && r[6].getTime() >= cut; });
  rows.forEach(function (r) { if (r[7] instanceof Date && r[7].getTime() - r[6].getTime() < 60000) r[7] = ''; });
  rows.sort(function (a, b) { return b[6] - a[6]; });
  return rows;
}

// Airport position [lon, lat] from the Airports tab, remembered for 6 hours.
function coord_(code) {
  if (!code) return null;
  var c = CacheService.getScriptCache(), k = 'ap_' + code, hit = c.get(k);
  if (hit) return hit === '-' ? null : JSON.parse(hit);
  var sh = SpreadsheetApp.getActive().getSheetByName(AIRPORTS), ll = null;
  if (sh) {
    var tries = [code, code.replace(/^K(?=[A-Z0-9]{3}$)/, '')];
    for (var i = 0; i < tries.length && !ll; i++) {
      var cell = sh.getRange('A:A').createTextFinder(tries[i]).matchEntireCell(true).findNext();
      if (cell) { var v = sh.getRange(cell.getRow(), 2, 1, 2).getValues()[0]; ll = [Number(v[1]), Number(v[0])]; }
    }
  }
  c.put(k, ll ? JSON.stringify(ll) : '-', 21600);
  return ll;
}

function flights_(tail, have, force) {
  var msg = refresh_(tail, force);
  var props = PropertiesService.getScriptProperties();
  var sh = sheet_(FLIGHTS, FLIGHT_HEAD), cut = Date.now() - KEEP_DAYS * 864e5;
  var rows = flightRows_(tail, cut);
  var paths = pathsFor_(tail, rows);
  var known = {}; (have || []).forEach(function (id) { known[id] = 1; });
  var flights = rows.map(function (r) {
    var on = r[7] instanceof Date ? r[7] : null;
    var enroute = !on && /en route/i.test(String(r[10])) && Date.now() - r[6].getTime() < 12 * 3600e3;
    var f = { id: String(r[1]), from: { code: String(r[2]), name: String(r[3]), ll: coord_(String(r[2])) },
      to: { code: String(r[4]), name: String(r[5]), ll: coord_(String(r[4])) },
      off: r[6].toISOString(), on: on ? on.toISOString() : null, offEst: r[8] === 'yes', onEst: r[9] === 'yes', enroute: enroute,
      hasPath: !!paths[r[1]] };
    if (paths[r[1]] && !known[r[1]]) f.path = paths[r[1]];
    return f;
  });
  var u = usage_();
  return { flights: flights, updated: new Date(Number(props.getProperty('FA_LAST_' + tail) || 0) || Date.now()).toISOString(),
    used: u.used, limit: FA_MONTH_LIMIT, msg: msg };
}

// ---------------- Flight paths (adsb.fi, adsb.lol as a fallback) ----------------

var TRACE_HOSTS = ['https://globe.adsb.fi', 'https://adsb.lol'];

// Past days come from the daily history files; the last 24 hours or so from the rolling file.
function traceUrls_(host, hex, days, recent) {
  var xx = hex.slice(-2), today = Utilities.formatDate(new Date(), 'UTC', 'yyyy-MM-dd');
  var urls = days.filter(function (d) { return d !== today; }).map(function (d) { return host + '/globe_history/' + d.replace(/-/g, '/') + '/traces/' + xx + '/trace_full_' + hex + '.json'; });
  if (recent) urls.push(host + '/data/traces/' + xx + '/trace_full_' + hex + '.json');
  return urls;
}
function parseTrace_(res) {
  if (res.getResponseCode() !== 200) return null;
  try { return JSON.parse(res.getContentText()); } catch (e) {}
  try { return JSON.parse(Utilities.ungzip(res.getBlob().setContentType('application/x-gzip')).getDataAsString()); } catch (e) { return null; }
}
// All trace points for these UTC days, merged and sorted: [[t, lon, lat], ...]
function tracePoints_(hex, days, recent) {
  var pts = [], seen = {};
  for (var h = 0; h < TRACE_HOSTS.length; h++) {
    var urls = traceUrls_(TRACE_HOSTS[h], hex, days, recent);
    var reqs = urls.map(function (u) { return { url: u, muteHttpExceptions: true, headers: { 'User-Agent': 'Cessna-WB-Cruise personal app' } }; });
    var got = 0;
    UrlFetchApp.fetchAll(reqs).forEach(function (res) {
      var tr = parseTrace_(res); if (!tr || !tr.trace) return; got++;
      tr.trace.forEach(function (p) { var t = tr.timestamp + p[0], k = Math.round(t); if (seen[k]) return; seen[k] = 1; pts.push([t, p[2], p[1], p[3]]); });
    });
    if (got) break;
  }
  pts.sort(function (a, b) { return a[0] - b[0]; });
  return pts;
}
// Compact path: a point every 10 seconds, whole numbers of 1/10,000 degree as differences.
function encodePath_(pts) {
  var out = [], gaps = [], px = 0, py = 0, lastT = -1e12, n = 0;
  pts.forEach(function (p) {
    if (p[0] - lastT < 10) return;
    if (n && p[0] - lastT > 60) gaps.push(n - 1);
    var x = Math.round(p[1] * 1e4), y = Math.round(p[2] * 1e4);
    out.push(x - px, y - py); px = x; py = y; lastT = p[0]; n++;
  });
  return { p: out.join(','), g: gaps.join(',') };
}
function days_(a, b) {
  var out = [], d = new Date(Date.UTC(a.getUTCFullYear(), a.getUTCMonth(), a.getUTCDate()));
  while (d.getTime() <= b.getTime()) { out.push(Utilities.formatDate(d, 'UTC', 'yyyy-MM-dd')); d = new Date(d.getTime() + 864e5); }
  return out;
}
// Saved paths for these flights; fetches up to 3 missing ones for flights that landed at least 10 minutes ago.
function pathsFor_(tail, rows) {
  var sh = sheet_(PATHS, PATH_HEAD), saved = {};
  rows_(sh, 4).forEach(function (r) { saved[r[0]] = { p: String(r[1]), g: String(r[2]) }; });
  // flights FlightAware lost: take the landing from the track (first time on the ground, or the signal lost for good)
  rows.filter(function (r) { return !(r[7] instanceof Date) && !/en route|no track/i.test(String(r[10])) && Date.now() - r[6].getTime() > 30 * 60000 && Date.now() - r[6].getTime() < 20 * 864e5; })
    .slice(0, 2).forEach(function (r) {
      // it landed before its next takeoff, if FlightAware knows of one
      var off = r[6], next = rows.filter(function (q) { return q[6] > off; }).map(function (q) { return q[6].getTime(); }).sort()[0];
      var end = new Date(Math.min(Date.now(), off.getTime() + 6 * 3600e3, next ? next - 60000 : Infinity)), recent = Date.now() - end.getTime() < 26 * 3600e3;
      var pts = tracePoints_(TAILS[tail], days_(new Date(off.getTime() - 120000), end), recent)
        .filter(function (p) { return p[0] >= off.getTime() / 1000 - 90 && p[0] <= end.getTime() / 1000; });
      var last = -1;
      for (var i = 0; i < pts.length; i++) {
        if (i && pts[i][0] - pts[i - 1][0] > 15 * 60) break;          // gone for a quarter of an hour: landed somewhere unseen
        last = i;
        if (pts[i][3] === 'ground' && pts[i][0] - off.getTime() / 1000 > 120) break;
      }
      if (last < 2) { noTrack_(r[1]); r[10] = String(r[10]) + ' (no track)'; return; }
      pts = pts.slice(0, last + 1);
      landedAt_(r[1], new Date(pts[last][0] * 1000));
      r[7] = new Date(pts[last][0] * 1000); r[9] = 'yes';
      var e = encodePath_(pts);
      dropPath_(sh, r[1]);
      sh.appendRow([r[1], e.p, e.g, 'adsb.fi, landing from the track', new Date()]);
      saved[r[1]] = e;
    });
  var todo = rows.filter(function (r) { return !saved[r[1]] && r[7] instanceof Date && Date.now() - r[7].getTime() > 10 * 60000 && Date.now() - r[7].getTime() < 20 * 864e5; }).slice(0, 3);
  todo.forEach(function (r) {
    var off = r[6], on = r[7], recent = Date.now() - on.getTime() < 26 * 3600e3;
    var pts = tracePoints_(TAILS[tail], days_(new Date(off.getTime() - 120000), new Date(on.getTime() + 120000)), recent);
    pts = pts.filter(function (p) { return p[0] >= off.getTime() / 1000 - 90 && p[0] <= on.getTime() / 1000 + 90; });
    if (pts.length < 3) return;
    var e = encodePath_(pts);
    sh.appendRow([r[1], e.p, e.g, 'adsb.fi', new Date()]);
    saved[r[1]] = e;
  });
  return saved;
}

function landedAt_(id, when) {
  var sh = sheet_(FLIGHTS, FLIGHT_HEAD), cell = sh.getRange('B:B').createTextFinder(String(id)).matchEntireCell(true).findNext();
  if (!cell) return;
  sh.getRange(cell.getRow(), 8).setValue(when).setNumberFormat('ddd mmm d, h:mm am/pm');
  sh.getRange(cell.getRow(), 10).setValue('yes');
}
function noTrack_(id) {
  var sh = sheet_(FLIGHTS, FLIGHT_HEAD), cell = sh.getRange('B:B').createTextFinder(String(id)).matchEntireCell(true).findNext();
  if (cell) { var c = sh.getRange(cell.getRow(), 11); c.setValue(String(c.getValue()) + ' (no track)'); }
}
function dropPath_(sh, id) {
  var cell = sh.getRange('A:A').createTextFinder(String(id)).matchEntireCell(true).findNext();
  if (cell) sh.deleteRow(cell.getRow());
}

// ---------------- Live position ----------------

// Current position from adsb.fi's live service (adsb.lol as a fallback), shared by every device for 5 seconds.
// since = 0 also returns today's path so far.
function live_(tail, since) {
  var hex = TAILS[tail], cache = CacheService.getScriptCache(), k = 'live_' + hex, hit = cache.get(k), pos;
  if (hit) pos = JSON.parse(hit);
  else {
    pos = null;
    var urls = ['https://opendata.adsb.fi/api/v2/icao/' + hex, 'https://api.adsb.lol/v2/icao/' + hex];
    for (var i = 0; i < urls.length && !pos; i++) {
      try {
        var res = UrlFetchApp.fetch(urls[i], { muteHttpExceptions: true });
        if (res.getResponseCode() !== 200) continue;
        var j = JSON.parse(res.getContentText()), ac = (j.ac || j.aircraft || [])[0];
        pos = ac && typeof ac.lat === 'number'
          ? { lon: ac.lon, lat: ac.lat, track: ac.track || ac.true_heading || 0, gs: ac.gs || 0, alt: ac.alt_baro, ground: ac.alt_baro === 'ground', seen: ac.seen_pos || 0, at: Date.now() }
          : { gone: true, at: Date.now() };
      } catch (e) {}
    }
    if (!pos) pos = { error: true, at: Date.now() };
    cache.put(k, JSON.stringify(pos), LIVE_CACHE_S);
  }
  var out = { pos: pos };
  if (!since) {
    var pk = 'livepath_' + hex, ph = cache.get(pk);
    if (ph) out.path = JSON.parse(ph);
    else {
      var pts = tracePoints_(hex, [], true).filter(function (p) { return p[0] > Date.now() / 1000 - 6 * 3600; });
      // only the current flight: back to the last time it was on the ground
      var startAt = 0;
      for (var n = pts.length - 1; n >= 0; n--) { if (pts[n][3] === 'ground') { startAt = n; break; } }
      out.path = encodePath_(pts.slice(startAt));
      try { cache.put(pk, JSON.stringify(out.path), 20); } catch (e) {}
    }
  }
  return out;
}

// ---------------- Daily run (time-driven trigger, about 3 am) ----------------

// Keeps the log complete when nobody opens the app: one FlightAware lookup per airplane,
// skipped if someone already refreshed it in the last 24 hours, then any missing paths.
function dailyFlights() {
  Object.keys(TAILS).forEach(function (tail) {
    var last = Number(PropertiesService.getScriptProperties().getProperty('FA_LAST_' + tail) || 0);
    try { if (Date.now() - last > 24 * 3600e3) refresh_(tail, true); } catch (e) { console.warn(tail + ': ' + e); }
    var rows = flightRows_(tail, Date.now() - 20 * 864e5);
    // a few rounds of up to 3 paths each, stopping once nothing new is found
    for (var i = 0, before = -1, n = 0; i < 5 && n !== before; i++) {
      before = n;
      try { n = Object.keys(pathsFor_(tail, rows)).length; } catch (e) { console.warn(tail + ' paths: ' + e); break; }
    }
  });
}

// ---------------- One-time setup ----------------

/** Names the file and tabs. Safe to run again. Add people in the sheet or the app. */
function setup() {
  var ss = SpreadsheetApp.getActive();
  ss.rename('Cessna app — people and profiles');
  var first = ss.getSheets()[0];
  if (!ss.getSheetByName(PEOPLE)) first.setName(PEOPLE);
  sheet_(PEOPLE, PEOPLE_HEAD).autoResizeColumns(1, 3);
  sheet_(PROFILES, PROFILE_HEAD);
  sheet_(FLIGHTS, FLIGHT_HEAD);
  sheet_(PATHS, PATH_HEAD);
}

/** Loads airport positions (United States, Canada, Mexico) from OurAirports into the Airports tab,
 *  so maps can mark the departure and arrival exactly. Run once; run again to refresh. */
function setupAirports() {
  var csv = UrlFetchApp.fetch('https://raw.githubusercontent.com/davidmegginson/ourairports-data/main/airports.csv').getContentText();
  var rows = Utilities.parseCsv(csv), head = rows[0], ix = {};
  head.forEach(function (h, i) { ix[h] = i; });
  var out = [];
  for (var i = 1; i < rows.length; i++) {
    var r = rows[i];
    if (!/airport|seaplane_base/.test(r[ix.type]) || /closed|heliport/.test(r[ix.type])) continue;
    if (['US', 'CA', 'MX'].indexOf(r[ix.iso_country]) < 0) continue;
    var codes = {};
    [r[ix.gps_code], r[ix.local_code], r[ix.ident], r[ix.icao_code]].forEach(function (c) { if (c) codes[c] = 1; });
    Object.keys(codes).forEach(function (c) { out.push([c, Number(r[ix.latitude_deg]), Number(r[ix.longitude_deg]), r[ix.name]]); });
  }
  var sh = sheet_(AIRPORTS, AIRPORT_HEAD);
  replace_(sh, out, 4);
  return out.length;
}
