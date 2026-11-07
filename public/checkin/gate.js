'use strict';
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var icons = function () { if (window.lucide) window.lucide.createIcons(); };
  var PAGE = '/gate';

  async function api(method, url, body) {
    var r = await fetch(url, { method: method, credentials: 'same-origin', headers: body !== undefined ? { 'content-type': 'application/json' } : undefined, body: body !== undefined ? JSON.stringify(body) : undefined });
    if (r.status === 401) { location.replace('/login?next=' + PAGE); throw new Error('Signed out'); }
    var j = await r.json().catch(function () { return {}; });
    return { ok: r.ok, status: r.status, data: j };
  }

  /* ---------- header: nav by permission + sign out ---------- */
  function renderNav(s) {
    var pages = s.pages || [], links = [];
    if (pages.indexOf('gate') >= 0) links.push(['/gate', 'Gate']);
    if (pages.indexOf('checkin') >= 0) links.push(['/checkin', 'Admin']);
    links.push(['/', 'Portal']);
    $('topnav').innerHTML = links.map(function (l) {
      var on = l[0] === PAGE;
      return '<a href="' + esc(l[0]) + '"' + (on ? ' aria-current="page"' : '') + ' class="px-2.5 py-1 text-[11px] font-semibold rounded-md transition ' + (on ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-400 hover:text-white') + '">' + esc(l[1]) + '</a>';
    }).join('');
    $('who').textContent = (s.user && s.user.name) || '';
  }
  async function signOut() {
    try { await fetch('/api/auth/sign-out', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}' }); } catch (e) { /* ignore */ }
    location.href = '/login';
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
  var polling = false;
  async function refresh() {
    if (polling) return;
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
  setInterval(function () { if (!document.hidden) refresh(); }, 3000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) refresh(); });

  /* ---------- check in / out ---------- */
  var input = $('gate-token-input'), feedback = $('gate-feedback');
  input.addEventListener('input', function () {
    var v = input.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
    if (v !== input.value) input.value = v;
  });
  input.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); gateAction('in'); } });

  function showFeedback(tone, msg) {
    feedback.className = 'p-3 sm:p-2.5 rounded-xl text-center text-sm sm:text-xs font-bold ' + (BADGE[tone] || BADGE.warn);
    feedback.textContent = msg;
  }
  var acting = false;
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
    $('btn-in').disabled = false; $('btn-out').disabled = false;
  }

  /* ---------- search modal ---------- */
  var sIn = $('gate-search-modal-input'), sOut = $('gate-search-results'), sTimer = null, sSeq = 0;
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
  sIn.addEventListener('input', function () { clearTimeout(sTimer); sTimer = setTimeout(runSearch, 250); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeSearch(); });
  $('gate-search-modal').addEventListener('click', function (e) { if (e.target === e.currentTarget) closeSearch(); });

  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-act]');
    if (!b) return;
    switch (b.getAttribute('data-act')) {
      case 'in': gateAction('in'); break;
      case 'out': gateAction('out'); break;
      case 'open-search': openSearch(); break;
      case 'close-search': closeSearch(); break;
      case 'pick': input.value = b.getAttribute('data-token') || ''; closeSearch(); input.focus(); break;
      case 'signout': signOut(); break;
    }
  });

  /* ---------- init ---------- */
  icons();
  api('GET', '/api/session').then(function (r) { if (r.ok) renderNav(r.data); }).catch(function () {});
  refresh();
})();
