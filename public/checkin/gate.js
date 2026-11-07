(function () {
  'use strict';
  var root = null, timer = null, bound = [];
  var $ = function (id) { return root ? root.querySelector('#' + id) : null; };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var icons = function () { if (window.lucide) window.lucide.createIcons(); };
  var PAGE = '/gate';
  var TEMPLATE = `<div class="ck"><div class="bg-slate-950 text-slate-100 rounded-2xl p-2 sm:p-4 font-sans antialiased">
    <section id="view-gate" class="w-full">
      <div class="max-w-md mx-auto bg-slate-900 border border-slate-800 rounded-2xl shadow-xl p-4 space-y-3">

        <div class="flex items-center justify-between border-b border-slate-800 pb-2 gap-2">
          <div>
            <h2 class="text-sm font-bold text-white">Gate Security Desk</h2>
            <p class="text-[10px] text-slate-400">Live Capacity &amp; Token Entry Scanner</p>
          </div>
          <button type="button" data-act="open-search" class="px-3 py-2 sm:px-2.5 sm:py-1.5 bg-indigo-900/60 hover:bg-indigo-800 text-indigo-300 border border-indigo-700/50 rounded-lg text-xs font-bold transition flex items-center space-x-1 flex-none">
            <i data-lucide="search" class="w-4 h-4 sm:w-3.5 sm:h-3.5"></i>
            <span>Search Name</span>
          </button>
        </div>

        <div class="bg-slate-950 p-2.5 rounded-xl border border-indigo-500/30 text-[11px] space-y-1">
          <span class="text-indigo-400 font-bold uppercase text-[9px] block">Quick Gate Steps:</span>
          <div class="grid grid-cols-2 gap-2 text-slate-300">
            <div class="bg-slate-900 p-1.5 rounded border border-slate-800">
              <span class="text-emerald-400 font-bold block">Check In:</span>
              <span>Enter 4-char code &rarr; Wristband &rarr; Bag check</span>
            </div>
            <div class="bg-slate-900 p-1.5 rounded border border-slate-800">
              <span class="text-amber-400 font-bold block">Check Out:</span>
              <span>Enter 4-char code &rarr; Process Check Out</span>
            </div>
          </div>
        </div>

        <div class="grid grid-cols-3 gap-2 bg-slate-950 p-3 rounded-xl border border-slate-800 text-center">
          <div>
            <span class="text-[10px] font-bold text-emerald-400 uppercase">Inside Venue</span>
            <p id="gate-count-inside" class="text-2xl sm:text-xl font-black text-white">0</p>
          </div>
          <div>
            <span class="text-[10px] font-bold text-slate-400 uppercase">Total Entered</span>
            <p id="gate-count-total-in" class="text-2xl sm:text-xl font-black text-slate-300">0</p>
          </div>
          <div>
            <span class="text-[10px] font-bold text-amber-400 uppercase">Checked Out</span>
            <p id="gate-count-total-out" class="text-2xl sm:text-xl font-black text-slate-300">0</p>
          </div>
        </div>

        <div class="space-y-2 bg-slate-950 p-3 rounded-xl border border-slate-800">
          <label for="gate-token-input" class="block text-xs font-medium text-slate-300 text-center">Enter 4-Character Security Code</label>
          <input type="text" id="gate-token-input" maxlength="4" placeholder="e.g. A7X9" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" enterkeyhint="go" class="w-full text-center text-2xl sm:text-xl font-mono uppercase font-black bg-slate-900 border border-slate-700 rounded-xl py-3 sm:py-2 text-indigo-400 tracking-widest focus:outline-none focus:border-indigo-500">

          <div class="grid grid-cols-2 gap-2 pt-1">
            <button type="button" id="btn-in" data-act="in" class="bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white py-4 sm:py-2.5 rounded-xl font-bold text-sm sm:text-xs shadow-lg shadow-emerald-600/30 transition flex items-center justify-center space-x-1">
              <i data-lucide="log-in" class="w-5 h-5 sm:w-4 sm:h-4"></i>
              <span>Check IN</span>
            </button>
            <button type="button" id="btn-out" data-act="out" class="bg-amber-600 hover:bg-amber-500 disabled:opacity-60 text-white py-4 sm:py-2.5 rounded-xl font-bold text-sm sm:text-xs shadow-lg shadow-amber-600/30 transition flex items-center justify-center space-x-1">
              <i data-lucide="log-out" class="w-5 h-5 sm:w-4 sm:h-4"></i>
              <span>Check OUT</span>
            </button>
          </div>
        </div>

        <div id="gate-feedback" role="status" aria-live="polite" class="hidden p-3 rounded-xl text-center text-sm sm:text-xs font-bold"></div>

        <div>
          <h3 class="text-xs font-bold text-slate-300 mb-1.5">Recent Gate Movements</h3>
          <div id="gate-activity-log" class="space-y-1.5 max-h-72 sm:max-h-48 overflow-y-auto"></div>
        </div>

      </div>
    </section>
  <div id="gate-search-modal" role="dialog" aria-modal="true" aria-label="Search guest security code" class="hidden fixed inset-0 z-[2000] bg-slate-950/80 backdrop-blur-sm flex items-start sm:items-center justify-center p-4">
    <div class="bg-slate-900 border border-slate-800 rounded-2xl max-w-md w-full p-4 space-y-3 shadow-2xl mt-8 sm:mt-0">
      <div class="flex items-center justify-between border-b border-slate-800 pb-2">
        <h3 class="text-xs font-bold text-white">Search Guest Security Code</h3>
        <button type="button" data-act="close-search" aria-label="Close" class="text-slate-400 hover:text-white p-1">
          <i data-lucide="x" class="w-5 h-5 sm:w-4 sm:h-4"></i>
        </button>
      </div>

      <input type="search" id="gate-search-modal-input" placeholder="Type first or last name..." autocomplete="off" class="w-full bg-slate-950 border border-slate-700 rounded-xl p-3 sm:p-2.5 text-base sm:text-xs text-white focus:outline-none focus:border-indigo-500">

      <div id="gate-search-results" class="max-h-[55dvh] sm:max-h-60 overflow-y-auto space-y-1.5"></div>
    </div>
  </div></div></div>`;

  var input, feedback, sIn, sOut, sTimer, sSeq, polling, acting;

  async function api(method, url, body) {
    var r = await fetch(url, { method: method, credentials: 'same-origin', headers: body !== undefined ? { 'content-type': 'application/json' } : undefined, body: body !== undefined ? JSON.stringify(body) : undefined });
    if (r.status === 401) { location.replace('/login?next=' + PAGE); throw new Error('Signed out'); }
    var j = await r.json().catch(function () { return {}; });
    if (!root) throw new Error('Signed out'); // unmounted while the request was in flight
    return { ok: r.ok, status: r.status, data: j };
  }

  /* ---------- helpers ---------- */
  var BADGE = {
    ok: 'bg-emerald-950 text-emerald-300 border border-emerald-800',
    warn: 'bg-amber-950 text-amber-300 border border-amber-800',
    out: 'bg-amber-950 text-amber-300 border border-amber-800',
    error: 'bg-rose-950 text-rose-300 border border-rose-800'
  };
  function actionBadge(action) {
    if (action === 'CHECK IN') return BADGE.ok;
    if (action === 'DENIED') return BADGE.error;
    return BADGE.warn;
  }
  function statusBadge(st) {
    if (st === 'approved') return 'bg-emerald-950 text-emerald-300 border border-emerald-800';
    if (st === 'conditional') return 'bg-amber-950 text-amber-300 border border-amber-800';
    if (st === 'rejected') return 'bg-rose-950 text-rose-300 border border-rose-800';
    return 'bg-indigo-950 text-indigo-300 border border-indigo-800';
  }
  var STATUS_LABEL = { approved: 'APPROVED', conditional: 'CONDITIONAL', rejected: 'FLAGGED / DENIED', pending_review: 'PENDING REVIEW' };
  function localTime(ts) {
    if (!ts) return '';
    var d = new Date(String(ts).replace(' ', 'T') + 'Z');
    return isNaN(d) ? String(ts) : d.toLocaleTimeString();
  }

  /* ---------- stats + recent ---------- */
  function renderRecent(rows) {
    $('gate-activity-log').innerHTML = (rows || []).slice(0, 5).map(function (log) {
      return '<div class="flex items-center justify-between gap-2 text-[11px] bg-slate-950 p-2 rounded-lg border border-slate-800">' +
        '<div class="min-w-0"><span class="font-bold text-white block truncate">' + esc(log.guest_name) + '</span>' +
        '<span class="text-[10px] sm:text-[9px] text-slate-500 font-mono">' + esc(localTime(log.timestamp)) + '</span></div>' +
        '<span class="px-2 py-0.5 rounded text-[10px] font-mono font-bold flex-none ' + actionBadge(log.action) + '">' + esc(log.action) + ' (#' + esc(log.token) + ')</span></div>';
    }).join('');
  }
  async function refresh() {
    if (!root || polling) return;
    polling = true;
    try {
      var r = await Promise.all([api('GET', '/api/gate/stats'), api('GET', '/api/gate/recent')]);
      if (r[0].ok) {
        $('gate-count-inside').textContent = r[0].data.inside;
        $('gate-count-total-in').textContent = r[0].data.totalIn;
        $('gate-count-total-out').textContent = r[0].data.totalOut;
      }
      if (r[1].ok) renderRecent(r[1].data.rows);
    } catch (e) { /* offline: keep last numbers */ }
    polling = false;
  }
  function showFeedback(tone, msg) {
    feedback.className = 'p-3 sm:p-2.5 rounded-xl text-center text-sm sm:text-xs font-bold ' + (BADGE[tone] || BADGE.warn);
    feedback.textContent = msg;
  }
  async function gateAction(kind) {
    if (acting) return;
    var code = input.value.trim().toUpperCase();
    if (code.length !== 4) { showFeedback('warn', 'Please enter a valid 4-character code.'); return; }
    acting = true;
    $('btn-in').disabled = true; $('btn-out').disabled = true;
    try {
      var r = await api('POST', '/api/gate/action', { code: code, action: kind });
      var d = r.data || {};
      if (!d.message) { showFeedback('error', r.status === 403 ? 'You do not have access to the gate.' : 'Something went wrong. Please try again.'); }
      else {
        showFeedback(d.tone, d.message);
        if (d.tone === 'error') input.select();
        else if (d.message.indexOf('valid 4-character') < 0) { input.value = ''; input.focus(); }
      }
      refresh();
    } catch (e) {
      if (e.message !== 'Signed out') showFeedback('error', 'Could not reach the server. Check your connection and try again.');
    }
    acting = false;
    if (root) { $('btn-in').disabled = false; $('btn-out').disabled = false; }
  }

  function openSearch() {
    $('gate-search-modal').classList.remove('hidden');
    document.body.style.overflow = 'hidden';
    sIn.value = '';
    runSearch();
    sIn.focus();
  }
  function closeSearch() {
    $('gate-search-modal').classList.add('hidden');
    document.body.style.overflow = '';
  }
  async function runSearch() {
    var q = sIn.value.trim(), seq = ++sSeq;
    if (q.length < 2) { sOut.innerHTML = '<p class="text-center text-xs text-slate-500 py-3">Type at least 2 letters</p>'; return; }
    try {
      var r = await api('GET', '/api/gate/search?q=' + encodeURIComponent(q));
      if (seq !== sSeq) return;
      var rows = r.ok ? (r.data.rows || []) : [];
      sOut.innerHTML = rows.length ? rows.map(function (m) {
        return '<div class="flex items-center justify-between gap-2 p-2 bg-slate-950 rounded-xl border border-slate-800">' +
          '<div class="min-w-0"><span class="text-xs font-bold text-white block truncate">' + esc(m.first_name) + ' ' + esc(m.last_name) + '</span>' +
          '<span class="text-[10px] font-mono text-indigo-400">Token: #' + esc(m.token || 'N/A') + '</span>' +
          '<span class="ml-1 px-1.5 py-0.5 rounded text-[9px] font-bold ' + statusBadge(m.status) + '">' + esc(STATUS_LABEL[m.status] || m.status) + '</span>' +
          (m.checked_in ? '<span class="ml-1 px-1.5 py-0.5 rounded text-[9px] font-bold bg-slate-800 text-slate-300 border border-slate-700">INSIDE</span>' : '') + '</div>' +
          '<button type="button" data-act="pick" data-token="' + esc(m.token) + '" class="px-3 py-2 sm:px-2.5 sm:py-1 flex-none bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-xs font-bold">Select Code</button></div>';
      }).join('') : '<p class="text-center text-xs text-slate-500 py-3">No matching guests</p>';
    } catch (e) { /* ignore */ }
  }
  /* ---------- events ---------- */
  function onTokenInput() {
    var v = input.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
    if (v !== input.value) input.value = v;
  }
  function onTokenKey(e) { if (e.key === 'Enter') { e.preventDefault(); gateAction('in'); } }
  function onSearchInput() { clearTimeout(sTimer); sTimer = setTimeout(runSearch, 250); }
  function onKey(e) { if (e.key === 'Escape' && root) closeSearch(); }
  function onVisible() { if (!document.hidden) refresh(); }
  function onBackdrop(e) { if (e.target === e.currentTarget) closeSearch(); }
  function onClick(e) {
    var b = e.target.closest('[data-act]');
    if (!b) return;
    switch (b.getAttribute('data-act')) {
      case 'in': gateAction('in'); break;
      case 'out': gateAction('out'); break;
      case 'open-search': openSearch(); break;
      case 'close-search': closeSearch(); break;
      case 'pick': input.value = b.getAttribute('data-token') || ''; closeSearch(); input.focus(); break;
    }
  }
  function listen(target, type, fn) { target.addEventListener(type, fn); bound.push([target, type, fn]); }

  function mount(el) {
    if (root) unmount();
    root = el;
    polling = false; acting = false; sTimer = null; sSeq = 0;
    root.innerHTML = TEMPLATE;
    input = $('gate-token-input'); feedback = $('gate-feedback');
    sIn = $('gate-search-modal-input'); sOut = $('gate-search-results');
    listen(input, 'input', onTokenInput);
    listen(input, 'keydown', onTokenKey);
    listen(sIn, 'input', onSearchInput);
    listen($('gate-search-modal'), 'click', onBackdrop);
    listen(root, 'click', onClick);
    listen(document, 'keydown', onKey);
    listen(document, 'visibilitychange', onVisible);
    icons();
    timer = setInterval(function () { if (!document.hidden) refresh(); }, 3000);
    refresh();
  }
  function unmount() {
    clearInterval(timer); timer = null;
    clearTimeout(sTimer);
    bound.forEach(function (x) { x[0].removeEventListener(x[1], x[2]); });
    bound = [];
    document.body.style.overflow = '';
    if (root) root.innerHTML = '';
    root = null;
  }
  window.CSGGate = { mount: mount, unmount: unmount };
})();
