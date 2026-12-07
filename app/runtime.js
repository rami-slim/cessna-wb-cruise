// Renders the design templates (app/generated.js) with Preact.
// Template syntax: {{path}} lookups, <sc-if value>, <sc-for list as>, and onX event attributes.
(function () {
  'use strict';
  var h = preact.h, render = preact.render, Fragment = preact.Fragment;
  var STORE_KEY = 'cessna-wb-cruise.state.v2';
  var WIDE_MIN = 1024, WIDE_DESIGN = 1180, PHONE_MAX = 480;
  var HOLE = /\{\{\s*([^}]+?)\s*\}\}/g, WHOLE = /^\{\{\s*([^}]+?)\s*\}\}$/;

  function lookup(path, scope) {
    if (path === 'true') return true;
    if (path === 'false') return false;
    if (/^-?\d+(\.\d+)?$/.test(path)) return Number(path);
    var parts = path.split('.'), v = scope[parts[0]];
    for (var i = 1; i < parts.length; i++) { if (v == null) return undefined; v = v[parts[i]]; }
    return v;
  }
  function value(str, scope) {
    var m = WHOLE.exec(str);
    if (m) return lookup(m[1], scope);
    return str.replace(HOLE, function (_, p) { var v = lookup(p, scope); return v == null ? '' : String(v); });
  }
  function textOf(str, scope) {
    if (str.indexOf('{{') < 0) return str;
    return str.replace(HOLE, function (_, p) { var v = lookup(p, scope); return v == null ? '' : String(v); });
  }
  var EVENT_NAMES = { onDoubleClick: 'onDblClick' };

  function build(node, scope, out) {
    if (typeof node === 'string') { out.push(textOf(node, scope)); return; }
    var tag = node[0], attrs = node[1], kids = node[2], i;
    // Conditional and repeated blocks always occupy one slot (a fragment, or null when hidden),
    // so showing or hiding a block never shifts its neighbours. Without this, a field could be
    // rebuilt while you type in it, which closes the keyboard on iPhone and iPad.
    if (tag === 'sc-if') {
      if (!lookup(WHOLE.exec(attrs.value)[1], scope)) { out.push(null); return; }
      var shown = [];
      for (i = 0; i < kids.length; i++) build(kids[i], scope, shown);
      out.push(h.apply(null, [Fragment, null].concat(shown)));
      return;
    }
    if (tag === 'sc-for') {
      var list = lookup(WHOLE.exec(attrs.list)[1], scope) || [], as = attrs.as, items = [];
      for (var j = 0; j < list.length; j++) {
        var s = Object.create(scope), one = [];
        s[as] = list[j];
        for (i = 0; i < kids.length; i++) build(kids[i], s, one);
        items.push(h.apply(null, [Fragment, { key: j }].concat(one)));
      }
      out.push(h.apply(null, [Fragment, null].concat(items)));
      return;
    }
    var props = {}, isText = tag === 'input' || tag === 'textarea';
    for (var name in attrs) {
      if (name.indexOf('hint-') === 0) continue;
      var v = value(attrs[name], scope);
      if (name.slice(0, 2) === 'on' && name.length > 2) {
        if (typeof v !== 'function') continue;
        if (isText && name === 'onChange') name = 'onInput';
        props[EVENT_NAMES[name] || name] = v;
        continue;
      }
      if (isText && name === 'value') {
        // controlled text field that never fights the person typing in it
        var want = v == null ? '' : String(v);
        props.ref = function (el) { if (el && document.activeElement !== el && el.value !== want) el.value = want; };
        continue;
      }
      props[name] = v;
    }
    var children = [];
    for (i = 0; i < kids.length; i++) build(kids[i], scope, children);
    out.push(h.apply(null, [tag, props].concat(children)));
  }

  // ---- state that survives reloads and layout switches ----
  function loadSaved() { try { return JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); } catch (e) { return null; } }
  function save(state) {
    try {
      var copy = {};
      for (var k in state) if (k !== 'screen' && k !== 'refFrom' && k !== 'peopleFrom' && k !== 'syncPass' && k !== 'flPass' && k !== 'flFull' && k !== 'undo') copy[k] = state[k];
      localStorage.setItem(STORE_KEY, JSON.stringify(copy));
    } catch (e) {}
  }

  var mount = document.getElementById('app'), comp = null, layoutKey = null, queued = false;

  window.DCLogic.onChange = function (c) { if (c !== comp) return; save(c.state); schedule(); if (window.CessnaSync) window.CessnaSync.changed(); };

  function schedule() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(function () { queued = false; draw(); });
  }
  function draw() {
    var L = window.DC_LAYOUTS[layoutKey], out = [];
    build(L.template, comp.renderVals(), out);
    applyAppearance(comp.state.appearance || 'auto');
    render(out[0], mount);
    // maps are drawn into the spots the templates mark, after the page itself is drawn
    if (window.CessnaFlights) window.CessnaFlights.mount();
  }
  // ?layout=phone, ?layout=portrait or ?layout=wide forces a layout (handy for checking the phone layout on a desktop)
  var FORCED = (/[?&]layout=(phone|wide|portrait)/.exec(location.search) || [])[1];
  // the page around the app (status bar, side margins) follows the in-app appearance choice
  var lastAppearance = null;
  function applyAppearance(mode) {
    if (mode === lastAppearance) return;
    lastAppearance = mode;
    document.documentElement.setAttribute('data-appearance', mode);
    var metas = document.querySelectorAll('meta[name="theme-color"]');
    for (var i = 0; i < metas.length; i++) {
      var own = metas[i].getAttribute('data-color') || metas[i].getAttribute('content');
      metas[i].setAttribute('data-color', own);
      metas[i].setAttribute('content', mode === 'light' ? '#f3f5f8' : mode === 'dark' ? '#0b0f14' : own);
    }
  }
  // phone under 700 wide; iPad portrait (taller than wide) and narrow windows get the one-column
  // iPad layout; iPad landscape and desktop get the two-column layout
  function pickLayout() {
    var w = window.innerWidth, h = window.innerHeight;
    if (FORCED) return FORCED;
    if (w < 700) return 'phone';
    return (h > w || w < WIDE_MIN) ? 'portrait' : 'wide';
  }
  function fit() {
    var w = window.innerWidth;
    mount.className = layoutKey;
    if (layoutKey === 'wide' && w < WIDE_DESIGN) {
      var z = w / WIDE_DESIGN;
      mount.style.zoom = z;
      mount.style.height = 'calc(100dvh / ' + z + ')';
    } else {
      mount.style.zoom = '';
      mount.style.height = '';
    }
    mount.style.maxWidth = layoutKey === 'phone' ? PHONE_MAX + 'px' : '';
  }
  function start(key) {
    var prev = comp ? comp.state : null;
    layoutKey = key;
    comp = new window.DC_LAYOUTS[key].Component({});
    if (prev) Object.assign(comp.state, prev);
    else {
      var saved = loadSaved();
      if (saved) { for (var k in saved) if (k in comp.state) comp.state[k] = saved[k]; }
      else {
        // first launch: the design's sample people and profiles are not carried into the app
        comp.state.roster = []; comp.state.profiles = []; comp.state.profile = '';
        var seats = {}; for (var sk in comp.state.seats) seats[sk] = { who: 'Custom', w: '' };
        comp.state.seats = seats;
      }
      comp.state.screen = 'tail';
    }
    render(null, mount);
    fit();
    draw();
  }

  // ---- shared list in the owner's Google Sheet (see sheet/Code.gs) ----
  // The connection lives under its own storage key, which must never be renamed, so app
  // updates and layout changes never disconnect a device.
  window.CessnaApp = { state: function () { return comp ? comp.state : null; }, redraw: function () { if (comp) schedule(); } };
  var SYNC_KEY = 'cessna-wb-cruise.sync';
  var sync = (function () {
    var conf = null, baseline = null, timer = null, busy = false;
    try { conf = JSON.parse(localStorage.getItem(SYNC_KEY) || 'null'); } catch (e) {}
    function keep() { try { if (conf) localStorage.setItem(SYNC_KEY, JSON.stringify(conf)); else localStorage.removeItem(SYNC_KEY); } catch (e) {} }
    function local() {
      return { people: (comp.state.roster || []).map(function (r) { return { name: r.name, w: String(r.w), d: r.d || '' }; }),
               profiles: comp.state.profiles || [] };
    }
    function sig(d) { return JSON.stringify(d); }
    function clock() { return new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); }
    function show(on, status, msg) {
      comp.state.sync = { on: on, status: status || '', msg: msg || '' };
      schedule();
    }
    var SYNCED = '. Changes here are saved to the sheet; edits made in the sheet appear when the app opens.';
    function call(action, data) {
      return fetch(conf.url, { method: 'POST', body: JSON.stringify({ key: conf.key, action: action, data: data }) })
        .then(function (r) { return r.json(); });
    }
    function adopt(remote) {
      comp.state.roster = (remote.people || []).map(function (p) { return { name: p.name, w: String(p.w), d: p.d || '' }; });
      comp.state.profiles = remote.profiles || [];
      baseline = sig(local());
      save(comp.state);
    }
    function fail(err) {
      busy = false;
      show(true, 'Using the copy on this device.', navigator.onLine === false ? 'Offline — changes will be saved to the sheet when you are back online.' : 'Could not reach the sheet — will try again.');
    }
    function push() {
      if (!conf || busy) return;
      busy = true;
      call('write', local()).then(function (res) {
        busy = false;
        if (!res.ok) return show(true, '', res.error);
        conf.dirty = false; keep(); adopt(res.data); show(true, 'Synced at ' + clock() + SYNCED);
      }).catch(fail);
    }
    function pull() {
      if (!conf || busy) return;
      if (conf.dirty) return push();
      busy = true;
      call('read').then(function (res) {
        busy = false;
        if (!res.ok) return show(true, '', res.error);
        adopt(res.data); show(true, 'Synced at ' + clock() + SYNCED);
      }).catch(fail);
    }
    function changed() {
      if (!conf || baseline === null) return;
      if (sig(local()) === baseline) return;
      conf.dirty = true; keep();
      clearTimeout(timer); timer = setTimeout(push, 1200);
    }
    window.CessnaSync = {
      connect: function (url, key) {
        if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url)) return show(false, '', 'Paste the full sheet script address, ending in /exec.');
        if (!key || key.length < 8) return show(false, '', 'The passphrase needs at least 8 characters.');
        conf = { url: url, key: key, dirty: false };
        show(false, '', 'Connecting…');
        busy = true;
        call('read').then(function (res) {
          busy = false;
          if (!res.ok) { conf = null; return show(false, '', res.error); }
          // keep anyone added on this device that the sheet does not have yet
          var mine = local(), names = {};
          (res.data.people || []).forEach(function (p) { names[p.name.toLowerCase()] = 1; });
          var extraPeople = mine.people.filter(function (p) { return !names[p.name.toLowerCase()]; });
          var pnames = {};
          (res.data.profiles || []).forEach(function (p) { pnames[p.name.toLowerCase()] = 1; });
          var extraProfiles = mine.profiles.filter(function (p) { return !pnames[p.name.toLowerCase()]; });
          keep();
          comp.state.syncPass = '';
          adopt(res.data);
          if (extraPeople.length || extraProfiles.length) {
            comp.state.roster = comp.state.roster.concat(extraPeople);
            comp.state.profiles = comp.state.profiles.concat(extraProfiles);
            conf.dirty = true; keep(); push();
          }
          show(true, 'Synced at ' + clock() + SYNCED);
        }).catch(function () { conf = null; busy = false; show(false, '', 'Could not reach that address. Check it and your connection.'); });
      },
      syncNow: function () { pull(); },
      conf: function () { return conf ? { url: conf.url, key: conf.key } : null; },
      disconnect: function () { conf = null; baseline = null; keep(); show(false, '', ''); },
      changed: changed,
      start: function () {
        if (!conf) { comp.state.sync = { on: false, status: '', msg: '' }; return; }
        baseline = conf.dirty ? '' : sig(local());
        show(true, 'Using the copy on this device.');
        pull();
      }
    };
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') pull(); });
    window.addEventListener('online', pull);
    return window.CessnaSync;
  })();
  // Number fields: a tap starts a fresh entry. The current value shows faintly as a hint and
  // comes back if nothing is typed. Works the same on iPhone, iPad and desktop.
  function isNumberField(el) {
    return el && el.tagName === 'INPUT' && (el.type === 'number' || el.inputMode === 'decimal' || el.inputMode === 'numeric');
  }
  document.addEventListener('focusin', function (e) {
    var el = e.target;
    if (!isNumberField(el) || el.value === '') return;
    el.setAttribute('data-was', el.value);
    el.setAttribute('data-hint', el.getAttribute('placeholder') || '');
    el.setAttribute('placeholder', el.value);
    el.value = '';
  });
  document.addEventListener('focusout', function (e) {
    var el = e.target;
    if (!isNumberField(el) || !el.hasAttribute('data-was')) return;
    if (el.value === '') el.value = el.getAttribute('data-was');
    var hint = el.getAttribute('data-hint');
    if (hint) el.setAttribute('placeholder', hint); else el.removeAttribute('placeholder');
    el.removeAttribute('data-was'); el.removeAttribute('data-hint');
  });
  // Swipe from the left edge to go back (iPhone and iPad), like a native app. The screen follows
  // the finger; past about a third of the width, or with a quick flick, it goes back.
  (function () {
    var EDGE = 28, sx = 0, sy = 0, t0 = 0, dx = 0, active = false, decided = false;
    function backButton() {
      var b = mount.querySelector('button[aria-label="Back"]');
      if (b) return b;
      var all = mount.querySelectorAll('button');
      for (var i = 0; i < all.length; i++) if (/^\s*Airplanes\s*$/.test(all[i].textContent)) return all[i];
      return null;
    }
    function setX(x, animate) {
      mount.style.transition = animate ? 'transform .2s ease-out' : 'none';
      mount.style.transform = x ? 'translateX(' + x + 'px)' : '';
      mount.style.boxShadow = x ? '-8px 0 24px rgba(0,0,0,.35)' : '';
    }
    document.addEventListener('touchstart', function (e) {
      if (e.touches.length !== 1) return;
      var t = e.touches[0];
      active = t.clientX <= EDGE && !!backButton();
      decided = false; sx = t.clientX; sy = t.clientY; t0 = Date.now(); dx = 0;
    }, { passive: true });
    document.addEventListener('touchmove', function (e) {
      if (!active) return;
      var t = e.touches[0], mx = t.clientX - sx, my = t.clientY - sy;
      if (!decided) {
        if (Math.abs(mx) < 8 && Math.abs(my) < 8) return;
        decided = true;
        if (mx <= 0 || Math.abs(my) > mx) { active = false; return; }
      }
      dx = Math.max(0, mx);
      setX(dx, false);
      e.preventDefault();
    }, { passive: false });
    function end() {
      if (!active) return;
      active = false;
      var w = window.innerWidth, fast = dx > 40 && dx / Math.max(1, Date.now() - t0) > 0.5;
      if (dx > w / 3 || fast) {
        var b = backButton();
        setX(w, true);
        setTimeout(function () { if (b) b.click(); setX(0, false); }, 180);
      } else setX(0, true);
      dx = 0;
    }
    document.addEventListener('touchend', end, { passive: true });
    document.addEventListener('touchcancel', end, { passive: true });
  })();

  // pressed look on every button: shown on touch, kept at least 140 ms so quick taps are visible
  document.addEventListener('touchstart', function () {}, { passive: true });
  document.addEventListener('pointerdown', function (e) {
    var b = e.target.closest && e.target.closest('button');
    if (!b) return;
    var t0 = Date.now();
    b.classList.add('is-pressed');
    function up() {
      document.removeEventListener('pointerup', up, true);
      document.removeEventListener('pointercancel', up, true);
      setTimeout(function () { b.classList.remove('is-pressed'); }, Math.max(0, 140 - (Date.now() - t0)));
    }
    document.addEventListener('pointerup', up, true);
    document.addEventListener('pointercancel', up, true);
  }, true);

  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {});

  start(pickLayout());
  sync.start();
  window.addEventListener('resize', function () {
    var key = pickLayout();
    if (key !== layoutKey) start(key); else fit();
  });

  // Updates: the app always opens from the copy on the device (so it works offline) and checks
  // for a newer version in the background. When one has downloaded, a bar offers to reload.
  function showUpdateBar() {
    if (document.getElementById('update-bar')) return;
    var bar = document.createElement('button');
    bar.id = 'update-bar';
    bar.type = 'button';
    bar.textContent = 'Update ready — tap to reload';
    bar.addEventListener('click', function () { location.reload(); });
    document.body.appendChild(bar);
  }
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    var hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(function (reg) {
      document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') reg.update().catch(function () {}); });
    }).catch(function () {});
    // a new version took over: only offer the reload if an older version was running
    navigator.serviceWorker.addEventListener('controllerchange', function () { if (hadController) showUpdateBar(); hadController = true; });
  }
})();
