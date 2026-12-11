/*
 * artifacts-canvas reporter. Injected by the server at the top of the artifact HTML that is
 * served to the canvas iframe (see docs/protocol.md "Frame"). It runs INSIDE the artifact's
 * sandboxed, opaque-origin iframe and only:
 *   - posts the content size and title to the parent (the canvas wrapper),
 *   - turns internal scrolling (anchor links) into a pan request for the parent,
 *   - renders a PNG snapshot of the page on the parent's request (export), and says whether
 *     part of it could not be captured (an image or a background that did not load),
 *   - when the page takes the pointer (the canvas's interact tool): stops the frame from
 *     navigating on a link click and tells the parent which URL was clicked (the parent decides
 *     what opens: docs/protocol.md §3 "Links"), scrolls to same-document anchors through the
 *     parent, and hands the parent the wheel that no element of the page scrolls,
 *   - on the parent's request, says whether there is a link under a point, or follows it,
 *   - on the parent's request (a presentation), says where the page's slides are and where the
 *     target of a #hash is, and passes on the keys that step a presentation when the page itself
 *     leaves them,
 *   - posts the page's background colour (html, else body, else white) when it changes, so the
 *     canvas board can follow it (a theme toggle included),
 *   - in "native" mode (the canvas hidden: the page is shown as itself) lets the page scroll on
 *     its own, as the plain artifact does,
 *   - in native mode with the hidden view's laser on (the parent's `laser` message): shows a
 *     red-dot cursor and no text selection in the page, says where a mouse or a pen is pressed
 *     (`pointer`) and passes K on (`key`), so the parent draws the laser's trail over the page; it
 *     never cancels a pointer or a wheel event (scrolling and clicks stay the page's own),
 *   - in canvas mode, resolves the page's `vh`-family lengths, and the screen height its scripts
 *     read (`innerHeight`), against a fixed reference screen (the frame's width, 16:9) instead of
 *     the page's own height, and lets an IntersectionObserver report the whole page as in view
 *     (sections that a script reveals on scroll): the whole page is on the board,
 *   - in canvas mode, while the canvas camera moves (the parent says so), holds the page's
 *     animation frames and pauses its animations, and lets them go on once it stands still: a pan
 *     never waits for the page's own animation,
 *   - in canvas mode at the zoom the page is read at (native scroll: the frame is a window as tall
 *     as the view), scrolls the document where the parent asks and says where it is.
 * It reads no cookies or storage (it has none) and sends nothing anywhere else.
 * Copyright 2026 Daniel Ibáñez. Licensed under the Apache License, Version 2.0.
 */
