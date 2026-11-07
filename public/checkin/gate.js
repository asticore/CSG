(function () {
  'use strict';
  var root = null, timer = null, bound = [];
  var $ = function (id) { return root ? root.querySelector('#' + id) : null; };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var PAGE = '/gate';
  var IC = {
    search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    'log-in': '<path d="M15 3h4a2 2 0 012 2v14a2 2 0 01-2 2h-4M10 17l5-5-5-5M15 12H3"/>',
    'log-out': '<path d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4M16 17l5-5-5-5M21 12H9"/>'
  };
  var ico = function (n) { return '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true" style="width:22px;height:22px">' + IC[n] + '</svg>'; };
  var ico16 = function (n) { return '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">' + IC[n] + '</svg>'; };
  var TEMPLATE = '<div class="ck-root">' +
    '<div class="ck-head" style="max-width:1000px"><div><h2 style="margin:0">Gate</h2><div class="ck-sub">Live capacity and code entry</div></div><span class="sp"></span>' +
      '<button type="button" class="b" data-act="open-search">' + ico16('search') + 'Search name</button></div>' +
    '<div class="ck-gate">' +
      '<div class="ck-col">' +
        '<div class="ck-stats">' +
          '<div class="card ck-stat in"><span class="l">Inside venue</span><span id="gate-count-inside" class="n">0</span></div>' +
          '<div class="card ck-stat"><span class="l">Total entered</span><span id="gate-count-total-in" class="n">0</span></div>' +
          '<div class="card ck-stat out"><span class="l">Checked out</span><span id="gate-count-total-out" class="n">0</span></div>' +
        '</div>' +
        '<div class="card pad">' +
          '<label for="gate-token-input" class="thlbl" style="display:block;text-align:center">Enter 4-character security code</label>' +
          '<input type="text" id="gate-token-input" class="ck-code" maxlength="4" placeholder="A7X9" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" enterkeyhint="go">' +
          '<div class="ck-btns">' +
            '<button type="button" id="btn-in" class="b ck-in ck-big" data-act="in">' + ico('log-in') + 'Check IN</button>' +
            '<button type="button" id="btn-out" class="b ck-out ck-big" data-act="out">' + ico('log-out') + 'Check OUT</button>' +
          '</div>' +
        '</div>' +
        '<div id="gate-feedback" class="ck-fb" role="status" aria-live="polite" hidden></div>' +
      '</div>' +
      '<div class="ck-col">' +
        '<div class="card pad"><div class="thlbl" style="margin-bottom:8px">Quick gate steps</div><div class="ck-steps">' +
          '<div><b style="color:var(--ok)">Check in</b>Enter 4-character code &rarr; wristband &rarr; bag check</div>' +
          '<div><b style="color:var(--warn)">Check out</b>Enter 4-character code &rarr; process check out</div>' +
        '</div></div>' +
        '<div><h3 class="sh" style="margin-top:0">Recent gate movements</h3><div class="card ck-recent"><div id="gate-activity-log"></div></div></div>' +
      '</div>' +
    '</div>' +
    '<div id="gate-search-modal" class="overlay" role="dialog" aria-modal="true" aria-label="Search guest security code" hidden><div class="modal">' +
      '<div class="ck-modal-hd"><h2>Search guest code</h2><button type="button" class="ck-x" data-act="close-search" aria-label="Close">' + ico16('x') + '</button></div>' +
      '<input type="search" id="gate-search-modal-input" placeholder="Type first or last name..." autocomplete="off" style="width:100%;margin:8px 0 12px">' +
      '<div id="gate-search-results" style="max-height:55dvh;overflow:auto"></div>' +
    '</div></div>' +
  '</div>';

  var input, feedback, sIn, sOut, sTimer, sSeq, polling, acting;

  async function api(method, url, body) {
    var r = await fetch(url, { method: method, credentials: 'same-origin', headers: body !== undefined ? { 'content-type': 'application/json' } : undefined, body: body !== undefined ? JSON.stringify(body) : undefined });
    if (r.status === 401) { location.replace('/login?next=' + PAGE); throw new Error('Signed out'); }
    var j = await r.json().catch(function () { return {}; });
    if (!root) throw new Error('Signed out'); // unmounted while the request was in flight
    return { ok: r.ok, status: r.status, data: j };
  }

  /* ---------- helpers ---------- */
  var TAG = { ok: 'g', warn: 'w', out: 'w', error: 'r' };
  function actionTag(action) {
    if (action === 'CHECK IN') return 'g';
    if (action === 'DENIED') return 'r';
    return 'w';
  }
  function statusTag(st) {
    if (st === 'approved') return 'g';
    if (st === 'conditional') return 'w';
    if (st === 'rejected') return 'r';
    return '';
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
      return '<div class="ck-rec"><div style="min-width:0"><b>' + esc(log.guest_name) + '</b><span class="t">' + esc(localTime(log.timestamp)) + '</span></div>' +
        '<span class="tag ' + actionTag(log.action) + '" style="flex:none">' + esc(log.action) + ' (#' + esc(log.token) + ')</span></div>';
    }).join('') || '<div class="ck-rec mut small">No movements yet.</div>';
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
    feedback.className = 'ck-fb ' + (TAG[tone] ? tone : 'warn');
    feedback.hidden = false;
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
    $('gate-search-modal').hidden = false;
    document.body.style.overflow = 'hidden';
    sIn.value = '';
    runSearch();
    sIn.focus();
  }
  function closeSearch() {
    $('gate-search-modal').hidden = true;
    document.body.style.overflow = '';
  }
  async function runSearch() {
    var q = sIn.value.trim(), seq = ++sSeq;
    if (q.length < 2) { sOut.innerHTML = '<p class="mut small" style="text-align:center;padding:10px 0">Type at least 2 letters</p>'; return; }
    try {
      var r = await api('GET', '/api/gate/search?q=' + encodeURIComponent(q));
      if (seq !== sSeq) return;
      var rows = r.ok ? (r.data.rows || []) : [];
      sOut.innerHTML = rows.length ? rows.map(function (m) {
        return '<div class="ck-res"><div class="nm"><b>' + esc(m.first_name) + ' ' + esc(m.last_name) + '</b>' +
          '<span class="ck-tok">#' + esc(m.token || 'N/A') + '</span> ' +
          '<span class="tag ' + statusTag(m.status) + '">' + esc(STATUS_LABEL[m.status] || m.status) + '</span>' +
          (m.checked_in ? '<span class="tag g">INSIDE</span>' : '') + '</div>' +
          '<button type="button" class="b p" style="flex:none" data-act="pick" data-token="' + esc(m.token) + '">Select</button></div>';
      }).join('') : '<p class="mut small" style="text-align:center;padding:10px 0">No matching guests</p>';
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
