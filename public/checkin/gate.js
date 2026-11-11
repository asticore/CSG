(function () {
  'use strict';
  var root = null, timer = null, bound = [];
  var $ = function (id) { return root ? root.querySelector('#' + id) : null; };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var PAGE = '/gate', LS = 'csg-gate-event';
  var IC = {
    search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    'log-in': '<path d="M15 3h4a2 2 0 012 2v14a2 2 0 01-2 2h-4M10 17l5-5-5-5M15 12H3"/>',
    image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.5"/><path d="M21 16l-5-5-9 9"/>',
    'log-out': '<path d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4M16 17l5-5-5-5M21 12H9"/>'
  };
  var ico16 = function (n) { return '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">' + IC[n] + '</svg>'; };

  var TEMPLATE = '<div class="ck-root">' +
    '<div class="ck-head" style="max-width:1000px"><div><h2 style="margin:0">Gate</h2><div class="ck-sub">Find an attendee, check them in or out</div></div></div>' +
    '<div id="gate-body" style="max-width:1000px"></div>' +
    '<div id="gate-cond-modal" class="overlay" role="dialog" aria-modal="true" aria-label="Conditions of Entry" hidden><div class="modal ev-modal"><h2>Conditions of Entry</h2><div id="gate-cond-name" class="ev-site" style="margin-bottom:8px"></div><div id="gate-cond-body" class="ev-cond"></div><div class="acts"><button type="button" class="b" data-act="cond-close">Close</button></div></div></div>' +
    '<div id="gate-photo-modal" class="overlay" role="dialog" aria-modal="true" aria-label="Licence photo" style="align-items:center" hidden><img id="gate-photo-img" alt="Driver\'s licence" style="max-width:100%;max-height:90dvh;border-radius:10px;background:#000"></div>' +
  '</div>';
  var MAIN = '<div id="gate-eventbar"></div>' +
    '<div class="gt-tabs"><div class="seg" role="tablist"><button type="button" role="tab" data-act="tab" data-tab="overview" id="gt-tab-overview">Overview</button><button type="button" role="tab" data-act="tab" data-tab="find" id="gt-tab-find">Find person</button></div></div>' +
    '<div id="gate-overview">' +
      '<div class="gt-stats">' +
        '<div class="card ck-stat in"><span class="l">Inside venue</span><span id="gate-count-inside" class="n">0</span></div>' +
        '<div class="card ck-stat"><span class="l">Total entered</span><span id="gate-count-total-in" class="n">0</span></div>' +
        '<div class="card ck-stat out"><span class="l">Checked out</span><span id="gate-count-total-out" class="n">0</span></div>' +
        '<div class="card ck-stat bad"><span class="l">Denied</span><span id="gate-count-denied" class="n">0</span></div>' +
      '</div>' +
      '<h3 class="sh" style="margin-top:0">Recent movements</h3><div class="card ck-recent" style="max-height:none"><div id="gate-activity-log"></div></div>' +
    '</div>' +
    '<div id="gate-find" hidden>' +
      '<div class="card pad ck-searchcard">' +
        '<label for="gate-search-input" class="thlbl" style="display:block;margin-bottom:6px">Name or 4-character code</label>' +
        '<div class="gt-find"><div class="ck-search ck-bigsearch">' + ico16('search') + '<input type="search" id="gate-search-input" placeholder="Search name or enter code" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="search"></div>' +
        '<button type="button" class="b p" data-act="search">Search</button></div>' +
        '<div id="gate-search-results" class="ck-results" hidden></div>' +
      '</div>' +
      '<div id="gate-feedback" class="ck-fb" role="status" aria-live="polite" hidden style="margin-top:12px"></div>' +
      '<div id="gate-detail" hidden style="margin-top:12px"></div>' +
    '</div>';

  var sIn, sOut, sTimer, sSeq, polling, acting, cur, curSeq, detTimer, loadingDet, feedback;
  var events = [], evId = '', tabNow = 'overview', evTimer = null;

  async function api(method, url, body) {
    var h = {};
    if (body !== undefined) h['content-type'] = 'application/json';
    if (url.indexOf('/api/gate/') === 0) h['x-event-id'] = evId;
    var r = await fetch(url, { method: method, credentials: 'same-origin', headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
    if (r.status === 401) { location.replace('/login?next=' + PAGE); throw new Error('Signed out'); }
    var j = await r.json().catch(function () { return {}; });
    if (!root) throw new Error('Signed out'); // unmounted while the request was in flight
    if (r.status === 403 && j && j.code === 'EVENT_REQUIRED') { eventProblem(j.error); throw new Error('Event required'); }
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
  function evRange(e) {
    var a = new Date(e.starts_at), b = new Date(e.ends_at), o = { weekday: 'short', day: 'numeric', month: 'short' }, t = { hour: 'numeric', minute: '2-digit' };
    return a.toLocaleDateString(undefined, o) + ' ' + a.toLocaleTimeString(undefined, t) + ' - ' + (a.toDateString() === b.toDateString() ? '' : b.toLocaleDateString(undefined, o) + ' ') + b.toLocaleTimeString(undefined, t);
  }
  var defaultConditions = '';
  function openConditions() {
    var e = curEvent();
    $('gate-cond-name').textContent = e ? e.name : '';
    $('gate-cond-body').innerHTML = String((e && e.conditions) || defaultConditions).split(/\n\s*\n/).map(function (p) {
      p = p.trim(); return !p ? '' : p.indexOf('# ') === 0 ? '<h4>' + esc(p.slice(2)) + '</h4>' : '<p>' + esc(p) + '</p>';
    }).join('');
    $('gate-cond-modal').hidden = false;
  }
  function curEvent() { return events.filter(function (e) { return e.id === evId; })[0]; }

  /* ---------- event selection ---------- */
  function emptyState(msg) {
    stopPolling();
    $('gate-body').innerHTML = '<div class="card pad gt-empty"><h3>No event to work</h3><p class="mut" style="margin:0 0 14px">' + esc(msg || 'You are not rostered on an event that is open right now. The gate opens before your shift; the event team sets the time for each event.') + '</p><button type="button" class="b" data-act="reload">Check again</button></div>';
  }
  function eventProblem(msg) { if (root) emptyState(msg); }
  function renderEventBar() {
    var e = curEvent(), bar = $('gate-eventbar');
    if (!bar) return;
    bar.innerHTML = '<div class="card gt-event"><div class="info"><div class="thlbl">Event</div><div class="nm">' + esc(e ? e.name : '') + '</div>' +
      '<div class="sub">' + esc((e && e.site ? e.site + ' - ' : '') + (e ? evRange(e) : '')) + '</div>' +
      '<button type="button" class="ev-linkbtn small" data-act="cond-open">Conditions of Entry' + (e && e.conditions ? ' (this event)' : '') + '</button></div>' +
      (events.length > 1 ? '<select id="gate-event-select" aria-label="Choose event">' + events.map(function (x) { return '<option value="' + esc(x.id) + '"' + (x.id === evId ? ' selected' : '') + '>' + esc(x.name) + '</option>'; }).join('') + '</select>' : '') + '</div>';
  }
  function chooseEvent(id) {
    evId = id;
    try { localStorage.setItem(LS, id); } catch (e) {}
    cur = null; curSeq++; sSeq++;
    renderMain();
  }
  async function loadEvents() {
    if (!root) return;
    $('gate-body').innerHTML = '<p class="mut">Loading...</p>';
    var r;
    try { r = await api('GET', '/api/events'); } catch (e) { if (e.message !== 'Signed out' && e.message !== 'Event required') $('gate-body').innerHTML = '<div class="note err">Could not reach the server.</div>'; return; }
    if (!r.ok) { $('gate-body').innerHTML = '<div class="note err">' + esc(r.data.error || 'Could not load your events.') + '</div>'; return; }
    var now = Date.now();
    defaultConditions = r.data.default_conditions || '';
    events = (r.data.events || []).filter(function (e) { return e.gate_open && now <= Date.parse(e.ends_at) + (+e.gate_close_after_min || 0) * 60000; });
    var saved = ''; try { saved = localStorage.getItem(LS) || ''; } catch (e) {}
    var pick = events.filter(function (e) { return e.id === saved; })[0] ||
      events.filter(function (e) { return now >= Date.parse(e.starts_at); })[0] || events[0];
    if (!pick) { evId = ''; emptyState(); return; }
    chooseEvent(pick.id);
  }
  function renderMain() {
    $('gate-body').innerHTML = MAIN;
    sIn = $('gate-search-input'); sOut = $('gate-search-results'); feedback = $('gate-feedback');
    renderEventBar();
    setTab(tabNow);
  }
  function setTab(t) {
    tabNow = t;
    $('gate-overview').hidden = t !== 'overview';
    $('gate-find').hidden = t !== 'find';
    ['overview', 'find'].forEach(function (k) { var b = $('gt-tab-' + k); b.className = k === t ? 'on' : ''; b.setAttribute('aria-selected', k === t ? 'true' : 'false'); });
    if (t === 'overview') { startPolling(); refresh(); } else { stopPolling(); if (sIn) sIn.focus(); }
  }
  function startPolling() { stopPolling(); timer = setInterval(function () { if (!document.hidden) refresh(); }, 3000); }
  function stopPolling() { if (timer) clearInterval(timer); timer = null; }

  /* ---------- stats + recent ---------- */
  function renderRecent(rows) {
    var el = $('gate-activity-log'); if (!el) return;
    el.innerHTML = (rows || []).slice(0, 10).map(function (log) {
      var cls = log.action === 'CHECK IN' ? 'in' : log.action === 'DENIED' ? 'den' : 'out';
      return '<div class="gt-rec ' + cls + '"><div class="who"><b>' + esc(log.guest_name) + '</b><span class="t">' + esc(localTime(log.timestamp)) + ' &middot; #' + esc(log.token) + '</span></div>' +
        '<span class="tag ' + actionTag(log.action) + '" style="flex:none">' + esc(log.action) + '</span></div>';
    }).join('') || '<div class="ck-rec mut small">No movements yet.</div>';
  }
  async function refresh() {
    if (!root || polling || !evId || !$('gate-count-inside')) return;
    polling = true;
    try {
      var r = await Promise.all([api('GET', '/api/gate/stats'), api('GET', '/api/gate/recent')]);
      if (r[0].ok && $('gate-count-inside')) {
        $('gate-count-inside').textContent = r[0].data.inside;
        $('gate-count-total-in').textContent = r[0].data.totalIn;
        $('gate-count-total-out').textContent = r[0].data.totalOut;
        $('gate-count-denied').textContent = r[0].data.denied || 0;
      }
      if (r[1].ok) renderRecent(r[1].data.rows);
    } catch (e) { /* offline: keep last numbers */ }
    polling = false;
  }
  function showFeedback(tone, msg) {
    if (!feedback) return;
    feedback.className = 'ck-fb ' + (TAG[tone] ? tone : 'warn');
    feedback.hidden = false;
    feedback.textContent = msg;
  }

  function personRow(m) {
    return '<button type="button" class="ck-res ck-pick" data-act="pick" data-token="' + esc(m.token) + '"><span class="nm"><b>' + esc(m.first_name) + ' ' + esc(m.last_name) + '</b>' +
      '<span class="ck-tok">#' + esc(m.token || 'N/A') + '</span> ' +
      '<span class="tag ' + statusTag(m.status) + '">' + esc(STATUS_LABEL[m.status] || m.status) + '</span>' +
      (m.checked_in ? '<span class="tag g">INSIDE</span>' : '') + '</span></button>';
  }
  function setResults(html) { sOut.innerHTML = html; sOut.hidden = !html; }
  async function runSearch(explicit) {
    var q = sIn.value.trim(), seq = ++sSeq;
    if (q.length < 2) { setResults(''); if (explicit) setResults('<p class="mut small" style="text-align:center;padding:10px 0">Type at least 2 letters of a name, or a 4-character code.</p>'); return; }
    try {
      if (explicit && /^[A-Za-z0-9]{4}$/.test(q) && await openDetail(q, true, true)) { if (seq === sSeq) { setResults(''); sIn.value = ''; } return; }
      var r = await api('GET', '/api/gate/search?q=' + encodeURIComponent(q));
      if (seq !== sSeq) return;
      var rows = r.ok ? (r.data.rows || []) : [];
      if (rows.length) setResults(rows.map(personRow).join(''));
      else setResults('<p class="mut small" style="text-align:center;padding:10px 0">No matching guests' + (/^[A-Za-z0-9]{4}$/.test(q) ? ' or code #' + esc(q.toUpperCase()) : '') + '</p>');
    } catch (e) { /* ignore */ }
  }

  /* ---------- attendee detail ---------- */
  var STATUS_BANNER = {
    approved: ['g', 'APPROVED', ''],
    conditional: ['w', 'CONDITIONAL', 'Ask additional security questions'],
    rejected: ['r', 'REJECTED', 'DO NOT ADMIT'],
    pending_review: ['', 'PENDING', 'Not approved yet']
  };
  function banner(st) {
    var b = STATUS_BANNER[st] || STATUS_BANNER.pending_review;
    return '<span class="tag ' + b[0] + '">' + esc(b[1]) + '</span>';
  }
  function stateTag(ci) { return ci ? '<span class="tag g">INSIDE</span>' : '<span class="tag">OUTSIDE</span>'; }
  function localDateTime(ts) {
    var d = new Date(String(ts || '').replace(' ', 'T') + 'Z');
    return isNaN(d) ? String(ts || '') : d.toLocaleString();
  }
  function actBtns(m, big) {
    var cls = big ? ' ck-big' : ' sm';
    return '<div class="ck-btns"><button type="button" class="b ck-in' + cls + '" data-act="det-in" data-token="' + esc(m.token) + '">' + ico16('log-in') + 'Check IN</button>' +
      '<button type="button" class="b ck-out' + cls + '" data-act="det-out" data-token="' + esc(m.token) + '">' + ico16('log-out') + 'Check OUT</button></div>';
  }
  function notesHtml(notes) {
    return (notes && notes.length) ? notes.map(function (n) {
      return '<div class="ck-note"><div class="hd"><b>' + esc(n.author_name || 'Staff') + '</b><span class="mut small">' + esc(localDateTime(n.created_at)) + '</span></div><div class="bd">' + esc(n.body) + '</div></div>';
    }).join('') : '<span class="small mut">No notes yet.</span>';
  }
  function photoHtml(g, side) {
    var has = side === 'front' ? g.has_front : g.has_back, label = side === 'front' ? 'Front' : 'Back';
    var src = '/api/gate/guest/' + encodeURIComponent(g.token) + '/licence?side=' + side;
    return '<figure class="ck-ph"><figcaption>' + label + '</figcaption>' + (has
      ? '<img src="' + esc(src) + '" alt="Driver\'s licence ' + label.toLowerCase() + '" data-act="zoom" data-src="' + esc(src) + '" tabindex="0">'
      : '<div class="ck-miss small">' + ico16('image') + '<div>' + label + ' missing</div></div>') + '</figure>';
  }
  function row(label, val) { return val ? '<div><small>' + label + '</small><span>' + esc(val) + '</span></div>' : ''; }
  function renderDetail(d) {
    var g = d.guest, el = $('gate-detail'), st = STATUS_BANNER[g.status] || STATUS_BANNER.pending_review;
    var voucher = ((g.verifier_first_name || '') + ' ' + (g.verifier_last_name || '')).trim();
    var alertBox = (st[2] ? '<div class="ck-alert ' + st[0] + '">' + esc(st[2]) + '</div>' : '') +
      (g.screening === 'flagged' ? '<div class="ck-alert r">Flagged in pre-event screening. Read the notes below and tell your supervisor before admitting.</div>' : '');
    var keepNote = $('gate-note-input') ? $('gate-note-input').value : '';
    var group = (d.group || []);
    el.innerHTML = '<div class="card pad ck-detail">' +
      '<div class="ck-dhead"><div style="min-width:0"><h2 class="ck-dname">' + esc(g.first_name) + ' ' + esc(g.last_name) + '</h2>' +
        '<div><span class="ck-tok" style="font-size:18px">#' + esc(g.token) + '</span> ' + banner(g.status) + stateTag(g.checked_in) + '</div></div>' +
        '<button type="button" class="ck-x" data-act="close-detail" aria-label="Close attendee">' + ico16('x') + '</button></div>' +
      alertBox +
      actBtns(g, true) +
      '<div class="ck-det">' + row('Phone', g.phone) + row('Email', g.email) + row('Residence', g.residence) + row('Community', g.community) +
        row('Voucher / verifier', voucher) + row('Accompanying', g.accompanying) + row('Social media', g.social_handle) + '</div>' +
      '<div class="ck-lbl">Driver\'s licence</div>' +
      '<div class="ck-lic2">' + photoHtml(g, 'front') + photoHtml(g, 'back') + '</div>' +
      '<div class="ck-lbl" style="margin-top:14px">Family group (' + group.length + ')</div>' +
      '<div class="ck-box">' + group.map(function (m) {
        var me = m.token === g.token;
        return '<div class="ck-member' + (me ? ' me' : '') + '"><div class="who"><b>' + esc(m.first_name) + ' ' + esc(m.last_name) + '</b>' +
          '<div class="small mut">' + esc(m.is_primary ? 'Primary contact' : (m.family_rel || 'Relative')) + (me ? ' (viewing)' : '') + '</div>' +
          '<div><span class="ck-tok">#' + esc(m.token) + '</span> ' + banner(m.status) + stateTag(m.checked_in) + '</div></div>' +
          actBtns(m, false) + '</div>';
      }).join('') + '</div>' +
      '<div class="ck-lbl">Notes</div>' +
      '<div class="ck-box"><div id="gate-notes">' + notesHtml(d.notes) + '</div>' +
        '<textarea id="gate-note-input" rows="2" maxlength="1000" placeholder="Add a note..." aria-label="New note" style="width:100%;margin-top:8px"></textarea>' +
        '<div style="margin-top:8px"><button type="button" class="b p" data-act="add-note">Add note</button></div></div>' +
    '</div>';
    if (keepNote) $('gate-note-input').value = keepNote;
    el.hidden = false;
  }
  async function openDetail(token, scroll, silent) {
    token = String(token || '').toUpperCase();
    var seq = ++curSeq;
    try {
      var r = await api('GET', '/api/gate/guest/' + encodeURIComponent(token));
      if (seq !== curSeq) return false;
      if (!r.ok) { if (silent) return false; showFeedback('error', r.status === 404 ? 'No attendee with code #' + token + '.' : 'Could not load that attendee.'); return false; }
      var fresh = cur !== token;
      cur = token;
      if (fresh && $('gate-note-input')) $('gate-note-input').value = '';
      var keep = fresh ? '' : ($('gate-note-input') ? $('gate-note-input').value : '');
      renderDetail(r.data);
      if (keep) $('gate-note-input').value = keep;
      if (scroll) $('gate-detail').scrollIntoView({ block: 'start', behavior: 'smooth' });
      return true;
    } catch (e) { return false; }
  }
  function closeDetail() { cur = null; curSeq++; $('gate-detail').hidden = true; $('gate-detail').innerHTML = ''; }
  async function refreshDetail() {
    if (!root || !cur || loadingDet) return;
    var a = document.activeElement;
    if (a && a.id === 'gate-note-input') return;
    loadingDet = true;
    try { await openDetail(cur, false); } catch (e) { /* ignore */ }
    loadingDet = false;
  }
  async function detailAction(token, kind) {
    if (acting) return;
    acting = true;
    root.querySelectorAll('#gate-detail button').forEach(function (b) { b.disabled = true; });
    try {
      var r = await api('POST', '/api/gate/action', { code: token, action: kind });
      var d = r.data || {};
      showFeedback(d.message ? d.tone : 'error', d.message || 'Something went wrong. Please try again.');
      await openDetail(cur || token, false);
      refresh();
    } catch (e) {
      if (e.message !== 'Signed out') showFeedback('error', 'Could not reach the server. Check your connection and try again.');
    }
    acting = false;
    if (root) root.querySelectorAll('#gate-detail button').forEach(function (b) { b.disabled = false; });
  }
  async function addNote() {
    var ta = $('gate-note-input'), body = ta ? ta.value.trim() : '';
    if (!cur || !body) return;
    try {
      var r = await api('POST', '/api/gate/guest/' + encodeURIComponent(cur) + '/notes', { body: body });
      if (!r.ok) { if (silent) return false; showFeedback('error', (r.data && r.data.error) || 'Could not add note.'); return; }
      ta.value = '';
      $('gate-notes').innerHTML = notesHtml(r.data.notes);
    } catch (e) { /* ignore */ }
  }
  async function pick(token) {
    var ok = await openDetail(token, true);
    if (ok) { setResults(''); sIn.value = ''; sSeq++; }
  }
  /* ---------- events ---------- */
  function onSearchInput() {
    clearTimeout(sTimer);
    sTimer = setTimeout(function () { runSearch(false); }, 300);
  }
  function onSearchKey(e) {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    clearTimeout(sTimer);
    runSearch(true);
  }
  function onKey(e) {
    if (!root) return;
    if (e.key === 'Escape' && !$('gate-photo-modal').hidden) { $('gate-photo-modal').hidden = true; return; }
    if (e.key === 'Escape' && !$('gate-cond-modal').hidden) { $('gate-cond-modal').hidden = true; return; }
    if (e.key === 'Enter' && e.target && e.target.getAttribute && e.target.getAttribute('data-act') === 'zoom') zoom(e.target.getAttribute('data-src'));
    if (e.target && e.target.id === 'gate-search-input') onSearchKey(e);
  }
  function zoom(src) { $('gate-photo-img').setAttribute('src', src); $('gate-photo-modal').hidden = false; }
  function onVisible() { if (!document.hidden && tabNow === 'overview') refresh(); }
  function onChange(e) { if (e.target && e.target.id === 'gate-event-select') chooseEvent(e.target.value); }
  function onInput(e) { if (e.target && e.target.id === 'gate-search-input') onSearchInput(); }
  function onClick(e) {
    var b = e.target.closest('[data-act]');
    if (!b) return;
    switch (b.getAttribute('data-act')) {
      case 'tab': setTab(b.getAttribute('data-tab')); break;
      case 'search': clearTimeout(sTimer); runSearch(true); break;
      case 'reload': loadEvents(); break;
      case 'pick': pick(b.getAttribute('data-token')); break;
      case 'det-in': detailAction(b.getAttribute('data-token'), 'in'); break;
      case 'det-out': detailAction(b.getAttribute('data-token'), 'out'); break;
      case 'close-detail': closeDetail(); break;
      case 'add-note': addNote(); break;
      case 'zoom': zoom(b.getAttribute('data-src')); break;
      case 'cond-open': openConditions(); break;
      case 'cond-close': $('gate-cond-modal').hidden = true; break;
    }
  }
  function listen(target, type, fn) { target.addEventListener(type, fn); bound.push([target, type, fn]); }

  function ensureCss() {
    if (document.querySelector('link[data-csg-events]')) return;
    var l = document.createElement('link'); l.rel = 'stylesheet'; l.href = '/vendor/csg-events.css'; l.setAttribute('data-csg-events', '1');
    document.head.appendChild(l);
  }
  function mount(el) {
    if (root) unmount();
    ensureCss();
    root = el;
    polling = false; acting = false; sTimer = null; sSeq = 0; cur = null; curSeq = 0; loadingDet = false; tabNow = 'overview'; evId = ''; events = [];
    root.innerHTML = TEMPLATE;
    listen($('gate-photo-modal'), 'click', function () { $('gate-photo-modal').hidden = true; });
    listen(root, 'click', onClick);
    listen(root, 'change', onChange);
    listen(root, 'input', onInput);
    listen(document, 'keydown', onKey);
    listen(document, 'visibilitychange', onVisible);
    detTimer = setInterval(function () { if (!document.hidden && tabNow === 'find') refreshDetail(); }, 5000);
    loadEvents();
  }
  function unmount() {
    stopPolling();
    clearInterval(detTimer); detTimer = null;
    clearTimeout(sTimer);
    bound.forEach(function (x) { x[0].removeEventListener(x[1], x[2]); });
    bound = [];
    document.body.style.overflow = '';
    if (root) root.innerHTML = '';
    root = null;
  }
  window.CSGGate = { mount: mount, unmount: unmount };
})();
