// Recent Flights: talks to the sheet script (which holds the FlightAware key), keeps the flight
// list and paths on the device, draws FlightAware-style maps on OpenFreeMap data, follows
// airplanes in the air every 5 seconds, and saves a picture of every new flight's map so it
// can be seen offline.
(function () {
  'use strict';
  var KEY = 'cessna-wb-cruise.flights';   // { fkey, data: { tail: {...} }, paths: { id: {p, g} }, snaps: { id: 1 } }
  var SNAP_CACHE = 'cessna-flight-maps';
  var SNAP_V = 2;   // raise to redraw every saved map picture (2: curved paths). Old pictures stay until replaced.
  var KEEP_MS = 56 * 864e5;
  var LIVE_MS = 5000;
  var store = { fkey: null, data: {}, paths: {}, snaps: {} };
  try { var s = JSON.parse(localStorage.getItem(KEY) || 'null'); if (s) store = Object.assign(store, s); } catch (e) {}
  var status = {};          // tail → { loading, msg }
  var live = {};            // tail → { pos, at, path: [[lon,lat],...], gone }
  function keep() { try { localStorage.setItem(KEY, JSON.stringify(store)); } catch (e) {} }
  function redraw() { if (window.CessnaApp) window.CessnaApp.redraw(); }
  function conf() { return window.CessnaSync && window.CessnaSync.conf ? window.CessnaSync.conf() : null; }
  function post(body) {
    var c = conf();
    body.key = c.key; body.fkey = body.fkey || store.fkey;
    return fetch(c.url, { method: 'POST', body: JSON.stringify(body) }).then(function (r) { return r.json(); });
  }
  function setStatus(tail, o) { status[tail] = Object.assign({}, status[tail] || {}, o); redraw(); }

  function flightsOf(tail) { var d = store.data[tail]; return d ? d.flights || [] : []; }
  function find(id) {
    for (var t in store.data) { var l = flightsOf(t); for (var i = 0; i < l.length; i++) if (l[i].id === id) return { tail: t, f: l[i] }; }
    return null;
  }

  // ---------- data ----------
  function open(tail, opts) {
    opts = opts || {};
    if (!conf() || !store.fkey) return;
    if (navigator.onLine === false) { setStatus(tail, { loading: false, msg: 'Offline — showing the flights saved on this device.' }); return; }
    setStatus(tail, { loading: true, msg: '' });
    var have = flightsOf(tail).filter(function (f) { return store.paths[f.id]; }).map(function (f) { return f.id; });
    post({ action: 'flights', tail: tail, have: have, refresh: !!opts.force }).then(function (res) {
      if (!res.ok) {
        if (/flights passphrase/i.test(res.error || '')) { store.fkey = null; keep(); }
        return setStatus(tail, { loading: false, msg: res.error || 'Could not load flights.' });
      }
      var d = res.data;
      d.flights.forEach(function (f) { if (f.path) { store.paths[f.id] = f.path; delete f.path; } });
      store.data[tail] = { flights: d.flights, updated: d.updated, spent: d.spent, cap: d.cap };
      prune(); keep();
      setStatus(tail, { loading: false, msg: d.msg || '' });
      snapshots(d.flights);
    }).catch(function () {
      setStatus(tail, { loading: false, msg: navigator.onLine === false ? 'Offline — showing the flights saved on this device.' : 'Could not reach the sheet — showing saved flights.' });
    });
  }
  function prune() {
    var keepIds = {}, cut = Date.now() - KEEP_MS;
    Object.keys(store.data).forEach(function (t) {
      store.data[t].flights = flightsOf(t).filter(function (f) { return new Date(f.off).getTime() >= cut; });
      store.data[t].flights.forEach(function (f) { keepIds[f.id] = 1; });
    });
    Object.keys(store.paths).forEach(function (id) { if (!keepIds[id]) delete store.paths[id]; });
    Object.keys(store.snaps).forEach(function (id) {
      if (keepIds[id]) return;
      delete store.snaps[id];
      if (window.caches) caches.open(SNAP_CACHE).then(function (c) { c.delete('snap/' + id); });
    });
  }

  // ---------- paths ----------
  function decode(pg) {
    var v = String(pg.p || '').split(','), pts = [], x = 0, y = 0;
    for (var i = 0; i + 1 < v.length; i += 2) { x += +v[i]; y += +v[i + 1]; pts.push([x / 1e4, y / 1e4]); }
    var gaps = {}; String(pg.g || '').split(',').forEach(function (g) { if (g !== '') gaps[+g] = 1; });
    return { pts: pts, gaps: gaps };
  }
  function far(a, b) { return Math.abs(a[0] - b[0]) * Math.cos(a[1] * Math.PI / 180) + Math.abs(a[1] - b[1]) > 0.004; }
  // solid segments where the airplane was seen; dashed across gaps and to airports it was not seen at
  // Bend the line smoothly through every reported position (a centripetal Catmull-Rom curve), the way
  // FlightAware draws tracks, instead of a sharp corner at each report. Every reported point stays on the line.
  function smooth(line) {
    line = line.filter(function (p, i) { return !i || p[0] !== line[i - 1][0] || p[1] !== line[i - 1][1]; });
    if (line.length < 3) return line;
    var k = Math.cos(line[0][1] * Math.PI / 180), out = [line[0]], STEPS = 8;
    function P(i) { var p = line[Math.max(0, Math.min(line.length - 1, i))]; return [p[0] * k, p[1]]; }
    function tj(t, a, b) { return t + Math.max(Math.sqrt(Math.hypot(b[0] - a[0], b[1] - a[1])), 1e-9); }
    for (var i = 0; i < line.length - 1; i++) {
      var p0 = P(i - 1), p1 = P(i), p2 = P(i + 1), p3 = P(i + 2);
      if (i === 0) p0 = [2 * p1[0] - p2[0], 2 * p1[1] - p2[1]];
      if (i === line.length - 2) p3 = [2 * p2[0] - p1[0], 2 * p2[1] - p1[1]];
      var t0 = 0, t1 = tj(t0, p0, p1), t2 = tj(t1, p1, p2), t3 = tj(t2, p2, p3);
      for (var s = 1; s <= STEPS; s++) {
        var t = t1 + (t2 - t1) * s / STEPS, q = [];
        for (var c = 0; c < 2; c++) {
          var a1 = (t1 - t) / (t1 - t0) * p0[c] + (t - t0) / (t1 - t0) * p1[c];
          var a2 = (t2 - t) / (t2 - t1) * p1[c] + (t - t1) / (t2 - t1) * p2[c];
          var a3 = (t3 - t) / (t3 - t2) * p2[c] + (t - t2) / (t3 - t2) * p3[c];
          var b1 = (t2 - t) / (t2 - t0) * a1 + (t - t0) / (t2 - t0) * a2;
          var b2 = (t3 - t) / (t3 - t1) * a2 + (t - t1) / (t3 - t1) * a3;
          q.push((t2 - t) / (t2 - t1) * b1 + (t - t1) / (t2 - t1) * b2);
        }
        out.push(s === STEPS ? line[i + 1] : [q[0] / k, q[1]]);
      }
    }
    return out;
  }
  function shapes(f, pts, gaps, liveMode) {
    var solid = [], dashed = [], cur = [];
    for (var i = 0; i < pts.length; i++) {
      cur.push(pts[i]);
      if (gaps[i] && i + 1 < pts.length) { solid.push(cur); cur = []; dashed.push([pts[i], pts[i + 1]]); }
    }
    if (cur.length > 1) solid.push(cur);
    solid = solid.map(smooth);
    var dep = f.from && f.from.ll, arr = f.to && f.to.ll;
    if (dep && pts.length && far(dep, pts[0])) dashed.push([dep, pts[0]]);
    if (!liveMode && arr && pts.length && far(arr, pts[pts.length - 1])) dashed.push([pts[pts.length - 1], arr]);
    function fc(lines) { return { type: 'FeatureCollection', features: lines.map(function (l) { return { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: l } }; }) }; }
    var aps = [];
    function short(c) { return String(c || '').replace(/^K(?=[A-Z]{3}$)/, ''); }
    if (dep) aps.push({ type: 'Feature', properties: { c: short(f.from.code) }, geometry: { type: 'Point', coordinates: dep } });
    if (arr && !liveMode) aps.push({ type: 'Feature', properties: { c: short(f.to.code) }, geometry: { type: 'Point', coordinates: arr } });
    return { solid: fc(solid), dashed: fc(dashed), airports: { type: 'FeatureCollection', features: aps } };
  }
  function bounds(f, pts) {
    var all = pts.slice();
    if (f.from && f.from.ll) all.push(f.from.ll);
    if (f.to && f.to.ll && !f.enroute) all.push(f.to.ll);
    if (!all.length) return null;
    var x0 = 180, x1 = -180, y0 = 90, y1 = -90;
    all.forEach(function (p) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); });
    var half = 0.1; // at least 12 nautical miles across
    var cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, k = Math.cos(cy * Math.PI / 180);
    if (y1 - y0 < 2 * half) { y0 = cy - half; y1 = cy + half; }
    if ((x1 - x0) * k < 2 * half) { x0 = cx - half / k; x1 = cx + half / k; }
    return [[x0, y0], [x1, y1]];
  }

  // ---------- map style: OpenFreeMap data in FlightAware's colors ----------
  var C = { land: '#2b5885', water: '#0f3a68', urban: '#356592', road: '#4f7dab', motor: '#6a95bf', label: '#b5cbe0', halo: '#1d446e',
            rail: '#3f6c98', runway: '#8fb0d0', border: '#6d93ba', path: '#3ef23e', key: '#ffe600', keyHalo: '#08223f' };
  var stylePromise = null;
  function faStyle() {
    if (stylePromise) return stylePromise;
    stylePromise = fetch('https://tiles.openfreemap.org/styles/positron').then(function (r) { return r.json(); }).then(function (st) {
      var keepL = [];
      st.layers.forEach(function (l) {
        var id = l.id, p = l.paint = l.paint || {}, lay = l.layout = l.layout || {};
        if (id === 'background') { p['background-color'] = C.land; return keepL.push(l); }
        if (id === 'water') { p['fill-color'] = C.water; p['fill-opacity'] = 1; return keepL.push(l); }
        if (id === 'waterway') { p['line-color'] = C.water; return keepL.push(l); }
        if (id === 'landuse_residential') { p['fill-color'] = C.urban; p['fill-opacity'] = 1; p['fill-outline-color'] = C.urban; return keepL.push(l); }
        if (/^(park|landcover_wood|building|road_area_pier|road_pier|highway_path|railway|tunnel)/.test(id)) return;
        if (/^aeroway/.test(id)) { if (l.type === 'line') p['line-color'] = C.runway; else p['fill-color'] = C.urban; return keepL.push(l); }
        if (/landcover_(ice|glacier)/.test(id)) { p['fill-color'] = '#3f6d99'; return keepL.push(l); }
        if (l.type === 'line' && /highway|road|bridge/.test(id)) {
          if (/casing/.test(id)) return;
          p['line-color'] = /motorway/.test(id) ? C.motor : C.road; if (/minor/.test(id)) p['line-opacity'] = 0.55; return keepL.push(l);
        }
        if (l.type === 'line' && /boundary/.test(id)) { p['line-color'] = C.border; return keepL.push(l); }
        if (l.type === 'symbol') {
          if (/^label_(city|town|village|state|city_capital)/.test(id)) { p['text-color'] = C.label; p['text-halo-color'] = C.halo; p['text-halo-width'] = 1; return keepL.push(l); }
          if (/water_name/.test(id)) { p['text-color'] = '#7ea4ca'; p['text-halo-width'] = 0; return keepL.push(l); }
          if (id === 'airport') { p['text-color'] = '#e3ecf5'; p['text-halo-color'] = C.halo; lay['text-field'] = ['coalesce', ['get', 'iata'], ['get', 'icao'], ['get', 'ref']]; lay['text-size'] = 10; delete lay['icon-image']; return keepL.push(l); }
          return;
        }
        if (l.type === 'line') { p['line-color'] = C.rail; p['line-opacity'] = 0.4; return keepL.push(l); }
      });
      st.layers = keepL;
      return st;
    }).catch(function (e) { stylePromise = null; throw e; });
    return stylePromise;
  }
  // FlightAware-like scale bar and zoom buttons on the dark blue map
  var css = document.createElement('style');
  css.textContent = '.maplibregl-ctrl-scale{background:rgba(8,34,63,.55)!important;color:#d7e3ee!important;border-color:#d7e3ee!important;font:10px system-ui,sans-serif!important}' +
    '.maplibregl-ctrl-group{background:rgba(8,34,63,.75)!important}.maplibregl-ctrl-group button .maplibregl-ctrl-icon{filter:invert(1)}.maplibregl-ctrl-group button+button{border-top-color:#2b5885!important}';
  document.head.appendChild(css);
  var libPromise = null;
  function lib() {
    if (window.maplibregl) return Promise.resolve();
    if (libPromise) return libPromise;
    libPromise = new Promise(function (res, rej) {
      var css = document.createElement('link'); css.rel = 'stylesheet'; css.href = 'vendor/maplibre-gl.css'; document.head.appendChild(css);
      var s = document.createElement('script'); s.src = 'vendor/maplibre-gl.js'; s.onload = res; s.onerror = function () { libPromise = null; rej(); };
      document.head.appendChild(s);
    });
    return libPromise;
  }
  var CESSNA = '<svg xmlns="http://www.w3.org/2000/svg" width="34" height="34" viewBox="-21 -21 42 42"><path d="M-18.4,-4.4 Q-19.9,-3.6 -19.4,-1.8 Q-19,-0.7 -17.8,-0.9 L-3,1.6 L3,1.6 L17.8,-0.9 Q19,-0.7 19.4,-1.8 Q19.9,-3.6 18.4,-4.4 L3,-5 L-3,-5 Z M0,-11 Q2.5,-11 2.5,-8 L2.3,-1 L1.3,12 L-1.3,12 L-2.3,-1 L-2.5,-8 Q-2.5,-11 0,-11 Z M-6.4,13.6 Q-6.4,11.6 -4.1,11.7 L4.1,11.7 Q6.4,11.6 6.4,13.6 Q6.4,15.6 4.1,15.5 L-4.1,15.5 Q-6.4,15.6 -6.4,13.6 Z" transform="translate(0.9,1.3)" fill="#000" fill-opacity=".35" stroke="#000" stroke-opacity=".35" stroke-width="2.2" stroke-linejoin="round"/><path d="M-18.4,-4.4 Q-19.9,-3.6 -19.4,-1.8 Q-19,-0.7 -17.8,-0.9 L-3,1.6 L3,1.6 L17.8,-0.9 Q19,-0.7 19.4,-1.8 Q19.9,-3.6 18.4,-4.4 L3,-5 L-3,-5 Z M0,-11 Q2.5,-11 2.5,-8 L2.3,-1 L1.3,12 L-1.3,12 L-2.3,-1 L-2.5,-8 Q-2.5,-11 0,-11 Z M-6.4,13.6 Q-6.4,11.6 -4.1,11.7 L4.1,11.7 Q6.4,11.6 6.4,13.6 Q6.4,15.6 4.1,15.5 L-4.1,15.5 Q-6.4,15.6 -6.4,13.6 Z" fill="#111" stroke="#111" stroke-width="2.2" stroke-linejoin="round"/><path d="M-18.4,-4.4 Q-19.9,-3.6 -19.4,-1.8 Q-19,-0.7 -17.8,-0.9 L-3,1.6 L3,1.6 L17.8,-0.9 Q19,-0.7 19.4,-1.8 Q19.9,-3.6 18.4,-4.4 L3,-5 L-3,-5 Z" fill="#f7d23b"/><path d="M0,-11 Q2.5,-11 2.5,-8 L2.3,-1 L1.3,12 L-1.3,12 L-2.3,-1 L-2.5,-8 Q-2.5,-11 0,-11 Z" fill="#f7d23b"/><path d="M-6.4,13.6 Q-6.4,11.6 -4.1,11.7 L4.1,11.7 Q6.4,11.6 6.4,13.6 Q6.4,15.6 4.1,15.5 L-4.1,15.5 Q-6.4,15.6 -6.4,13.6 Z" fill="#f7d23b"/></svg>';
  var ATTRIB = '© OpenFreeMap © OpenMapTiles © OpenStreetMap';

  // Draw a flight on a new map inside el. Resolves with the map once everything has drawn.
  function draw(el, f, pg, opts) {
    var d = decode(pg || {}), sh = shapes(f, d.pts, d.gaps, !!opts.live), b = bounds(f, d.pts);
    return Promise.all([lib(), faStyle()]).then(function (r) {
      var style = JSON.parse(JSON.stringify(r[1]));
      var m = new maplibregl.Map({ container: el, style: style, attributionControl: false, interactive: !!opts.interactive,
        preserveDrawingBuffer: !!opts.snapshot, fadeDuration: 0,
        bounds: b || [[-122.4, 47.3], [-122.0, 47.6]], fitBoundsOptions: { padding: opts.interactive ? 48 : 26 } });
      if (opts.interactive) m.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
      m.addControl(new maplibregl.ScaleControl({ unit: 'imperial', maxWidth: 90 }), 'bottom-left');
      return new Promise(function (res) {
        m.on('load', function () {
          m.addSource('solid', { type: 'geojson', data: sh.solid });
          m.addSource('dashed', { type: 'geojson', data: sh.dashed });
          m.addSource('aps', { type: 'geojson', data: sh.airports });
          m.addLayer({ id: 'dashed', type: 'line', source: 'dashed', paint: { 'line-color': C.path, 'line-width': 1.8, 'line-dasharray': [2, 2] } });
          m.addLayer({ id: 'solid', type: 'line', source: 'solid', paint: { 'line-color': C.path, 'line-width': 2.3 }, layout: { 'line-join': 'round', 'line-cap': 'round' } });
          m.addLayer({ id: 'apdot', type: 'circle', source: 'aps', paint: { 'circle-radius': 3.6, 'circle-color': C.path, 'circle-stroke-color': C.keyHalo, 'circle-stroke-width': 1 } });
          m.addLayer({ id: 'aplabel', type: 'symbol', source: 'aps', layout: { 'text-field': ['get', 'c'], 'text-font': ['Noto Sans Bold'], 'text-size': 12.5, 'text-offset': [0.55, -0.9], 'text-anchor': 'left', 'text-allow-overlap': true },
            paint: { 'text-color': C.key, 'text-halo-color': C.keyHalo, 'text-halo-width': 1.6 } });
          m.once('idle', function () { res(m); });
        });
      });
    });
  }
  function attribution(el) {
    var a = document.createElement('div');
    a.textContent = ATTRIB;
    a.style.cssText = 'position:absolute;right:4px;bottom:3px;font:9px system-ui,sans-serif;color:#c9d8e6;background:rgba(8,34,63,.55);padding:1px 4px;border-radius:3px;pointer-events:none;z-index:2';
    el.appendChild(a);
  }

  // ---------- maps placed by the templates ----------
  // Templates mark map spots with data-flmap="<flight id>" (data-full on the full-screen one).
  var mounted = [];
  function mountAll() {
    mounted = mounted.filter(function (m) { if (document.body.contains(m.el)) return true; stop(m); return false; });
    var els = document.querySelectorAll('[data-flmap]');
    for (var i = 0; i < els.length; i++) {
      var el = els[i], id = el.getAttribute('data-flmap');
      if (!id || (el._fm && el._fm.id === id)) continue;
      if (el._fm) { stop(el._fm); mounted = mounted.filter(function (m) { return m !== el._fm; }); }
      var rec = { el: el, id: id, full: el.hasAttribute('data-full') };
      el._fm = rec; mounted.push(rec);
      start(rec);
    }
  }
  function stop(rec) { rec.dead = true; clearTimeout(rec.timer); if (rec.map) { try { rec.map.remove(); } catch (e) {} } }
  function holder(rec) {
    var h = document.createElement('div');
    h.style.cssText = 'position:absolute;inset:0;background:' + C.land;
    rec.el.style.position = rec.el.style.position || 'relative';
    rec.el.appendChild(h);
    return h;
  }
  function note(h, text) {
    var n = document.createElement('div');
    n.textContent = text;
    n.style.cssText = 'position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:16px;text-align:center;font:13px system-ui,sans-serif;color:#d7e3ee';
    h.appendChild(n);
  }
  function start(rec) {
    var hit = find(rec.id); if (!hit) return;
    var f = hit.f, h = holder(rec);
    if (f.enroute) return startLive(rec, hit.tail, f, h);
    var pg = store.paths[f.id];
    if (navigator.onLine === false || !pg) return showSnap(rec, f, h, pg ? 'Offline' : 'No path recorded for this flight.');
    draw(h, f, pg, { interactive: rec.full }).then(function (m) {
      if (rec.dead) return m.remove();
      rec.map = m; attribution(h);
      if (store.snaps[f.id] !== SNAP_V) snapshots([f]);
    }).catch(function () { showSnap(rec, f, h, 'The map could not load.'); });
  }
  function showSnap(rec, f, h, why) {
    if (!window.caches || !store.snaps[f.id]) return note(h, why === 'Offline' ? 'Offline — no saved map for this flight yet.' : why);
    caches.open(SNAP_CACHE).then(function (c) { return c.match('snap/' + f.id); }).then(function (r) { return r ? r.blob() : null; }).then(function (blob) {
      if (rec.dead) return;
      if (!blob) return note(h, 'Offline — no saved map for this flight yet.');
      var img = document.createElement('img');
      img.src = URL.createObjectURL(blob);
      img.alt = 'Saved map of this flight';
      img.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:' + (rec.full ? 'contain' : 'cover');
      h.appendChild(img);
      var tag = document.createElement('div'); tag.textContent = 'Saved map';
      tag.style.cssText = 'position:absolute;left:6px;top:6px;font:11px system-ui,sans-serif;color:#08223f;background:#ffe600;padding:1px 6px;border-radius:4px';
      h.appendChild(tag);
    });
  }

  // ---------- live flights ----------
  function startLive(rec, tail, f, h) {
    var L = live[tail] = live[tail] || { path: [], pos: null, gone: 0 };
    if (navigator.onLine === false) return note(h, 'Offline — the live map needs a connection.');
    var first = !L.path.length;
    post({ action: 'live', tail: tail, id: f.id, since: first ? 0 : 1 }).then(function (res) {
      if (rec.dead) return;
      if (!res.ok) return note(h, res.error || 'Live position not available.');
      if (res.data.path) L.path = decode(res.data.path).pts;
      take(L, res.data.pos);
      return draw(h, f, { p: '', g: '' }, { interactive: rec.full, live: true }).then(function (m) {
        if (rec.dead) return m.remove();
        rec.map = m; attribution(h);
        var icon = document.createElement('div'); icon.innerHTML = CESSNA; icon.style.lineHeight = '0';
        rec.marker = new maplibregl.Marker({ element: icon, rotationAlignment: 'map' });
        paint(rec, f, L, true);
        poll(rec, tail, f, L);
      });
    }).catch(function () { if (!rec.dead) note(h, 'Live position not available.'); });
  }
  function take(L, pos) {
    if (!pos) return;
    L.at = Date.now();
    if (pos.lat != null) {
      L.pos = pos; L.gone = pos.ground ? L.gone + 1 : 0;
      var last = L.path[L.path.length - 1];
      if (!last || last[0] !== pos.lon || last[1] !== pos.lat) L.path.push([pos.lon, pos.lat]);
    } else if (pos.gone) L.gone++;
    redraw();
  }
  function paint(rec, f, L, fit) {
    var m = rec.map; if (!m) return;
    var sh = shapes(f, L.path, {}, true);
    m.getSource('solid').setData(sh.solid); m.getSource('dashed').setData(sh.dashed); m.getSource('aps').setData(sh.airports);
    if (L.pos && L.pos.lat != null) rec.marker.setLngLat([L.pos.lon, L.pos.lat]).setRotation(L.pos.track || 0).addTo(m);
    if (fit) { var b = bounds(f, L.path.concat(L.pos && L.pos.lat != null ? [[L.pos.lon, L.pos.lat]] : [])); if (b) m.fitBounds(b, { padding: rec.full ? 48 : 30, duration: 0 }); }
  }
  function poll(rec, tail, f, L) {
    rec.timer = setTimeout(function () {
      if (rec.dead) return;
      if (document.visibilityState !== 'visible') return poll(rec, tail, f, L);
      post({ action: 'live', tail: tail, id: f.id, since: 1 }).then(function (res) {
        if (rec.dead || !res.ok) return;
        take(L, res.data.pos);
        // keep the airplane in view on the small map
        var b = rec.map.getBounds(), p = L.pos;
        paint(rec, f, L, !rec.full && p && p.lat != null && !b.contains([p.lon, p.lat]));
        if (L.gone >= 3) landed(tail);
      }).catch(function () {}).then(function () { if (!rec.dead && L.gone < 3) poll(rec, tail, f, L); });
    }, LIVE_MS);
  }
  var landTimers = {};
  function landed(tail) {
    if (landTimers[tail]) return;
    // FlightAware needs a minute or two to record the landing; ask once at 2 minutes, then a normal refresh at 6
    landTimers[tail] = [setTimeout(function () { open(tail, { force: true }); }, 120000),
                        setTimeout(function () { delete live[tail]; delete landTimers[tail]; open(tail); }, 360000)];
  }

  // ---------- saved map pictures for offline viewing ----------
  var snapQueue = [], snapping = false;
  function snapshots(list) {
    if (!window.caches || navigator.onLine === false) return;
    (list || []).forEach(function (f) { if (!f.enroute && store.paths[f.id] && store.snaps[f.id] !== SNAP_V && snapQueue.indexOf(f.id) < 0) snapQueue.push(f.id); });
    if (!snapping) nextSnap();
  }
  function nextSnap() {
    var id = snapQueue.shift(); if (!id) { snapping = false; return; }
    snapping = true;
    var hit = find(id); if (!hit || store.snaps[id] === SNAP_V) return nextSnap();
    var box = document.createElement('div');
    box.style.cssText = 'position:fixed;left:-2000px;top:0;width:360px;height:240px;pointer-events:none';
    document.body.appendChild(box);
    draw(box, hit.f, store.paths[id], { snapshot: true }).then(function (m) {
      var src = m.getCanvas(), cv = document.createElement('canvas');
      cv.width = src.width; cv.height = src.height;
      var g = cv.getContext('2d'), k = src.width / 360;
      g.drawImage(src, 0, 0);
      g.font = (9 * k) + 'px system-ui,sans-serif'; g.textAlign = 'right';
      var w = g.measureText(ATTRIB).width + 8 * k;
      g.fillStyle = 'rgba(8,34,63,.55)'; g.fillRect(cv.width - w - 4 * k, cv.height - 15 * k, w, 13 * k);
      g.fillStyle = '#c9d8e6'; g.fillText(ATTRIB, cv.width - 8 * k, cv.height - 5 * k);
      return new Promise(function (res) { cv.toBlob(function (b) { m.remove(); res(b); }, 'image/jpeg', 0.85); });
    }).then(function (blob) {
      if (!blob) return;
      return caches.open(SNAP_CACHE).then(function (c) { return c.put('snap/' + id, new Response(blob, { headers: { 'Content-Type': 'image/jpeg' } })); })
        .then(function () { store.snaps[id] = SNAP_V; keep(); });
    }).catch(function () {}).then(function () { box.remove(); setTimeout(nextSnap, 400); });
  }

  // ---------- what the templates see ----------
  window.CessnaFlights = {
    view: function (tail) {
      var c = conf(), st = status[tail] || {}, d = store.data[tail], L = live[tail];
      var data = d ? { updated: d.updated, spent: d.spent, cap: d.cap,
        flights: d.flights.map(function (f) { return Object.assign({}, f, { hasPath: !!store.paths[f.id] || f.hasPath }); }) } : null;
      return { linked: !!c, unlocked: !!(c && store.fkey), loading: !!st.loading, msg: st.msg || '', data: data,
        liveAge: L && L.at ? Math.max(0, Math.round((Date.now() - L.at) / 1000)) : null };
    },
    open: open,
    unlock: function (pass, tail) {
      if (!conf()) return setStatus(tail, { msg: 'Link this device to the shared list first, in People and Profiles.' });
      if (!pass || pass.length < 8) return setStatus(tail, { msg: 'The flights passphrase has at least 8 characters.' });
      setStatus(tail, { loading: true, msg: 'Checking…' });
      post({ action: 'funlock', tail: tail, fkey: pass }).then(function (res) {
        if (!res.ok) return setStatus(tail, { loading: false, msg: res.error || 'Could not unlock.' });
        store.fkey = pass; keep();
        setStatus(tail, { loading: false, msg: '' });
        open(tail);
      }).catch(function () { setStatus(tail, { loading: false, msg: 'Could not reach the sheet. Check your connection.' }); });
    },
    lock: function () { store.fkey = null; keep(); redraw(); },
    mount: mountAll
  };
  // refresh the counting "airborne so far" time while someone is looking at it
  setInterval(function () {
    var app = window.CessnaApp; if (!app) return;
    var st = app.state(); if (!st || st.screen !== 'flights') return;
    if (flightsOf(st.tail).some(function (f) { return f.enroute; })) redraw();
  }, 30000);
  setTimeout(function () {
    if (!store.fkey) return;
    Object.keys(store.data).forEach(function (t) { snapshots(flightsOf(t)); });
  }, 4000);
  document.addEventListener('visibilitychange', function () {
    var app = window.CessnaApp; if (document.visibilityState !== 'visible' || !app || !app.state()) return;
    if (app.state().screen === 'flights') open(app.state().tail);
  });
  window.addEventListener('online', function () { var app = window.CessnaApp; if (app && app.state().screen === 'flights') open(app.state().tail); });
})();
