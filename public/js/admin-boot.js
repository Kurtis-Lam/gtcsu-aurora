/* Aurora admin: loading screen controller.
 *
 * This is a classic (non-module) script on purpose. It starts running as soon
 * as the page is parsed, so the loading screen is animated while the Firebase
 * modules are still downloading. The main app (js/admin.js) reports progress
 * through window.AdminBoot.
 *
 * Percent model: every stage owns a slice of the bar. The number jumps to the
 * start of a stage as soon as the app reports it, then slowly creeps toward
 * (but never reaches) the start of the next stage, so the bar keeps moving
 * while a slow network request is in flight and never claims it is finished
 * before it is.
 */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var overlay = $('boot');
  if (!overlay) return;

  var pctEl = $('boot-pct');
  var barEl = $('boot-bar-fill');
  var typeEl = $('boot-type');
  var hintEl = $('boot-hint');
  var actionsEl = $('boot-actions');
  var liveEl = $('boot-live');
  var stepEls = {};
  Array.prototype.forEach.call(overlay.querySelectorAll('[data-step]'), function (el) {
    stepEls[el.getAttribute('data-step')] = el;
  });

  // Web fonts are added from here instead of a <link> in <head>, so a slow
  // fonts.googleapis.com can never delay the first paint of this screen.
  try {
    var fonts = document.createElement('link');
    fonts.rel = 'stylesheet';
    fonts.href = 'https://fonts.googleapis.com/css2?family=Cinzel:wght@600&family=Manrope:wght@400;500;600;700;800&display=swap';
    document.head.appendChild(fonts);
  } catch (e) { /* system fonts are fine */ }

  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // `at` = percent at which the stage begins. `step` = checklist row it lights up.
  var STAGES = [
    // init: waiting for the Firebase scripts to download
    { key: 'init', at: 0, step: 'connect', lines: ['Waking the aurora\u2026', 'Establishing a secure connection\u2026', 'Handshaking with Firebase\u2026'] },
    // auth: scripts are running, waiting for Firebase to restore the session
    { key: 'auth', at: 20, step: 'session', lines: ['Checking your session\u2026', 'Looking for a saved sign-in\u2026'] },
    // access: the user is known, checking they are an admin
    { key: 'access', at: 45, step: 'access', lines: ['Verifying admin permissions\u2026', 'Checking your credentials\u2026'] },
    // data: loading analytics and feedback
    { key: 'data', at: 62, step: 'data', lines: ['Loading site analytics\u2026', 'Fetching the feedback inbox\u2026'] },
    { key: 'ready', at: 100, step: 'data', lines: ['All set.'] }
  ];
  var STEP_ORDER = ['connect', 'session', 'access', 'data'];

  var stageIndex = 0;
  var floorPct = 0;        // lowest value the display may show right now
  var shown = 0;           // value currently shown (float)
  var running = false;
  var rafId = 0;
  var lastTick = 0;
  var typeTimer = 0;
  var rotateTimer = 0;
  var slowTimer = 0;
  var stuckTimer = 0;
  var failTimer = 0;
  var lineIndex = 0;
  var visible = true;
  var failed = false;

  function stageByKey(key) {
    for (var i = 0; i < STAGES.length; i++) if (STAGES[i].key === key) return i;
    return -1;
  }

  function ceilingPct() {
    var next = STAGES[Math.min(stageIndex + 1, STAGES.length - 1)];
    return stageIndex >= STAGES.length - 1 ? 100 : Math.max(floorPct, next.at - 2);
  }

  function paint() {
    var v = Math.max(0, Math.min(100, shown));
    var whole = Math.floor(v + 0.0001);
    pctEl.textContent = whole + '%';
    barEl.style.transform = 'scaleX(' + (v / 100).toFixed(4) + ')';
    overlay.setAttribute('aria-valuenow', String(whole));
  }

  function tick(now) {
    if (!running) return;
    var dt = Math.min(64, now - (lastTick || now));
    lastTick = now;
    var ceil = ceilingPct();
    if (shown < floorPct) {
      // Catch up to the reported milestone quickly but not instantly.
      shown += Math.max(0.15, (floorPct - shown) * 0.12) * (dt / 16);
      if (shown > floorPct) shown = floorPct;
    } else if (shown < ceil) {
      // Creep: exponential approach to the ceiling, ~6s time constant.
      shown += (ceil - shown) * (dt / 6000);
    }
    paint();
    rafId = requestAnimationFrame(tick);
  }

  function startLoop() {
    if (running) return;
    running = true;
    lastTick = 0;
    rafId = requestAnimationFrame(tick);
  }

  function stopLoop() {
    running = false;
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
  }

  /* ---------- text transition ---------- */
  function typeText(text) {
    clearTimeout(typeTimer);
    if (reduceMotion || !typeEl.textContent) {
      typeEl.classList.remove('swapping');
      typeEl.textContent = text;
      return;
    }
    if (typeEl.textContent === text) return;
    typeEl.classList.add('swapping');
    typeTimer = setTimeout(function () {
      typeEl.textContent = text;
      typeEl.classList.remove('swapping');
    }, 180);
  }

  function showLine() {
    var lines = STAGES[stageIndex].lines;
    typeText(lines[lineIndex % lines.length]);
  }

  function restartRotation() {
    clearInterval(rotateTimer);
    lineIndex = 0;
    showLine();
    if (STAGES[stageIndex].lines.length > 1) {
      rotateTimer = setInterval(function () { lineIndex++; showLine(); }, 2600);
    }
  }

  function renderSteps() {
    var current = STEP_ORDER.indexOf(STAGES[stageIndex].step);
    var ready = STAGES[stageIndex].key === 'ready';
    STEP_ORDER.forEach(function (name, i) {
      var el = stepEls[name];
      if (!el) return;
      el.classList.toggle('done', ready || i < current);
      el.classList.toggle('active', !ready && i === current);
    });
  }

  function announce(text) { if (liveEl) liveEl.textContent = text; }

  /* ---------- slow / stuck handling ---------- */
  function clearWatchers() {
    clearTimeout(slowTimer); clearTimeout(stuckTimer); clearTimeout(failTimer);
  }

  function armWatchers() {
    clearWatchers();
    hintEl.textContent = '';
    hintEl.classList.remove('show');
    actionsEl.classList.add('hidden');
    slowTimer = setTimeout(function () {
      hintEl.textContent = 'Taking longer than usual \u2014 the connection to Google may be slow.';
      hintEl.classList.add('show');
    }, 8000);
    stuckTimer = setTimeout(function () {
      actionsEl.classList.remove('hidden');
    }, 20000);
    // The Firebase modules never arrived (blocked CDN, offline, ad blocker).
    failTimer = setTimeout(function () {
      if (stageIndex === 0) {
        api.fail('The admin scripts could not be loaded. Check your internet connection or any browser extension that blocks gstatic.com, then reload.');
      }
    }, 15000);
  }

  /* ---------- public API ---------- */
  function setStage(key, force) {
    var idx = stageByKey(key);
    if (idx < 0 || failed) return;
    if (!force && idx < stageIndex) return;
    stageIndex = idx;
    floorPct = Math.max(force ? 0 : floorPct, STAGES[idx].at);
    if (force) shown = Math.min(shown, floorPct);
    renderSteps();
    restartRotation();
    announce(STAGES[idx].lines[0].replace('\u2026', ''));
    startLoop();
  }

  var api = {
    stage: function (key) { setStage(key, false); },

    // Fine-grained progress inside the "data" stage: done of total loaders finished.
    data: function (done, total) {
      if (failed || stageIndex < stageByKey('data') || !total) return;
      var start = STAGES[stageByKey('data')].at;
      floorPct = Math.max(floorPct, start + (98 - start) * (done / total));
    },

    // Show the loader again (after the Google popup returns, or on sign-out/in).
    restart: function (key) {
      clearTimeout(typeTimer);
      failed = false;
      visible = true;
      overlay.classList.remove('leaving', 'error');
      overlay.classList.remove('hidden');
      overlay.setAttribute('aria-hidden', 'false');
      document.documentElement.classList.add('booting');
      document.body.classList.remove('is-ready');
      stageIndex = 0;
      floorPct = 0;
      shown = 0;
      paint();
      setStage(key || 'auth', true);
      armWatchers();
    },

    // Fill to 100%, show a closing line, then fade out and call back.
    // opts.text overrides the message; opts.quick skips the pause (sign-in screen).
    finish: function (name, done, opts) {
      if (failed) return;
      opts = opts || {};
      clearWatchers();
      setStage('ready');
      floorPct = 100;
      var text = opts.text || (name ? 'Welcome back, ' + name + '.' : 'All set.');
      typeText(text);
      announce(opts.text || 'Dashboard ready');
      var wait = reduceMotion ? 0 : (opts.quick ? 350 : 800);
      setTimeout(function () {
        overlay.classList.add('leaving');
        setTimeout(function () {
          api.hide();
          if (done) done();
        }, reduceMotion ? 0 : 450);
      }, wait);
    },

    // Hide immediately (used to reveal the sign-in card).
    hide: function () {
      clearWatchers();
      stopLoop();
      clearTimeout(typeTimer);
      clearInterval(rotateTimer);
      visible = false;
      overlay.classList.add('hidden');
      overlay.classList.remove('leaving');
      overlay.setAttribute('aria-hidden', 'true');
      document.documentElement.classList.remove('booting');
    },

    fail: function (message) {
      failed = true;
      clearWatchers();
      stopLoop();
      clearInterval(rotateTimer);
      overlay.classList.add('error');
      typeText(message || 'Something went wrong while loading.');
      hintEl.textContent = '';
      hintEl.classList.remove('show');
      actionsEl.classList.remove('hidden');
      announce(message || 'Loading failed');
    },

    isVisible: function () { return visible; }
  };

  var reloadBtn = $('boot-reload');
  if (reloadBtn) reloadBtn.addEventListener('click', function () { window.location.reload(); });

  window.AdminBoot = api;

  // Kick off immediately: the module graph has not even started to execute yet.
  document.documentElement.classList.add('booting');
  paint();
  setStage('init', true);
  armWatchers();
})();