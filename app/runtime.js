// Renders the design templates (app/generated.js) with Preact.
// Template syntax: {{path}} lookups, <sc-if value>, <sc-for list as>, and onX event attributes.
(function () {
  'use strict';
  var h = preact.h, render = preact.render;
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
    if (tag === 'sc-if') {
      if (lookup(WHOLE.exec(attrs.value)[1], scope)) for (i = 0; i < kids.length; i++) build(kids[i], scope, out);
      return;
    }
    if (tag === 'sc-for') {
      var list = lookup(WHOLE.exec(attrs.list)[1], scope) || [], as = attrs.as;
      for (var j = 0; j < list.length; j++) {
        var s = Object.create(scope); s[as] = list[j];
        for (i = 0; i < kids.length; i++) build(kids[i], s, out);
      }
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
      for (var k in state) if (k !== 'screen' && k !== 'refFrom') copy[k] = state[k];
      localStorage.setItem(STORE_KEY, JSON.stringify(copy));
    } catch (e) {}
  }

  var mount = document.getElementById('app'), comp = null, layoutKey = null, queued = false;

  window.DCLogic.onChange = function (c) { if (c !== comp) return; save(c.state); schedule(); };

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
  }
  // ?layout=phone or ?layout=wide forces a layout (handy for checking the phone layout on a desktop)
  var FORCED = (/[?&]layout=(phone|wide)/.exec(location.search) || [])[1];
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
  function pickLayout() { return FORCED || (window.innerWidth >= WIDE_MIN ? 'wide' : 'phone'); }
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

  start(pickLayout());
  window.addEventListener('resize', function () {
    var key = pickLayout();
    if (key !== layoutKey) start(key); else fit();
  });

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(function () {});
  }
})();