(function () {
  'use strict';
  if (window.__artifactsCanvasReporter) return;
  window.__artifactsCanvasReporter = true;
  var parentWin = window.parent;
  if (!parentWin || parentWin === window) return;
  var SOURCE = 'artifacts-canvas-reporter';
  var target = '*';
  try {
    // The parent's origin where the browser says it. Firefox masks it as "null" (the frame's
    // no-referrer policy), and postMessage throws on "null": every message was dropped there.
    var ao = location.ancestorOrigins;
    if (ao && ao.length && /^https?:\/\/[^/]+$/.test(String(ao[0]))) target = String(ao[0]);
  } catch (e) { /* ignore */ }

  function post(msg) {
    msg.source = SOURCE;
    try { parentWin.postMessage(msg, target); } catch (e) { /* ignore */ }
  }

  var lastH = -1;
  function reportSize() {
    var d = document.documentElement;
    var b = document.body;
    var h = Math.max(d ? d.scrollHeight : 0, b ? b.scrollHeight : 0, d ? d.offsetHeight : 0);
    var w = Math.max(d ? d.scrollWidth : 0, b ? b.scrollWidth : 0);
    if (Math.abs(h - lastH) < 1) return;
    lastH = h;
    // the mode it was measured in: the wrapper drops a size of the other mode (a mode change on its way);
    // canScroll: this reporter scrolls the document for the parent (native scroll)
    post({ type: 'size', w: w, h: h, native: native, canScroll: true });
  }

  function reportTitle() {
    if (document.title) post({ type: 'title', title: String(document.title).slice(0, 200) });
  }

  // The canvas lays the page out at its full height and pans it: the page itself must not scroll.
  // In native mode (canvas hidden) the page scrolls as the plain artifact does. Scroll snapping
  // on the root is off too: a "deck" of full-screen sections asks for it, and the browser would
  // re-snap the (unscrollable) page after every layout change, which the reporter would then
  // pass on to the camera as a pan.
  var noScroll = document.createElement('style');
  noScroll.textContent = 'html,body{overflow:hidden !important;scrollbar-width:none;scroll-snap-type:none !important}';
  var native = false;
  var started = false;

  // ---- viewport units (docs/protocol.md §3 "Viewport units and reveal scripts") ----
  // In canvas mode the frame is as tall as the page, so `vh` would be a share of the page's own
  // height: a section of `min-height:100vh` (or a font sized from `vh`) grows with the page, which
  // grows with it, and so on. In canvas mode every `vh`-family length (vh, svh, lvh, dvh, and
  // vmin/vmax, which depend on it) is resolved against a reference screen instead: as wide as the
  // frame (the room's pageWidth, the same for every participant) and 9/16 of that high, a 16:9
  // screen. Every viewer, presenter and followers alike, gets the same layout. `vw` is left alone:
  // it already follows the frame's width. The page's own CSS is rewritten once, in place:
  // `100vh` becomes `calc(100 * var(--artifacts-canvas-vh, 1vh))`. The variables are set on
  // <html> in canvas mode and removed in native mode, where the fallback gives the real unit back.
  // Covered: the page's <style> sheets (rules inside @media, @supports, @layer, @container,
  // nesting, @keyframes, @import), constructed and adopted sheets, rules added later (a new
  // <style>, insertRule, replace/replaceSync, a stylesheet <link> once loaded) and inline `style`
  // attributes, as they are set. Not covered: a stylesheet loaded with <link> (from this opaque
  // origin every such file is another origin, its rules cannot be read; only a data: URL can),
  // media queries on the height and the vb family. The page's scripts read the rewritten form back
  // (`el.style.height` is the calc() form). Scripts get the same screen (installScreenHeight).
  var UNIT_VAR = '--artifacts-canvas-';
  var UNIT_RE = /("(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'|url\(\s*(?:"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'|[^)]*)\s*\)|var\(\s*--artifacts-canvas-v[a-z]+\s*,[^)]*\))|(^|[^\w.\-])([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)((?:s|l|d)?v(?:h|min|max))(?![\w-])/gi;
  var UNIT_QUICK = /\d[sld]?v(?:h|min|max)/i;

  /** The CSS text with every vh-family length turned into the variable form (strings and url() untouched). */
  function rewriteUnits(text) {
    return text.replace(UNIT_RE, function (m, skip, pre, num, unit) {
      if (skip !== undefined) return m;
      var u = unit.toLowerCase();
      var kind = /min$/.test(u) ? 'vmin' : /max$/.test(u) ? 'vmax' : 'vh';
      return pre + 'calc(' + num + ' * var(' + UNIT_VAR + kind + ', 1' + u + '))';
    });
  }

  /** One declaration rewritten, with its priority. */
  function fixProp(style, prop) {
    var v = style.getPropertyValue(prop);
    if (!v || !UNIT_QUICK.test(v)) return;
    var n = rewriteUnits(v);
    if (n !== v) style.setProperty(prop, n, style.getPropertyPriority(prop));
  }

  /**
   * Rewrite a rule's declaration block declaration by declaration. Never by assigning cssText back:
   * a shorthand set from var() and overridden by one of its longhands serialises its other
   * longhands as empty ("pending substitution"), and assigning that text drops the shorthand for
   * good. setProperty can move a declaration to the end of the block (when the block also has its
   * logical or physical twin, height and block-size), which would change which one wins: every
   * declaration from the first rewritten one on is set again, in the block's order.
   */
  function fixDecl(style) {
    if (!style) return;
    var t = style.cssText;
    if (!t || !UNIT_QUICK.test(t)) return;
    var props = [];
    var vals = [];
    var pris = [];
    for (var i = 0; i < style.length; i++) {
      props.push(style[i]);
      vals.push(style.getPropertyValue(style[i]));
      pris.push(style.getPropertyPriority(style[i]));
    }
    var first = -1;
    for (var j = 0; j < props.length; j++) {
      var v = vals[j];
      if (!v || !UNIT_QUICK.test(v)) continue;
      var n = rewriteUnits(v);
      if (n === v) continue;
      vals[j] = n;
      if (first < 0) first = j;
    }
    // empty: a longhand of a var() shorthand, which only the shorthand can set
    if (first >= 0) for (var k = first; k < props.length; k++) if (vals[k]) style.setProperty(props[k], vals[k], pris[k]);
    // a unit inside a shorthand set from var(): its longhands read empty, only the shorthand has it
    t = style.cssText;
    if (rewriteUnits(t) === t) return;
    var re = /(?:^|;)\s*(--[\w-]+|-?[a-zA-Z][\w-]*)\s*:/g;
    var m;
    while ((m = re.exec(t))) if (props.indexOf(m[1]) < 0) fixProp(style, m[1]);
  }

  function fixRules(rules, depth) {
    if (!rules || depth > 32) return;
    for (var i = 0; i < rules.length; i++) fixRule(rules[i], depth);
  }

  function fixRule(r, depth) {
    if (!r) return;
    try {
      if (r.style) fixDecl(r.style);
      if (r.cssRules) fixRules(r.cssRules, (depth || 0) + 1);
      if (r.styleSheet) fixSheet(r.styleSheet, (depth || 0) + 1);
    } catch (e) { /* ignore */ }
  }

  function fixSheet(sheet, depth) {
    if (!sheet) return;
    var rules;
    try { rules = sheet.cssRules; } catch (e) { return; } // another origin: not readable from here
    fixRules(rules, depth || 0);
  }

  var sheetCount = -1;
  function fixAllSheets() {
    var list = document.styleSheets || [];
    sheetCount = list.length;
    for (var i = 0; i < list.length; i++) fixSheet(list[i], 0);
    var adopted = document.adoptedStyleSheets;
    if (adopted) for (var j = 0; j < adopted.length; j++) fixSheet(adopted[j], 0);
  }

  function isStyle(n) { return n && n.nodeType === 1 && String(n.localName).toLowerCase() === 'style'; }
  function isSheetLink(n) {
    return n && n.nodeType === 1 && String(n.localName).toLowerCase() === 'link' && /(^|\s)stylesheet(\s|$)/i.test(n.getAttribute('rel') || '');
  }

  var linksSeen = typeof WeakSet === 'function' ? new WeakSet() : null;
  /** An inline style: its attribute text rewritten as written (a var() shorthand stays, outerHTML too). */
  function fixInline(el) {
    var a = el.getAttribute('style');
    if (!a || !UNIT_QUICK.test(a)) return;
    var n = rewriteUnits(a);
    if (n !== a) el.setAttribute('style', n);
  }

  function fixElement(n) {
    if (isStyle(n)) fixSheet(n.sheet, 0);
    else if (isSheetLink(n)) {
      if (n.sheet) fixSheet(n.sheet, 0);
      if (linksSeen && !linksSeen.has(n)) {
        linksSeen.add(n);
        n.addEventListener('load', function () { fixSheet(n.sheet, 0); });
      }
    }
    if (n.getAttribute && n.hasAttribute('style')) fixInline(n);
  }

  function fixTree(n) {
    if (!n || n.nodeType !== 1) return;
    fixElement(n);
    if (!n.querySelectorAll) return;
    var all = n.querySelectorAll('style,link,[style]');
    for (var i = 0; i < all.length; i++) fixElement(all[i]);
  }

  var docEl = document.documentElement;
  function setUnitVar(name, value) {
    if (docEl.style.getPropertyValue(name) !== value) docEl.style.setProperty(name, value);
  }
  /** The reference screen's units on <html> (canvas mode), or none (native mode: the real units). */
  function applyUnits() {
    if (!docEl || !docEl.style) return;
    var w = window.innerWidth || docEl.clientWidth || 0;
    if (native || !(w > 0)) {
      ['vh', 'vmin', 'vmax'].forEach(function (k) { docEl.style.removeProperty(UNIT_VAR + k); });
      return;
    }
    var h = (w * 9) / 16;
    var px = function (v) { return Math.round(v * 10000) / 10000 + 'px'; };
    setUnitVar(UNIT_VAR + 'vh', px(h / 100));
    setUnitVar(UNIT_VAR + 'vmin', px(Math.min(w, h) / 100));
    setUnitVar(UNIT_VAR + 'vmax', px(Math.max(w, h) / 100));
  }

  function onStyleMutations(list) {
    var changed = []; // <style> elements whose text changed: each sheet is walked once per batch
    for (var i = 0; i < list.length; i++) {
      var r = list[i];
      var t = r.target;
      if (r.type === 'attributes') {
        if (t === docEl) applyUnits(); // the page rewrote <html style>: put the variables back
        if (t.getAttribute) fixInline(t);
        continue;
      }
      // text of a <style> changed (characterData on its text, or a child added/removed)
      var host = t && t.nodeType === 3 ? t.parentNode : t;
      if (isStyle(host) && changed.indexOf(host) < 0) changed.push(host);
      if (r.type === 'childList') for (var j = 0; j < r.addedNodes.length; j++) fixTree(r.addedNodes[j]);
    }
    for (var k = 0; k < changed.length; k++) fixSheet(changed[k].sheet, 0);
  }

  function wrapAfter(proto, name, after) {
    if (!proto || typeof proto[name] !== 'function') return;
    var orig = proto[name];
    proto[name] = function () {
      var out = orig.apply(this, arguments);
      try { after(this, out); } catch (e) { /* ignore */ }
      return out;
    };
  }

  function installUnits() {
    applyUnits();
    window.addEventListener('resize', applyUnits);
    // CSS-in-JS libraries add rules through the CSSOM, which no mutation reports
    var inserted = function (owner, index) {
      var rules = owner.cssRules;
      if (rules && typeof index === 'number') fixRule(rules[index], 0);
    };
    wrapAfter(window.CSSStyleSheet && CSSStyleSheet.prototype, 'insertRule', inserted);
    wrapAfter(window.CSSGroupingRule && CSSGroupingRule.prototype, 'insertRule', inserted);
    wrapAfter(window.CSSKeyframesRule && CSSKeyframesRule.prototype, 'appendRule', function (owner) {
      fixRule(owner.cssRules[owner.cssRules.length - 1], 0);
    });
    wrapAfter(window.CSSStyleSheet && CSSStyleSheet.prototype, 'replaceSync', function (sheet) { fixSheet(sheet, 0); });
    // replace(): the page gets a promise that settles as the browser's does (a rejection stays the
    // page's to handle), once the new rules are rewritten
    var CSS = window.CSSStyleSheet && CSSStyleSheet.prototype;
    if (CSS && typeof CSS.replace === 'function') {
      var origReplace = CSS.replace;
      CSS.replace = function () {
        var sheet = this;
        var p = origReplace.apply(this, arguments);
        return p && typeof p.then === 'function' ? p.then(function (r) { fixSheet(sheet, 0); return r; }) : p;
      };
    }
    if (window.MutationObserver && docEl) {
      // installed before the page's own markup is parsed: each <style> is rewritten before the
      // next script of the page runs (the parser delivers mutations before it runs a script)
      new MutationObserver(onStyleMutations).observe(docEl, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['style'] });
    }
    fixTree(docEl);
  }

  // ---- reveal scripts: IntersectionObserver (docs/protocol.md §3) ----
  // Pages that fade their sections in as they scroll into view hide them until an
  // IntersectionObserver reports them. In the canvas the frame is a cross-origin child of a
  // transformed board: with the implicit root the browser measures each section against the
  // wrapper's viewport, so most of the page never "intersects", and it stays hidden on the board,
  // in exports and for followers. In canvas mode the whole page is on the board, so an observer
  // with the implicit root reports every target as fully intersecting as soon as it is observed.
  // In native mode (canvas hidden) the page scrolls as itself and the browser's own observer
  // reports, re-observing every target so the page gets the real state at once. An observer with
  // an explicit root (an element or the document) measures inside the page, so it is the browser's.
  // The browser's constructor stays here, in the reporter; the page sees the stand-in.
  var RealIO = window.IntersectionObserver;
  var ioLive = [];
  var ioState = typeof WeakMap === 'function' ? new WeakMap() : null;

  function rectOf(x, y, w, h) {
    try { return new DOMRectReadOnly(x, y, w, h); } catch (e) { return { x: x, y: y, width: w, height: h, top: y, left: x, right: x + w, bottom: y + h }; }
  }

  function fullEntry(target) {
    var b = target.getBoundingClientRect();
    var proto = window.IntersectionObserverEntry && IntersectionObserverEntry.prototype;
    var e = Object.create(proto || Object.prototype);
    var fields = {
      time: window.performance && performance.now ? performance.now() : Date.now(),
      target: target,
      rootBounds: rectOf(0, 0, window.innerWidth || 0, window.innerHeight || 0),
      boundingClientRect: b,
      intersectionRect: b,
      isIntersecting: true,
      isVisible: true,
      intersectionRatio: 1,
    };
    for (var k in fields) Object.defineProperty(e, k, { value: fields[k], enumerable: true });
    return e;
  }

  /**
   * Is `target` within the part of the page the canvas shows (the frame's height cap)? An infinite
   * scroll that observes its new last item would otherwise load for ever.
   */
  var BOARD_MAX = 100000;
  function onBoard(target) {
    try { return target.getBoundingClientRect().top + (window.scrollY || 0) < BOARD_MAX; } catch (e) { return false; }
  }

  function ioFlush(s) {
    s.scheduled = false;
    if (native || !s.queue.size) {
      s.queue.clear();
      return;
    }
    var shown = Array.from(s.queue).filter(onBoard);
    s.queue.clear();
    if (!shown.length) return;
    var entries = shown.map(fullEntry);
    shown.forEach(function (t) { s.reported.add(t); });
    try { s.callback.call(s.self, entries, s.self); } catch (err) {
      setTimeout(function () { throw err; }); // reported like an error in a real observer's callback
    }
  }

  /**
   * Report `target` in view, once per canvas-mode period: a callback that observes its target again
   * (an infinite-scroll sentinel) would otherwise be told again at once, for ever. Delivered after
   * the current task, as the browser's observer does after a rendering step.
   */
  function ioQueue(s, target) {
    if (s.reported.has(target)) return;
    s.queue.add(target);
    if (s.scheduled) return;
    s.scheduled = true;
    setTimeout(function () { ioFlush(s); }, 0);
  }

  /** Mode changed: canvas mode reports every target again; native mode re-observes for the real state. */
  function ioMode() {
    ioLive.forEach(function (s) {
      if (native) {
        s.queue.clear();
        s.targets.forEach(function (t) { s.real.unobserve(t); s.real.observe(t); });
      } else {
        s.reported = new WeakSet(); // a new canvas-mode period: every target is reported once more
        s.targets.forEach(function (t) { ioQueue(s, t); });
      }
    });
  }

  function installIO() {
    if (typeof RealIO !== 'function' || !ioState || typeof Set !== 'function' || typeof WeakSet !== 'function') return;
    var stateOf = function (o) {
      var s = ioState.get(o);
      if (!s) throw new TypeError('Illegal invocation');
      return s;
    };
    var IntersectionObserver = function IntersectionObserver(callback, options) {
      if (!(this instanceof IntersectionObserver)) throw new TypeError("Failed to construct 'IntersectionObserver': Please use the 'new' operator.");
      if (typeof callback !== 'function') throw new TypeError("Failed to construct 'IntersectionObserver': The callback provided as parameter 1 is not a function.");
      // an explicit root: the geometry is inside the page, the browser's observer is right
      if (options && options.root) return new RealIO(callback, options);
      var self = this;
      // targets in the order observed; queue: observed, not reported yet
      var s = { self: self, callback: callback, targets: new Set(), queue: new Set(), reported: new WeakSet(), scheduled: false, real: null };
      s.real = new RealIO(function (entries) {
        if (native) callback.call(self, entries, self);
      }, options);
      ioState.set(self, s);
    };
    // the live list (mode changes) holds an observer only while it observes something
    var unlist = function (s) {
      var i = ioLive.indexOf(s);
      if (i >= 0) ioLive.splice(i, 1);
    };
    var P = IntersectionObserver.prototype;
    P.observe = function (target) {
      var s = stateOf(this);
      s.real.observe(target); // throws as the browser does for a target that is not an Element
      if (s.targets.has(target)) return;
      s.targets.add(target);
      if (s.targets.size === 1) ioLive.push(s);
      if (!native) ioQueue(s, target);
    };
    P.unobserve = function (target) {
      var s = stateOf(this);
      s.real.unobserve(target);
      if (s.targets.delete(target) && !s.targets.size) unlist(s);
      s.queue.delete(target);
    };
    P.disconnect = function () {
      var s = stateOf(this);
      s.real.disconnect();
      s.targets.clear();
      s.queue.clear();
      s.reported = new WeakSet();
      unlist(s);
    };
    P.takeRecords = function () {
      var s = stateOf(this);
      var real = s.real.takeRecords();
      if (native) return real;
      var shown = Array.from(s.queue).filter(onBoard);
      s.queue.clear();
      shown.forEach(function (t) { s.reported.add(t); });
      return shown.map(fullEntry);
    };
    ['root', 'rootMargin', 'thresholds', 'scrollMargin', 'delay', 'trackVisibility'].forEach(function (k) {
      if (!(k in RealIO.prototype)) return;
      Object.defineProperty(P, k, {
        configurable: true,
        enumerable: true,
        get: function () { return stateOf(this).real[k]; },
      });
    });
    try { Object.defineProperty(P, Symbol.toStringTag, { value: 'IntersectionObserver', configurable: true }); } catch (e) { /* ignore */ }
    window.IntersectionObserver = IntersectionObserver;
  }

  // ---- the screen height scripts read (docs/protocol.md §3 "Viewport units and reveal scripts") ----
  // In canvas mode the frame is as tall as the page, so `innerHeight` was the page's own height: a
  // script that sizes a full-screen canvas to it (a WebGL scene, `setSize(innerWidth, innerHeight)`)
  // drew a canvas thousands of pixels tall on every frame, and one that sizes sections to it grew
  // the page with the frame. In canvas mode the window's `innerHeight`, the root element's
  // `clientHeight` (the viewport height of older scripts) and `visualViewport.height` give the
  // reference screen's height, as `100vh` does; in native mode the real ones.
  function refHeight() {
    var w = window.innerWidth || 0;
    return w > 0 ? Math.round((w * 9) / 16) : 0;
  }

  /** Replace `obj[name]`'s getter: the reference height in canvas mode, else the browser's. */
  function screenGetter(obj, name, owner, test) {
    var d = Object.getOwnPropertyDescriptor(owner, name);
    if (!d || typeof d.get !== 'function' || !d.configurable) return;
    var real = d.get;
    var get = function () {
      if (native || (test && !test(this))) return real.call(this);
      // the whole page, whatever height the frame has reached yet
      if (wholeView) return Math.max(real.call(this), docEl ? docEl.scrollHeight : 0, document.body ? document.body.scrollHeight : 0);
      var h = refHeight();
      return h > 0 ? h : real.call(this);
    };
    Object.defineProperty(obj, name, { configurable: true, enumerable: d.enumerable, get: get, set: d.set });
  }

  /**
   * The page's scripts run before the parent says the mode (the reporter starts in canvas mode): a
   * page shown as itself read the reference height at load. When the mode changes the height they
   * see, they get a `resize`, as for any change of their viewport.
   */
  var seenHeight = -1;
  function screenHeightChanged() {
    var h = window.innerHeight;
    if (seenHeight >= 0 && h !== seenHeight) {
      setTimeout(function () {
        try { window.dispatchEvent(new Event('resize')); } catch (e) { /* ignore */ }
      }, 0);
    }
    seenHeight = h;
  }

  /**
   * Scroll handlers see the whole page in view, as an IntersectionObserver does (below): a page that
   * reveals what lies within `innerHeight` of the top when it scrolls never scrolls in canvas mode.
   * Once the page has loaded, and each time the canvas is shown again, the reporter sends it one
   * `scroll` during which the height scripts read is the page's whole height.
   */
  var wholeView = false;
  function revealScroll() {
    if (native) return;
    wholeView = true;
    try { document.dispatchEvent(new Event('scroll', { bubbles: true })); } catch (e) { /* ignore */ }
    wholeView = false;
  }

  function installScreenHeight() {
    screenGetter(window, 'innerHeight', window);
    seenHeight = window.innerHeight;
    var E = window.Element && Element.prototype;
    if (E) screenGetter(E, 'clientHeight', E, function (el) { return el === (document.compatMode === 'BackCompat' ? document.body : document.documentElement); });
    var vv = window.visualViewport;
    var V = window.VisualViewport && VisualViewport.prototype;
    if (vv && V) screenGetter(vv, 'height', V);
  }

  // ---- animation frames while the camera moves (docs/protocol.md §3 "Camera motion") ----
  // A camera move makes this frame render again (the browser tells it what part of it is in view),
  // and the move is on screen only once it has. A page that animates on every frame (a WebGL scene,
  // labels laid out again each frame) keeps this frame's main thread busy, so a pan waited on the
  // page's animation: in native mode the page's own scrolling does not. While the parent says the
  // camera moves (a `motion` message at most every 100 ms), the page's requestAnimationFrame
  // callbacks are held and its running animations (CSS animations and transitions, the Web
  // Animations API) are paused; once it has stood still for HOLD_MS the frames run, in one frame, as
  // the browser would have, and the animations go on from where they were. Videos and timers go on.
  var HOLD_MS = 250;
  var holdUntil = 0;
  var parked = [];
  var releaseTimer = 0;
  var flushing = null; // the callbacks a flush is running (a cancel still takes one out)
  var flushId = 0; // the frame the next flush waits for: the page never got this id, it cannot cancel it
  var snapshots = 0; // a snapshot (export) never waits for the camera
  var realRaf = window.requestAnimationFrame;
  var realCaf = window.cancelAnimationFrame;
  var heldAnims = null; // the animations the hold paused, until it ends
  function nowMs() { return window.performance && performance.now ? performance.now() : Date.now(); }
  function holding() { return !native && !snapshots && holdUntil > nowMs(); }

  /** Pause the page's running animations for the hold (once per hold: a pan's later messages find them paused). */
  function pauseAnimations() {
    if (heldAnims || typeof document.getAnimations !== 'function') return;
    heldAnims = [];
    var all;
    try { all = document.getAnimations(); } catch (e) { return; }
    for (var i = 0; i < all.length; i++) {
      var a = all[i];
      if (a.playState !== 'running') continue; // one the page paused or finished stays as it is
      try { a.pause(); heldAnims.push(a); } catch (e) { /* ignore */ }
    }
  }

  /** The hold is over: the animations it paused go on from where they were. */
  function resumeAnimations() {
    var list = heldAnims;
    heldAnims = null;
    if (!list) return;
    for (var i = 0; i < list.length; i++) {
      try { if (list[i].playState === 'paused') list[i].play(); } catch (e) { /* ignore */ }
    }
  }

  function release() {
    resumeAnimations();
    flushParked();
  }

  function runFrame(cb, t) {
    try { cb(t); } catch (err) {
      setTimeout(function () { throw err; }); // reported like an error in the browser's own callback
    }
  }

  /**
   * Run the held callbacks in the next frame. One flush at a time, and the page cannot cancel it: a
   * page that cancels ids it never got (a "cancel every frame" loop) would otherwise leave its held
   * loops waiting for good.
   */
  function flushParked() {
    if (!parked.length || flushId) return;
    flushId = realRaf.call(window, function (t) {
      flushId = 0;
      if (holding()) { scheduleRelease(); return; }
      var list = parked;
      parked = [];
      flushing = list;
      for (var i = 0; i < list.length; i++) if (list[i].cb) runFrame(list[i].cb, t);
      flushing = null;
    });
  }

  function scheduleRelease() {
    if (releaseTimer) return;
    releaseTimer = setTimeout(function () {
      releaseTimer = 0;
      if (holding()) scheduleRelease();
      else release();
    }, Math.max(0, holdUntil - nowMs()) + 1);
  }

  /** The camera moved (the parent's `motion` message): hold the page's frames and animations HOLD_MS more. */
  function cameraMoved() {
    if (native) return;
    holdUntil = nowMs() + HOLD_MS;
    pauseAnimations();
    scheduleRelease();
  }

  function installFrameHold() {
    if (typeof realRaf !== 'function' || typeof realCaf !== 'function') return;
    window.requestAnimationFrame = function requestAnimationFrame(cb) {
      if (typeof cb !== 'function') return realRaf.call(window, cb); // the browser's TypeError
      var id = realRaf.call(window, function (t) {
        // held, or older callbacks still wait for their flush: they go first
        if (holding() || parked.length) {
          parked.push({ id: id, cb: cb });
          scheduleRelease();
          return;
        }
        cb(t);
      });
      return id;
    };
    window.cancelAnimationFrame = function cancelAnimationFrame(id) {
      if (flushId && id === flushId) return; // the reporter's own flush, not one of the page's frames
      for (var i = 0; i < parked.length; i++) {
        if (parked[i].id === id) {
          parked.splice(i, 1);
          return;
        }
      }
      if (flushing) for (var j = 0; j < flushing.length; j++) if (flushing[j].id === id) flushing[j].cb = null;
      return realCaf.call(window, id);
    };
  }

  try { installIO(); } catch (e) { /* the page keeps the browser's observer */ }
  try { installUnits(); } catch (e) { /* the page keeps the real units */ }
  try { installScreenHeight(); } catch (e) { /* the page keeps the real height */ }
  try { installFrameHold(); } catch (e) { /* the page's frames are never held */ }

  // ---- reading position (docs/protocol.md §3 "Reading position") ----
  // While the page is shown as itself (native mode) the reporter keeps the block the user is
  // reading: the block at the upper part of the view, its box on the screen. When the canvas comes
  // back, it says where that block is in the canvas layout and how wide, so the wrapper can put it
  // at the same place and the same size on the screen: showing the canvas never shrinks the page.
  var reading = null;
  var noteTimer = 0;

  /** The nearest block box at (x, y) narrower than the view, not in a fixed or sticky layer, or null. */
  function blockAt(x, y) {
    var hit = document.elementFromPoint(x, y);
    var block = null;
    for (var n = hit; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
      var cs = window.getComputedStyle(n);
      if (cs.position === 'fixed' || cs.position === 'sticky') return null;
      if (block || !/^(block|flex|grid|list-item|table|flow-root)$/.test(cs.display)) continue;
      var r = n.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && r.width < window.innerWidth * 0.98) block = n;
    }
    return block;
  }

  function noteReading() {
    noteTimer = 0;
    if (!native) return;
    // the first block from the upper part of the view down (a full-width section or its empty
    // padding is no block: further down there is text)
    var w = window.innerWidth;
    var el = null;
    for (var f = 0.12; f < 0.75 && !el; f += 0.04) {
      var y = Math.max(1, window.innerHeight * f);
      el = blockAt(w * 0.5, y) || blockAt(w * 0.35, y) || blockAt(w * 0.65, y);
    }
    var r = el ? el.getBoundingClientRect() : null;
    reading = {
      el: el, left: r ? r.left : 0, top: r ? r.top : 0, w: r ? r.width : w, vw: w,
      sy: window.scrollY || 0, sh: document.documentElement.scrollHeight,
    };
  }

  function scheduleNote() {
    if (!noteTimer) noteTimer = setTimeout(noteReading, 150);
  }

  /** Canvas mode again: once its layout is in place, say where the block read in native mode is. */
  function scheduleReading() {
    var r0 = reading;
    reading = null;
    clearTimeout(noteTimer);
    noteTimer = 0;
    if (!r0) return;
    var done = false;
    var go = function () {
      if (done) return;
      done = true;
      window.removeEventListener('resize', onResize);
      if (native) return;
      var msg = null;
      if (r0.el && r0.el.isConnected) {
        var b = r0.el.getBoundingClientRect();
        if (b.width > 0) msg = { x: b.left + (window.scrollX || 0), y: b.top + (window.scrollY || 0), w: b.width, left: r0.left, top: r0.top, nw: r0.w };
      }
      // no block: the page's own width, at the same share of its height
      if (!msg) msg = { x: 0, y: r0.sh > 0 ? (r0.sy / r0.sh) * document.documentElement.scrollHeight : 0, w: window.innerWidth, left: 0, top: 0, nw: r0.vw };
      msg.type = 'reading';
      post(msg);
    };
    var onResize = function () {
      if (window.innerWidth !== r0.vw) setTimeout(go, 60);
    };
    window.addEventListener('resize', onResize);
    if (window.innerWidth !== r0.vw) setTimeout(go, 60); // already laid out at the canvas width
    setTimeout(go, 500); // the same width (a view as wide as the page): no resize comes
  }

  function setNative(on) {
    var was = native;
    native = !!on;
    syncWheel();
    syncLaser();
    if (native) {
      holdUntil = 0; // the page scrolls itself: its frames and animations run at once
      release();
    }
    if (was !== native) {
      try { applyUnits(); } catch (e) { /* ignore */ }
      try { screenHeightChanged(); } catch (e) { /* ignore */ }
      if (!native) setTimeout(revealScroll, 0);
      try { ioMode(); } catch (e) { /* ignore */ }
      try { if (native) scheduleNote(); else scheduleReading(); } catch (e) { /* ignore */ }
    }
    if (!started) return;
    if (native) {
      if (noScroll.parentNode) noScroll.parentNode.removeChild(noScroll);
    } else if (!noScroll.parentNode) {
      (document.head || document.documentElement).appendChild(noScroll);
      window.scrollTo(0, 0);
    }
    lastH = -1;
    reportSize();
  }

  function start() {
    started = true;
    if (!native) (document.head || document.documentElement).appendChild(noScroll);
    try { fixAllSheets(); } catch (e) { /* ignore */ }
    reportTitle();
    reportSize();
    checkBg();
    if (window.ResizeObserver) {
      var ro = new ResizeObserver(reportSize);
      ro.observe(document.documentElement);
      if (document.body) ro.observe(document.body);
    }
    if (window.MutationObserver) {
      new MutationObserver(function () { reportSize(); checkBg(); }).observe(document.documentElement, { childList: true, subtree: true, attributes: true });
    }
    try {
      var mq = window.matchMedia('(prefers-color-scheme: dark)');
      if (mq.addEventListener) mq.addEventListener('change', checkBg);
      else if (mq.addListener) mq.addListener(checkBg);
    } catch (e) { /* ignore */ }
    // also catches a background that changes by a CSS transition or a late stylesheet
    setInterval(function () {
      // a sheet no mutation reported (the count is cheap; the scan runs only when it moved)
      try { if ((document.styleSheets || []).length !== sheetCount) fixAllSheets(); } catch (e) { /* ignore */ }
      reportSize();
      checkBg();
    }, 1000);
  }

  // ---- background colour: html's, else body's, else white; posted only when it changes ----
  var lastBg = null;
  var bgTimer = 0;
  var bgAt = 0;
  var BG_EVERY = 250; // at most 4 checks a second
  function clear(c) {
    return !c || c === 'transparent' || /^rgba\(.*,\s*0(\.0+)?\s*\)$/.test(c) || /\/\s*0(\.0+)?%?\s*\)$/.test(c);
  }
  /** A colour in rgb()/rgba() (what computed styles give); other forms go through a 1x1 canvas. */
  function rgbOf(c) {
    if (/^rgba?\(/.test(c)) return c;
    try {
      var cv = document.createElement('canvas');
      cv.width = cv.height = 1;
      var g = cv.getContext('2d');
      g.fillStyle = '#ffffff';
      g.fillStyle = c;
      g.fillRect(0, 0, 1, 1);
      var d = g.getImageData(0, 0, 1, 1).data;
      return 'rgba(' + d[0] + ', ' + d[1] + ', ' + d[2] + ', ' + Math.round((d[3] / 255) * 1000) / 1000 + ')';
    } catch (e) {
      return 'rgb(255, 255, 255)';
    }
  }
  function effectiveBg() {
    var c = '';
    try {
      c = window.getComputedStyle(document.documentElement).backgroundColor;
      if (clear(c) && document.body) c = window.getComputedStyle(document.body).backgroundColor;
    } catch (e) { c = ''; }
    return clear(c) ? 'rgb(255, 255, 255)' : rgbOf(c);
  }
  function checkBg() {
    if (bgTimer) return;
    var wait = Math.max(0, bgAt + BG_EVERY - Date.now());
    bgTimer = setTimeout(function () {
      bgTimer = 0;
      bgAt = Date.now();
      var c = effectiveBg();
      if (c !== lastBg) {
        lastBg = c;
        post({ type: 'bg', color: c.slice(0, 64) });
      }
    }, wait);
  }

  // ---- native scroll (docs/protocol.md §3 "Native scroll") ----
  // At the zoom the page is read at, the parent makes the frame a window as tall as the view and
  // the document scrolls in it: the parent asks (`scroll-to`, the page's own navigation too) and
  // the reporter says where the document is (`pos`), at once after a request and on every scroll,
  // so the parent puts the window and the drawings there. The root still has no scrollbar and no
  // snapping, so the layout is the canvas one. A period starts with the mode message; its `epoch`
  // goes with every `pos`, so the parent drops a late one.
  var scroller = false;
  var scrollEpoch = 0;
  var scrollSeq = 0; // the last request applied
  var wantY = null; // a request the window is not tall enough for yet (its new size is on its way)
  var wantAt = null; // where that request left the document (a scroll event there is the reporter's own)
  var wantUntil = 0;
  var wantTimer = 0;
  var postedX = -1;
  var postedY = -1;
  var postedSeq = -1;
  var postedEpoch = -1;

  function postPos(force) {
    var x = window.scrollX || 0;
    var y = window.scrollY || 0;
    if (!force && x === postedX && y === postedY && scrollSeq === postedSeq && scrollEpoch === postedEpoch) return;
    postedX = x; postedY = y; postedSeq = scrollSeq; postedEpoch = scrollEpoch;
    post({ type: 'pos', x: x, y: y, seq: scrollSeq, epoch: scrollEpoch });
  }

  function scrollDoc(y) {
    // instant, whatever the page's own scroll-behavior says
    try { window.scrollTo({ left: 0, top: y, behavior: 'instant' }); } catch (e) { window.scrollTo(0, y); }
  }

  /**
   * Scroll to `y` and say where the document is. Right after a period starts the frame may still be
   * as tall as the page (the parent's resize and this message race): the request waits for the
   * window (a resize) up to wantUntil, and only then is the position said.
   */
  function scrollTarget(y) {
    scrollDoc(y);
    var at = window.scrollY || 0;
    if (Math.abs(at - y) >= 1 && nowMs() < wantUntil) {
      wantY = y;
      wantAt = at;
      if (!wantTimer) {
        wantTimer = setTimeout(function () {
          wantTimer = 0;
          if (wantY === null || !scroller) return;
          wantY = null;
          postPos(true);
        }, Math.max(0, wantUntil - nowMs()) + 1);
      }
      return;
    }
    wantY = null;
    postPos(true);
  }

  function setScroller(on, epoch, y) {
    var was = scroller;
    scroller = !!on;
    wantY = null;
    if (scroller) {
      scrollEpoch = isFinite(Number(epoch)) ? Number(epoch) : 0;
      scrollSeq = 0;
      wantUntil = nowMs() + 1000;
      scrollTarget(isFinite(Number(y)) ? Math.max(0, Number(y)) : 0);
    } else if (was) {
      scrollDoc(0); // the whole page again (canvas mode), or the plain page from its top (native mode)
    }
  }

  window.addEventListener('resize', function () {
    if (scroller && wantY !== null) scrollTarget(wantY);
  });

  window.addEventListener('scroll', function () {
    if (native) {
      scheduleNote(); // the page scrolls itself; the reporter notes where it is read
      return;
    }
    if (scroller) {
      // while a request waits for the window, the document is where it asked or where it left it;
      // anywhere else the page moved it itself (its own navigation): said at once, the request dropped
      var sy = window.scrollY || 0;
      if (wantY !== null && Math.abs(sy - wantY) >= 1 && (wantAt === null || Math.abs(sy - wantAt) >= 1)) wantY = null;
      if (wantY === null) postPos(false); // the page's own navigation, a clamp; a request said it already
      return;
    }
    var x = window.scrollX || 0;
    var y = window.scrollY || 0;
    if (x || y) {
      post({ type: 'scroll', x: x, y: y });
      window.scrollTo(0, 0);
    }
  });

  // A 1x1 transparent PNG. It stands in for an image the snapshot cannot read: without it, one
  // image that failed to load (a relative image of a gated artifact, a dead link) made
  // html-to-image reject, and the export came out with no artifact at all.
  var PLACEHOLDER = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNgAAIAAAUAAen63NgAAAAASUVORK5CYII=';
  // Resources of this page a snapshot could not read. Kept across snapshots: html-to-image caches
  // the placeholder it used, so a later snapshot does not fetch (or fail) the same URL again.
  var missed = 0;

  /** Images of the page that are broken in the page itself (they render as nothing in a snapshot). */
  function brokenImages() {
    var n = 0;
    var imgs = document.images || [];
    for (var i = 0; i < imgs.length; i++) {
      var im = imgs[i];
      if ((im.currentSrc || im.getAttribute('src')) && im.complete && im.naturalWidth === 0) n++;
    }
    return n;
  }

  /** window.fetch that counts the requests that fail, for the time of one snapshot. */
  function countingFetch(real) {
    return function () {
      return real.apply(this, arguments).then(function (res) {
        if (!res || !res.ok) missed++;
        return res;
      }, function (err) {
        missed++;
        throw err;
      });
    };
  }

  /** An image the snapshot could not decode: count it and put the placeholder in its place. */
  function onImageError(ev) {
    missed++;
    var t = ev && ev.target;
    if (!t) return;
    try {
      if (t.href && t.href.baseVal !== undefined) t.href.baseVal = PLACEHOLDER;
      else if (t.src !== PLACEHOLDER) t.src = PLACEHOLDER;
    } catch (e) { /* ignore */ }
  }

  var libPromise = null;
  function loadLib(url) {
    if (window.htmlToImage) return Promise.resolve(window.htmlToImage);
    if (libPromise) return libPromise;
    libPromise = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = url;
      s.onload = function () { window.htmlToImage ? resolve(window.htmlToImage) : reject(new Error('html-to-image missing')); };
      s.onerror = function () { reject(new Error('cannot load ' + url)); };
      (document.head || document.documentElement).appendChild(s);
    });
    return libPromise;
  }

  // Snapshot: render the whole page (SVG foreignObject via html-to-image; it needs no extra
  // iframe, so it works inside this opaque-origin sandbox), then crop the requested rectangle.
  window.addEventListener('message', function (e) {
    if (e.source !== parentWin) return;
    var d = e.data;
    if (!d || d.source !== 'artifacts-canvas' || d.type !== 'snapshot') return;
    var r = d.rect || {};
    var lib = String(d.lib || '');
    if (!/^(https?:)?\/\//.test(lib) && lib.charAt(0) !== '/') lib = '';
    var root = document.documentElement;
    var fullW = Math.max(root.scrollWidth, 1);
    var fullH = Math.max(root.scrollHeight, 1);
    var scale = Math.max(0.1, Math.min(4, Number(d.scale) || 1, 16000 / fullH, 16000 / fullW));
    var broken = brokenImages();
    var realFetch = window.fetch;
    // the camera may move meanwhile (a follower): the export's own animation frames are not held
    snapshots++;
    flushParked();
    var restored = false;
    var restore = function () {
      if (restored) return; // once per snapshot: a throw after it (the catch) must not count twice
      restored = true;
      if (realFetch && window.fetch !== realFetch) window.fetch = realFetch;
      snapshots = Math.max(0, snapshots - 1);
    };
    loadLib(lib).then(function (H) {
      if (realFetch) window.fetch = countingFetch(realFetch);
      return H.toCanvas(root, {
        width: fullW,
        height: fullH,
        pixelRatio: scale,
        skipFonts: true,
        cacheBust: false,
        // the page's own background: html-to-image paints this over the root, so a fixed white
        // turned a dark page white in the export (and hid what was drawn light on it)
        backgroundColor: effectiveBg(),
        imagePlaceholder: PLACEHOLDER,
        onImageErrorHandler: onImageError,
        filter: function (node) { return !(node.tagName === 'SCRIPT'); },
      });
    }).then(function (full) {
      restore();
      var x = Math.max(0, Number(r.x) || 0);
      var y = Math.max(0, Number(r.y) || 0);
      var w = Math.max(1, Math.min(Number(r.w) || fullW, fullW - x));
      var h = Math.max(1, Math.min(Number(r.h) || fullH, fullH - y));
      var out = document.createElement('canvas');
      out.width = Math.max(1, Math.round(w * scale));
      out.height = Math.max(1, Math.round(h * scale));
      out.getContext('2d').drawImage(full, x * scale, y * scale, w * scale, h * scale, 0, 0, out.width, out.height);
      post({ type: 'snapshot', id: d.id, dataUrl: out.toDataURL('image/png'), partial: broken > 0 || missed > 0 });
    }).catch(function () {
      restore();
      post({ type: 'snapshot', id: d.id, dataUrl: null });
    });
  });

  // ---- links, anchors, wheel and Escape (docs/protocol.md §3 "Links") ----
  var MAX_LINK = 4096;

  /** The link (<a href>, <area href>, SVG <a>) at or around `node`, or null. */
  function linkOf(node) {
    for (var n = node; n && n.nodeType !== 9; n = n.parentNode) {
      if (n.nodeType !== 1) continue;
      var tag = String(n.localName || '').toLowerCase();
      if (tag !== 'a' && tag !== 'area') continue;
      var raw = n.getAttribute('href');
      if (raw === null && n.getAttributeNS) raw = n.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
      if (raw === null) return null;
      var url;
      try { url = new URL(raw, document.baseURI); } catch (e) { return { el: n, url: null }; }
      return { el: n, url: url };
    }
    return null;
  }

  /** The URL of this document without its fragment. */
  function base(u) {
    var i = u.indexOf('#');
    return i < 0 ? u : u.slice(0, i);
  }

  /** Position (document px) of the target of `#hash`, or null; '#' and '#top' are the top. */
  function anchorTarget(hash) {
    var id = hash.charAt(0) === '#' ? hash.slice(1) : hash;
    try { id = decodeURIComponent(id); } catch (e) { /* keep it */ }
    var el = id ? document.getElementById(id) : null;
    if (!el && id) {
      var named = document.getElementsByName(id);
      for (var i = 0; i < named.length; i++) if (String(named[i].localName).toLowerCase() === 'a') { el = named[i]; break; }
    }
    if (el) {
      var r = el.getBoundingClientRect();
      return { x: r.left + (window.scrollX || 0), y: r.top + (window.scrollY || 0) };
    }
    if (!id || id.toLowerCase() === 'top') return { x: 0, y: 0 };
    return null;
  }

  /**
   * A click on link `ln`. Returns true when the reporter took it over (the frame must not
   * navigate): a same-document anchor scrolls through the parent, every other URL goes to the
   * parent as a `link` message. `javascript:` links stay with the page's own script.
   */
  function follow(ln, newTab) {
    if (!ln.url) return true; // an unparsable href: nothing opens
    var href = ln.url.href;
    if (ln.url.protocol === 'javascript:') return false;
    if ((ln.url.protocol === 'http:' || ln.url.protocol === 'https:') && href.indexOf('#') >= 0 && base(href) === base(location.href) && !newTab) {
      if (native) return false; // the page scrolls to it itself
      var p = anchorTarget(ln.url.hash || '#');
      if (p) post({ type: 'anchor', x: p.x, y: p.y });
      return true;
    }
    post({ type: 'link', href: href.length <= MAX_LINK ? href : '', newTab: !!newTab });
    return true;
  }

  function wantsNewTab(e, ln) {
    var target = ln && ln.el.getAttribute ? String(ln.el.getAttribute('target') || '').toLowerCase() : '';
    return !!(e.ctrlKey || e.metaKey || e.shiftKey || e.button === 1 || (target && target !== '_self' && target !== '_top' && target !== '_parent'));
  }

  function onClick(e) {
    if (e.defaultPrevented || (e.button !== 0 && e.button !== 1)) return; // the page handled it
    var ln = linkOf(e.target);
    if (ln && follow(ln, wantsNewTab(e, ln))) e.preventDefault();
  }
  window.addEventListener('click', onClick);
  window.addEventListener('auxclick', onClick);

  /** Can `node` or an element around it scroll by (dx, dy)? Then the wheel is the page's own. */
  function scrollsInside(node, dx, dy) {
    for (var n = node; n && n.nodeType === 1 && n !== document.documentElement && n !== document.body; n = n.parentNode) {
      var cs = window.getComputedStyle(n);
      if (dy && /(auto|scroll|overlay)/.test(cs.overflowY) && n.scrollHeight > n.clientHeight + 1) {
        if ((dy > 0 && n.scrollTop + n.clientHeight < n.scrollHeight - 1) || (dy < 0 && n.scrollTop > 0)) return true;
      }
      if (dx && /(auto|scroll|overlay)/.test(cs.overflowX) && n.scrollWidth > n.clientWidth + 1) {
        if ((dx > 0 && n.scrollLeft + n.clientWidth < n.scrollWidth - 1) || (dx < 0 && n.scrollLeft > 0)) return true;
      }
    }
    return false;
  }

  function onWheel(e) {
    if (native || e.defaultPrevented) return; // the page scrolls itself, or its own widget took it
    var zoom = e.ctrlKey || e.metaKey;
    if (!zoom && scrollsInside(e.target, e.deltaX, e.deltaY)) return;
    e.preventDefault();
    // x, y: the pointer in document px (artifact px, the wrapper's world). With native scroll the
    // document is scrolled, so that is the client point plus the scroll; with the transform the
    // document never scrolls (the scroll is 0) and the client point is already the document's.
    post({ type: 'wheel', dx: e.deltaX, dy: e.deltaY, mode: e.deltaMode, zoom: zoom, shift: e.shiftKey, x: e.clientX + (window.scrollX || 0), y: e.clientY + (window.scrollY || 0) });
  }

  // Only in canvas mode: a listener that may cancel a wheel makes the browser wait for this page's
  // main thread before it scrolls, and in native mode the page scrolls itself.
  var wheelOn = false;
  function syncWheel() {
    if (wheelOn === !native) return;
    wheelOn = !native;
    if (wheelOn) window.addEventListener('wheel', onWheel, { passive: false });
    else window.removeEventListener('wheel', onWheel, { passive: false });
  }
  syncWheel();

  // ---- the hidden view's laser (docs/protocol.md §3 "Laser in the hidden view") ----
  // With the canvas hidden the page is shown as itself, and the parent can turn on a laser for the
  // user's own screen (screen sharing). While it is on (and only in native mode) every element of
  // the page shows the canvas laser's red-dot cursor (the same image as the wrapper's: styles.css,
  // a unit test keeps them equal; `crosshair` where the page's own CSP blocks data: images), text
  // cannot be selected nor dragged (a press and a move point, they do not select), and the reporter
  // says where a mouse or a pen is pressed and moved (at most once per animation frame) and when it
  // is released, moves with no button held, the window loses the focus or the pointer leaves the
  // page. Touch does nothing (the page scrolls under a finger as always), and no pointer or wheel
  // event is ever cancelled: the page scrolls, and its links and buttons work, as without the laser.
  var LASER_CURSOR_URL = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'%3E%3Ccircle cx='12' cy='12' r='10' fill='%23ff2d55' fill-opacity='0.28'/%3E%3Ccircle cx='12' cy='12' r='5' fill='%23ff2d55' stroke='%23ffffff' stroke-width='1.5'/%3E%3C/svg%3E";
  var laserStyle = document.createElement('style');
  laserStyle.textContent =
    'html, html * { cursor: url("' + LASER_CURSOR_URL + '") 12 12, crosshair !important;' +
    ' user-select: none !important; -webkit-user-select: none !important; -webkit-user-drag: none !important; }' +
    // a field still takes its text (WebKit cannot type into a field that has user-select: none)
    ' input, textarea, [contenteditable], [contenteditable] * { user-select: text !important; -webkit-user-select: text !important; }';
  var laserOn = false; // the parent's `laser` message
  var laserLive = false; // in effect: on, and native mode
  var laserDown = false;
  var laserX = 0;
  var laserY = 0;
  var laserMoved = false; // a move waits for the next animation frame
  var laserFrame = 0;

  function laserPost(down) {
    post({ type: 'pointer', x: laserX, y: laserY, down: down });
  }

  function laserFlush() {
    laserFrame = 0;
    if (!laserMoved) return;
    laserMoved = false;
    if (laserDown) laserPost(true);
  }

  /** A mouse or a pen (a touch scrolls the page): the primary one, a mouse's main button. */
  function laserPointer(e) {
    return e.pointerType !== 'touch' && e.isPrimary !== false;
  }

  function onLaserDown(e) {
    if (!laserPointer(e) || (e.pointerType === 'mouse' && e.button !== 0)) return;
    laserDown = true;
    laserMoved = false;
    laserX = e.clientX;
    laserY = e.clientY;
    laserPost(true);
  }

  function onLaserMove(e) {
    if (!laserDown || !laserPointer(e)) return;
    // a mouse or a pen that moves with no button held was released, and the release did not reach
    // us (the page's own script swallowed its pointerup): this move ends the press, it points nowhere
    if ((e.pointerType === 'mouse' || e.pointerType === 'pen') && e.buttons === 0) {
      laserUp();
      return;
    }
    laserX = e.clientX;
    laserY = e.clientY;
    laserMoved = true;
    if (laserFrame) return;
    laserFrame = typeof realRaf === 'function' ? realRaf.call(window, laserFlush) : setTimeout(laserFlush, 16);
  }

  /** Released (or the pointer is gone): the last move, then up. */
  function laserUp() {
    if (!laserDown) return;
    if (laserMoved) laserPost(true);
    laserMoved = false;
    laserDown = false;
    laserPost(false);
  }

  function onLaserEnd(e) {
    if (laserPointer(e)) laserUp();
  }

  function onLaserOut(e) {
    if (!e.relatedTarget) laserUp(); // out of the page (into the wrapper, or out of the window)
  }

  function onLaserDrag(e) {
    e.preventDefault(); // a press and a move point: they drag no link, image or text
  }

  var LASER_EVENTS = [['pointerdown', onLaserDown], ['pointermove', onLaserMove], ['pointerup', onLaserEnd], ['pointercancel', onLaserEnd], ['pointerout', onLaserOut], ['dragstart', onLaserDrag]];

  function syncLaser() {
    var live = laserOn && native;
    if (live === laserLive) return;
    laserLive = live;
    for (var i = 0; i < LASER_EVENTS.length; i++) {
      // capture on the window: a press reaches it before any handler of the page's elements (one the
      // page's own window listener swallows draws nothing), and a release that such a listener
      // swallows ends at the next move with no button held (onLaserMove); passive but for dragstart
      if (live) window.addEventListener(LASER_EVENTS[i][0], LASER_EVENTS[i][1], { capture: true, passive: LASER_EVENTS[i][0] !== 'dragstart' });
      else window.removeEventListener(LASER_EVENTS[i][0], LASER_EVENTS[i][1], true);
    }
    if (live) {
      window.addEventListener('blur', laserUp);
      (document.head || document.documentElement).appendChild(laserStyle);
    } else {
      window.removeEventListener('blur', laserUp);
      laserUp();
      if (laserStyle.parentNode) laserStyle.parentNode.removeChild(laserStyle);
    }
  }

  // ---- slides (docs/protocol.md §3 "Presenting a deck") ----
  // A presentation steps the page with the arrow keys, Page Up/Down and Space, whatever the tool:
  // the wrapper asks where the slides are and brings the next or the previous one to the top, as
  // it does for a same-document anchor. The slides are the page's scroll-snap points (a deck snaps
  // its screens); a page without any has none, and the wrapper steps it a screen at a time. Snap
  // points inside an element that scrolls on its own (a carousel) are left out: the camera cannot
  // step them.
  var MAX_SLIDES = 500;
  var MAX_SCAN = 20000;

  /** Is `el` inside an element of the page that scrolls by itself (it overflows its own box)? */
  function inScroller(el) {
    for (var n = el.parentElement; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
      var cs = window.getComputedStyle(n);
      if ((/(auto|scroll|hidden)/.test(cs.overflowY) && n.scrollHeight > n.clientHeight + 1) ||
          (/(auto|scroll|hidden)/.test(cs.overflowX) && n.scrollWidth > n.clientWidth + 1)) return true;
    }
    return false;
  }

  /** The tops (document px) of the page's slides (its scroll-snap points), sorted, without duplicates. */
  function slideTops() {
    var tops = [];
    var add = function (y) {
      y = Math.round(y);
      if (!(y >= 0 && y < BOARD_MAX)) return;
      for (var i = 0; i < tops.length; i++) if (Math.abs(tops[i] - y) < 2) return;
      tops.push(y);
    };
    var all = document.body ? document.body.getElementsByTagName('*') : [];
    for (var i = 0; i < all.length && i < MAX_SCAN && tops.length < MAX_SLIDES; i++) {
      var a = String(window.getComputedStyle(all[i]).scrollSnapAlign || 'none');
      if (a === 'none' || a.indexOf('none') === 0) continue; // none, or none in the block axis
      var r = all[i].getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && !inScroller(all[i])) add(r.top + (window.scrollY || 0));
    }
    return tops.sort(function (x, y) { return x - y; });
  }

  /** The keys that step a presentation (the wrapper's editor/slides.ts has the same list). */
  var STEP_KEYS = { ArrowRight: 1, ArrowDown: 1, PageDown: 1, ArrowLeft: 1, ArrowUp: 1, PageUp: 1, ' ': 1, Spacebar: 1 };

  /** Is the user typing into the page (a field, an editable element)? */
  function typingIn(t) {
    var tag = t && t.localName ? String(t.localName).toLowerCase() : '';
    return tag === 'input' || tag === 'textarea' || tag === 'select' || !!(t && t.isContentEditable);
  }

  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !e.defaultPrevented) post({ type: 'key', key: 'Escape' });
    else if (!native && STEP_KEYS[e.key] === 1 && !e.altKey && !e.ctrlKey && !e.metaKey && !e.isComposing && !typingIn(e.target)) {
      // after the page's own handlers have run: a key the page took (its own navigation) stays its own
      setTimeout(function () {
        if (!e.defaultPrevented) post({ type: 'key', key: e.key, shift: !!e.shiftKey });
      }, 0);
    } else if (native && (e.key === 'k' || e.key === 'K') && !e.repeat && !e.altKey && !e.ctrlKey && !e.metaKey && !e.isComposing && !typingIn(e.target)) {
      // K, the hidden view's laser (on or off), when the page leaves it, as above; once while held
      setTimeout(function () {
        if (!e.defaultPrevented) post({ type: 'key', key: 'k' });
      }, 0);
    }
  });

  // The parent's select tool: a link under a point (probe), and following it (click).
  window.addEventListener('message', function (e) {
    if (e.source !== parentWin) return;
    var d = e.data;
    if (d && d.source === 'artifacts-canvas' && d.type === 'mode') {
      var toScroller = d.native !== true && d.scroller === true;
      if (scroller && !toScroller) setScroller(false);
      setNative(d.native === true);
      if (toScroller && (!scroller || d.epoch !== scrollEpoch)) setScroller(true, d.epoch, d.y);
      return;
    }
    if (d && d.source === 'artifacts-canvas' && d.type === 'scroll-to') {
      if (!scroller || native || d.epoch !== scrollEpoch) return;
      var sy = Number(d.y);
      var sq = Number(d.seq);
      if (!isFinite(sy) || !isFinite(sq)) return;
      scrollSeq = sq;
      scrollTarget(Math.max(0, sy));
      return;
    }
    if (d && d.source === 'artifacts-canvas' && d.type === 'laser') {
      laserOn = d.on === true;
      syncLaser();
      return;
    }
    if (d && d.source === 'artifacts-canvas' && d.type === 'motion') {
      cameraMoved();
      return;
    }
    if (d && d.source === 'artifacts-canvas' && d.type === 'slides') {
      var at = typeof d.hash === 'string' && d.hash.length > 1 ? anchorTarget(d.hash) : null;
      post({ type: 'slides', id: String(d.id || '').slice(0, 32), tops: native ? [] : slideTops(), target: at });
      return;
    }
    if (!d || d.source !== 'artifacts-canvas' || (d.type !== 'probe' && d.type !== 'click')) return;
    var x = Number(d.x);
    var y = Number(d.y);
    var ln = isFinite(x) && isFinite(y) ? linkOf(document.elementFromPoint(x - (window.scrollX || 0), y - (window.scrollY || 0))) : null;
    if (d.type === 'probe') {
      post({ type: 'probe', id: String(d.id || '').slice(0, 32), link: !!(ln && ln.url && ln.url.protocol !== 'javascript:') });
      return;
    }
    if (ln) follow(ln, d.newTab === true);
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
  window.addEventListener('load', function () {
    reportTitle(); reportSize(); checkBg();
    setTimeout(revealScroll, 0); // after the page's own load handlers
  });
})();
