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
    image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.5"/><path d="M21 16l-5-5-9 9"/>',
    'log-out': '<path d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4M16 17l5-5-5-5M21 12H9"/>'
  };
  var ico = function (n) { return '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true" style="width:22px;height:22px">' + IC[n] + '</svg>'; };
  var ico16 = function (n) { return '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">' + IC[n] + '</svg>'; };
  var TEMPLATE = '<div class="ck-root">' +
    '<div class="ck-head" style="max-width:1000px"><div><h2 style="margin:0">Gate</h2><div class="ck-sub">Search an attendee, check them in or out</div></div></div>' +
    '<div class="ck-gate">' +
      '<div class="ck-col full">' +
        '<div class="card pad ck-searchcard">' +
          '<label for="gate-search-input" class="thlbl" style="display:block;margin-bottom:6px">Search name or enter code</label>' +
          '<div class="ck-search ck-bigsearch">' + ico16('search') + '<input type="search" id="gate-search-input" placeholder="Search name or enter code" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="search"></div>' +
          '<div id="gate-search-results" class="ck-results" hidden></div>' +
        '</div>' +
        '<div id="gate-detail" hidden></div>' +
      '</div>' +
      '<div class="ck-col">' +
        '<div class="ck-stats">' +
          '<div class="card ck-stat in"><span class="l">Inside venue</span><span id="gate-count-inside" class="n">0</span></div>' +
          '<div class="card ck-stat"><span class="l">Total entered</span><span id="gate-count-total-in" class="n">0</span></div>' +
          '<div class="card ck-stat out"><span class="l">Checked out</span><span id="gate-count-total-out" class="n">0</span></div>' +
        '</div>' +
        '<div class="card pad">' +
          '<label for="gate-token-input" class="thlbl" style="display:block;text-align:center">Quick code</label>' +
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
          '<div><b style="color:var(--ok)">Check in</b>Search or enter code &rarr; wristband &rarr; bag check</div>' +
          '<div><b style="color:var(--warn)">Check out</b>Search or enter code &rarr; process check out</div>' +
        '</div></div>' +
        '<div><h3 class="sh" style="margin-top:0">Recent gate movements</h3><div class="card ck-recent"><div id="gate-activity-log"></div></div></div>' +
      '</div>' +
    '</div>' +
    '<div id="gate-photo-modal" class="overlay" role="dialog" aria-modal="true" aria-label="Licence photo" style="align-items:center" hidden><img id="gate-photo-img" alt="Driver\'s licence" style="max-width:100%;max-height:90dvh;border-radius:10px;background:#000"></div>' +
  '</div>';

  var input, feedback, sIn, sOut, sTimer, sSeq, polling, acting, cur, curSeq, detTimer, loadingDet;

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
      if (cur) refreshDetail();
    } catch (e) {
      if (e.message !== 'Signed out') showFeedback('error', 'Could not reach the server. Check your connection and try again.');
    }
    acting = false;
    if (root) { $('btn-in').disabled = false; $('btn-out').disabled = false; }
  }

  function personRow(m) {
    return '<button type="button" class="ck-res ck-pick" data-act="pick" data-token="' + esc(m.token) + '"><span class="nm"><b>' + esc(m.first_name) + ' ' + esc(m.last_name) + '</b>' +
      '<span class="ck-tok">#' + esc(m.token || 'N/A') + '</span> ' +
      '<span class="tag ' + statusTag(m.status) + '">' + esc(STATUS_LABEL[m.status] || m.status) + '</span>' +
      (m.checked_in ? '<span class="tag g">INSIDE</span>' : '') + '</span></button>';
  }
  function setResults(html) { sOut.innerHTML = html; sOut.hidden = !html; }
  async function runSearch() {
    var q = sIn.value.trim(), seq = ++sSeq;
    if (q.length < 2) { setResults(''); return; }
    try {
      var r = await api('GET', '/api/gate/search?q=' + encodeURIComponent(q));
      if (seq !== sSeq) return;
      var rows = r.ok ? (r.data.rows || []) : [];
      if (rows.length) setResults(rows.map(personRow).join(''));
      else if (/^[A-Za-z0-9]{4}$/.test(q)) setResults('<p class="mut small" style="text-align:center;padding:10px 0">No name match. Press Enter to open code #' + esc(q.toUpperCase()) + '.</p>');
      else setResults('<p class="mut small" style="text-align:center;padding:10px 0">No matching guests</p>');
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
    var alertBox = st[2] ? '<div class="ck-alert ' + st[0] + '">' + esc(st[2]) + '</div>' : '';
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
  async function openDetail(token, scroll) {
    token = String(token || '').toUpperCase();
    var seq = ++curSeq;
    try {
      var r = await api('GET', '/api/gate/guest/' + encodeURIComponent(token));
      if (seq !== curSeq) return false;
      if (!r.ok) { showFeedback('error', r.status === 404 ? 'No attendee with code #' + token + '.' : 'Could not load that attendee.'); return false; }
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
      if (!r.ok) { showFeedback('error', (r.data && r.data.error) || 'Could not add note.'); return; }
      ta.value = '';
      $('gate-notes').innerHTML = notesHtml(r.data.notes);
    } catch (e) { /* ignore */ }
  }
  async function pick(token) {
    var ok = await openDetail(token, true);
    if (ok) { setResults(''); sIn.value = ''; sSeq++; }
  }
  /* ---------- events ---------- */
  function onTokenInput() {
    var v = input.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
    if (v !== input.value) input.value = v;
  }
  function onTokenKey(e) { if (e.key === 'Enter') { e.preventDefault(); gateAction('in'); } }
  function onSearchInput() {
    clearTimeout(sTimer);
    sTimer = setTimeout(runSearch, 200);
  }
  function onSearchKey(e) {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    var q = sIn.value.trim();
    if (/^[A-Za-z0-9]{4}$/.test(q)) pick(q);
    else { var first = sOut.querySelector('[data-act="pick"]'); if (first) first.click(); }
  }
  function onKey(e) {
    if (!root) return;
    if (e.key === 'Escape' && !$('gate-photo-modal').hidden) { $('gate-photo-modal').hidden = true; return; }
    if (e.key === 'Enter' && e.target && e.target.getAttribute && e.target.getAttribute('data-act') === 'zoom') zoom(e.target.getAttribute('data-src'));
  }
  function zoom(src) { $('gate-photo-img').setAttribute('src', src); $('gate-photo-modal').hidden = false; }
  function onVisible() { if (!document.hidden) refresh(); }
  function onClick(e) {
    var b = e.target.closest('[data-act]');
    if (!b) return;
    switch (b.getAttribute('data-act')) {
      case 'in': gateAction('in'); break;
      case 'out': gateAction('out'); break;
      case 'pick': pick(b.getAttribute('data-token')); break;
      case 'det-in': detailAction(b.getAttribute('data-token'), 'in'); break;
      case 'det-out': detailAction(b.getAttribute('data-token'), 'out'); break;
      case 'close-detail': closeDetail(); break;
      case 'add-note': addNote(); break;
      case 'zoom': zoom(b.getAttribute('data-src')); break;
    }
  }
  function listen(target, type, fn) { target.addEventListener(type, fn); bound.push([target, type, fn]); }

  function mount(el) {
    if (root) unmount();
    root = el;
    polling = false; acting = false; sTimer = null; sSeq = 0; cur = null; curSeq = 0; loadingDet = false;
    root.innerHTML = TEMPLATE;
    input = $('gate-token-input'); feedback = $('gate-feedback');
    sIn = $('gate-search-input'); sOut = $('gate-search-results');
    listen(input, 'input', onTokenInput);
    listen(input, 'keydown', onTokenKey);
    listen(sIn, 'input', onSearchInput);
    listen(sIn, 'keydown', onSearchKey);
    listen($('gate-photo-modal'), 'click', function () { $('gate-photo-modal').hidden = true; });
    listen(root, 'click', onClick);
    listen(document, 'keydown', onKey);
    listen(document, 'visibilitychange', onVisible);
    timer = setInterval(function () { if (!document.hidden) refresh(); }, 3000);
    detTimer = setInterval(function () { if (!document.hidden) refreshDetail(); }, 5000);
    refresh();
  }
  function unmount() {
    clearInterval(timer); timer = null;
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
