(function () {
  'use strict';
  var root = null, timer = null, bound = [];
  var $ = function (id) { return root ? root.querySelector('#' + id) : null; };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var PAGE = '/checkin';
  var IC = {
    upload: '<path d="M12 15V4M7 9l5-5 5 5M4 15v4a1 1 0 001 1h14a1 1 0 001-1v-4"/>',
    download: '<path d="M12 4v11M7 10l5 5 5-5M4 15v4a1 1 0 001 1h14a1 1 0 001-1v-4"/>',
    refresh: '<path d="M20 11a8 8 0 00-14.9-3M4 4v4h4M4 13a8 8 0 0014.9 3M20 20v-4h-4"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
    ok: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M9 12l2 2 4-4"/>',
    alert: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M12 8v5M12 16h.01"/>',
    down: '<path d="M6 9l6 6 6-6"/>',
    qr: '<rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><path d="M14 14h3v3h-3zM20 14v.01M14 20h.01M17 20h4v-3"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16v4zM14 6l4 4"/>',
    image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.5"/><path d="M21 16l-5-5-9 9"/>'
  };
  var ico = function (n) { return '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">' + IC[n] + '</svg>'; };
  var TEMPLATE = '<div class="ck-root">' +
    '<div class="ck-head"><h2>Check-in admin</h2>' +
      '<span class="tag">Live polling (3s)</span><span class="tag g">Unique 4-character codes</span><span class="sp"></span>' +
      '<div class="ck-tools">' +
        '<button type="button" class="b p" data-act="import">' + ico('upload') + 'Import CSV / XLSX</button>' +
        '<input type="file" id="admin-file-input" accept=".csv, .xlsx, .xls" hidden>' +
        '<button type="button" class="b" data-act="export">' + ico('download') + 'Export CSV</button>' +
        '<button type="button" class="b" data-act="refresh">' + ico('refresh') + 'Refresh</button>' +
      '</div></div>' +
    '<div class="seg" role="group" aria-label="Check-in sections">' +
      '<button type="button" id="admin-subtab-attendees" data-act="subtab" data-tab="attendees" class="on" aria-pressed="true">Attendees</button>' +
      '<button type="button" id="admin-subtab-movements" data-act="subtab" data-tab="movements" aria-pressed="false">Movements</button>' +
      '<button type="button" id="admin-subtab-links" data-act="subtab" data-tab="links" aria-pressed="false">Form Links</button>' +
    '</div>' +
    '<div id="admin-filters" class="ck-filters">' +
      '<select id="admin-filter-status" aria-label="Filter by status">' +
        '<option value="all">All statuses</option><option value="approved">Approved / Safe</option><option value="conditional">Conditional</option>' +
        '<option value="rejected">Flagged / Denied</option><option value="pending_review">Pending review</option>' +
      '</select>' +
      '<select id="admin-filter-screen" aria-label="Filter by screening">' +
        '<option value="all">All screening</option><option value="">Not screened yet</option><option value="cleared">Screened: cleared</option><option value="flagged">Screened: flagged</option>' +
      '</select>' +
      '<select id="admin-filter-form" aria-label="Filter by form"><option value="all">All forms</option></select>' +
      '<div class="ck-search">' + ico('search') + '<input type="text" id="admin-search-input" aria-label="Search guests" placeholder="Search name, email, phone, code..." autocomplete="off"></div>' +
      '<span class="sp"></span><span id="admin-count" class="mut small"></span>' +
    '</div>' +
    '<div id="admin-panel-attendees" class="card"><table>' +
      '<thead><tr><th>Code</th><th>Guest</th><th>Relationship / group</th><th>Contact</th><th>ID photos</th><th>Screening</th><th>Status</th><th></th></tr></thead>' +
      '<tbody id="admin-table-body"></tbody></table></div>' +
    '<div id="admin-panel-movements" hidden>' +
      '<div class="ck-filters">' +
        '<div class="ck-search">' + ico('search') + '<input type="text" id="mv-search" aria-label="Search movements" placeholder="Search name, code, detail..." autocomplete="off"></div>' +
        '<select id="mv-action" aria-label="Filter by action"><option value="">All actions</option></select>' +
        '<input type="date" id="mv-from" aria-label="From date"><input type="date" id="mv-to" aria-label="To date">' +
        '<button type="button" class="b" id="mv-clear">Clear</button>' +
        '<span class="sp"></span><span id="mv-count" class="mut small"></span>' +
      '</div>' +
      '<div class="card"><div id="admin-movements-scroll" class="ck-scroll"><table>' +
      '<thead><tr><th>Time</th><th>Code</th><th>Guest</th><th>Action</th><th>Details</th><th>Status result</th><th>Operator</th></tr></thead>' +
      '<tbody id="admin-movements-table-body"></tbody></table></div></div></div>' +
    '<div id="admin-panel-links" hidden>' +
      '<div class="card pad" id="link-builder" style="margin-bottom:14px">' +
        '<h3 style="margin:0" id="link-builder-title">Create a form link</h3>' +
        '<p class="small mut" style="margin:2px 0 0">Send a pre-check form ahead of the event so the team can screen people before they arrive, or use an on-the-day form at the gate. Choose what each form asks for.</p>' +
        '<div class="grid2" style="margin-top:12px">' +
          '<label>Label<input type="text" id="link-label" maxlength="80" placeholder="e.g. Pre-check: email invite"></label>' +
          '<label>Purpose<select id="link-kind"><option value="precheck">Pre-check (before the event)</option><option value="gate">On the day (at the gate)</option></select></label>' +
          '<label class="full">Event<select id="link-event"><option value="">No event (standard Conditions of Entry)</option></select></label>' +
          '<label>Opens<input type="datetime-local" id="link-opens" aria-describedby="link-time-help"></label>' +
          '<label>Closes<input type="datetime-local" id="link-closes" aria-describedby="link-time-help"></label>' +
          '<div class="full small mut" id="link-time-help">Leave Opens empty to open now. Leave Closes empty to close a pre-check form when the event starts, or an on-the-day form when the gate closes (3 days if there is no event).</div>' +
          '<label class="full">What the form asks for<select id="link-preset"><option value="basic">Basic: name, email, phone</option><option value="full">Full: everything incl. licence, residence, voucher, family</option><option value="custom">Custom: choose each field</option></select></label>' +
        '</div>' +
        '<div id="link-fields" class="ck-fields" hidden></div>' +
        '<div class="ck-linkacts"><button type="button" class="b p" id="link-save" data-act="link-create">' + ico('plus') + 'Create link</button>' +
          '<button type="button" class="b" id="link-cancel" data-act="link-cancel" hidden>Cancel edit</button><span id="link-err" class="small bad-t" role="alert"></span></div>' +
        '<div id="link-created" class="note ok" style="margin:12px 0 0" hidden><b>New link created</b>' +
          '<div class="ck-copyrow"><input type="text" id="link-created-url" readonly aria-label="New link URL"><button type="button" class="b" id="link-created-copy" data-act="copy" data-url="">Copy</button></div></div>' +
      '</div>' +
      '<div id="admin-links-list"></div>' +
    '</div>' +
    '<div id="photo-zoom" class="overlay" role="dialog" aria-modal="true" aria-label="Licence photo" style="z-index:2100;align-items:center" hidden><img id="photo-zoom-img" alt="Driver\'s licence" style="max-width:100%;max-height:90dvh;border-radius:10px;background:#000"></div>' +
    '<div id="modal-guest-details" class="overlay" role="dialog" aria-modal="true" aria-label="Guest details" hidden><div class="modal">' +
      '<div class="ck-modal-hd"><div><h2 id="modal-det-name">Guest details</h2><span id="modal-det-token" class="ck-tok">#--</span></div>' +
        '<button type="button" class="ck-x" data-act="close-modal" aria-label="Close">' + ico('x') + '</button></div>' +
      '<div class="ck-det">' +
        '<div><small>Email</small><span id="modal-det-email" class="ck-mono">--</span></div>' +
        '<div><small>Phone</small><span id="modal-det-phone" class="ck-mono">--</span></div>' +
        '<div><small>Residence</small><span id="modal-det-residence">--</span></div>' +
        '<div><small>Social media</small><span id="modal-det-social">--</span></div>' +
        '<div class="full"><small>Community</small><span id="modal-det-community">--</span></div>' +
        '<div><small>Screening</small><span id="modal-det-screening">--</span></div>' +
        '<div><small>Forms</small><span id="modal-det-forms">--</span></div>' +
      '</div>' +
      '<div class="ck-lbl">Community voucher / verifier</div>' +
      '<div id="modal-det-vouch-box" class="ck-box">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px">' +
          '<div style="min-width:0"><b id="modal-det-verifiers">--</b><div id="modal-det-verifiers-phone" class="small mut">--</div></div>' +
          '<div id="modal-det-vouch-action" style="flex:none"></div></div>' +
        '<div id="modal-det-vouch-expansion" style="margin-top:10px;padding-top:10px;border-top:1px solid var(--line)" hidden>' +
          '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px"><span class="small mut">Voucher status</span><span id="vouch-exp-status" class="tag">--</span></div>' +
          '<div class="grid2"><div class="fld">Direct call<a id="vouch-exp-call" href="#" style="font-size:14px;font-weight:600">--</a></div><div class="fld">Name<span id="vouch-exp-name" style="font-size:14px;color:var(--txt)">--</span></div></div>' +
        '</div>' +
      '</div>' +
      '<div class="ck-lbl">Group &amp; accompanying</div>' +
      '<div class="ck-box"><div id="modal-det-family"></div><p id="modal-det-accompanying" class="small mut" style="margin:6px 0 0">--</p></div>' +
      '<div class="ck-lbl">Driver\'s licence photos</div>' +
      '<div class="ck-box"><div id="modal-det-licence" class="ck-lic2"></div></div>' +
      '<div class="ck-lbl">Notes</div>' +
      '<div class="ck-box"><div id="modal-det-notes"></div>' +
        '<textarea id="modal-note-input" rows="2" maxlength="1000" placeholder="Add a note about this attendee..." aria-label="New note" style="width:100%;margin-top:8px"></textarea>' +
        '<div style="margin-top:8px;text-align:right"><button type="button" class="b sm p" data-act="add-note">Add note</button></div></div>' +
      '<div class="acts"><button type="button" class="b d l" id="modal-delete-btn" data-act="delete-guest">' + ico('trash') + 'Delete guest</button><button type="button" class="b" data-act="close-modal">Close</button></div>' +
    '</div></div>' +
  '</div>';

  var state, sig, detailId, detailSeq, polling;

  async function api(method, url, body) {
    var r = await fetch(url, { method: method, credentials: 'same-origin', headers: body !== undefined ? { 'content-type': 'application/json' } : undefined, body: body !== undefined ? JSON.stringify(body) : undefined });
    if (r.status === 401) { location.replace('/login?next=' + PAGE); throw new Error('Signed out'); }
    var j = await r.json().catch(function () { return {}; });
    if (!root) throw new Error('Signed out'); // unmounted while the request was in flight
    if (!r.ok) throw new Error(j.error || 'Request failed (' + r.status + ')');
    return j;
  }

  /* ---------- shared helpers ---------- */
  var TAG_OK = 'g', TAG_WARN = 'w', TAG_BAD = 'r';
  var SCREEN_OPTS = [['', 'Not screened'], ['cleared', '✓ Cleared'], ['flagged', '⚑ Flagged']];
  var FIELD_DEFS = [['phone', 'Phone number'], ['licence', "Driver's licence (front + back)"], ['residence', 'Place of residence'], ['social', 'Social media handle'],
    ['community', 'Community membership'], ['voucher', 'Who can vouch for them'], ['notes', 'Anything else they want to tell you'], ['family', 'People coming with them']];
  var FULL = { phone: 'required', licence: 'required', residence: 'required', social: 'optional', community: 'optional', voucher: 'optional', notes: 'optional', family: 'optional' };
  var BASIC = { phone: 'required', licence: 'off', residence: 'off', social: 'off', community: 'off', voucher: 'off', notes: 'off', family: 'off' };
  var STATUS_OPTS = [['approved', '✓ Safe / Approved'], ['conditional', '? Conditional'], ['rejected', '✕ Flagged / Denied'], ['pending_review', '⏱ Pending review']];
  function actionTag(a) { return a === 'CHECK IN' ? TAG_OK : a === 'CHECK OUT' ? TAG_WARN : a === 'DENIED' ? TAG_BAD : ''; }
  function setHidden(el, h) { if (el) el.hidden = !!h; }
  function utc(ts) { var d = new Date(String(ts || '').replace(' ', 'T') + 'Z'); return isNaN(d) ? null : d; }
  function localDT(ts) { var d = utc(ts); return d ? d.toLocaleString() : String(ts || ''); }
  function isModalOpen() { return !$('modal-guest-details').hidden; }
  function editing() {
    var a = document.activeElement;
    if (!a || !a.matches || !a.matches('select, input, textarea')) return false;
    return !!(a.closest('#admin-table-body') || a.closest('#admin-panel-links') || a.closest('#admin-movements-table-body'));
  }
  function keepScroll(fn) {
    var y = window.scrollY, box = $('admin-movements-scroll'), t = box ? box.scrollTop : 0, xs = $('admin-panel-attendees'), l = xs ? xs.scrollLeft : 0;
    fn();
    if (box) box.scrollTop = t;
    if (xs) xs.scrollLeft = l;
    window.scrollTo(window.scrollX, y);
  }

  /* ---------- attendees ---------- */
  function filteredRows() {
    var f = $('admin-filter-status').value, sc = $('admin-filter-screen').value, fm = $('admin-filter-form').value, q = $('admin-search-input').value.toLowerCase().trim().replace(/^#/, '');
    return state.rows.filter(function (r) {
      if (f !== 'all' && r.status !== f) return false;
      if (sc !== 'all' && (r.screening || '') !== sc) return false;
      if (fm !== 'all' && String(r.forms || '').split(',').indexOf(fm) < 0) return false;
      return (r.first_name + ' ' + r.last_name + ' ' + (r.email || '') + ' ' + (r.phone || '') + ' ' + (r.token || '')).toLowerCase().indexOf(q) >= 0;
    });
  }
  function renderAttendees() {
    var rows = filteredRows();
    keepScroll(function () {
      $('admin-count').textContent = rows.length === state.rows.length ? state.rows.length + ' guest' + (state.rows.length === 1 ? '' : 's') : rows.length + ' of ' + state.rows.length + ' guests';
      $('admin-table-body').innerHTML = rows.map(function (r) {
        var conn = (!r.is_primary && r.parent_id && r.parent_first != null)
          ? '<div class="small mut">Group with ' + esc(r.parent_first) + ' ' + esc(r.parent_last) + ' <span class="ck-tok">#' + esc(r.parent_token) + '</span></div>' : '';
        var id = r.has_licence ? '<span class="tag g">' + ico('ok') + ' Front + back</span>'
          : r.has_front ? '<span class="tag w">' + ico('alert') + ' Front only</span>'
          : r.has_back ? '<span class="tag w">' + ico('alert') + ' Back only</span>'
          : '<span class="tag r">' + ico('alert') + ' Missing</span>';
        return '<tr>' +
          '<td><span class="ck-tok">#' + esc(r.token || 'N/A') + '</span></td>' +
          '<td><b>' + esc(r.first_name) + ' ' + esc(r.last_name) + '</b>' + (!r.is_primary ? ' <span class="tag">Family</span>' : '') + (r.notes_count ? ' <span class="tag" title="Notes">' + esc(r.notes_count) + ' note' + (+r.notes_count === 1 ? '' : 's') + '</span>' : '') + conn + '</td>' +
          '<td class="small mut">' + esc(r.family_rel || (r.is_primary ? 'Primary contact' : 'Relative')) + '</td>' +
          '<td class="small">' + esc(r.phone || r.email || '--') + '</td>' +
          '<td>' + id + '</td>' +
          '<td><select class="ck-sc" data-chg="screen" data-sc="' + esc(r.screening || '') + '" data-id="' + esc(r.id) + '" aria-label="Screening"' + (r.screening_by ? ' title="' + esc('By ' + r.screening_by + (r.screening_at ? ', ' + new Date(r.screening_at).toLocaleString() : '')) + '"' : '') + '>' +
          SCREEN_OPTS.map(function (o) { return '<option value="' + o[0] + '"' + ((r.screening || '') === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select></td>' +
          '<td><select class="ck-st" data-chg="status" data-st="' + esc(r.status) + '" data-id="' + esc(r.id) + '" aria-label="Status">' +
          STATUS_OPTS.map(function (o) { return '<option value="' + o[0] + '"' + (r.status === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select></td>' +
          '<td style="text-align:right"><button type="button" class="b sm" data-act="inspect" data-id="' + esc(r.id) + '">Inspect</button></td></tr>';
      }).join('') || '<tr><td colspan="8" class="ck-empty">No guests match.</td></tr>';
    });
  }

  async function changeStatus(sel) {
    var id = sel.getAttribute('data-id'), status = sel.value;
    sel.setAttribute('data-st', status);
    var linked = state.rows.filter(function (r) { return r.parent_id === id; }).length;
    var fam = false;
    if (linked > 0 && status !== 'approved') fam = confirm('Also apply to ' + linked + ' linked family member' + (linked === 1 ? '' : 's') + '?');
    sel.blur();
    try { await api('PATCH', '/api/checkin/guests/' + encodeURIComponent(id), { status: status, family: fam }); }
    catch (e) { if (e.message !== 'Signed out') alert('Could not update status: ' + e.message); }
    await loadAll(true);
  }

  async function changeScreening(sel) {
    var id = sel.getAttribute('data-id'), v = sel.value;
    sel.setAttribute('data-sc', v);
    sel.blur();
    try { await api('PATCH', '/api/checkin/guests/' + encodeURIComponent(id), { screening: v }); }
    catch (e) { if (e.message !== 'Signed out') alert('Could not update screening: ' + e.message); }
    await loadAll(true);
  }
  function fillFormFilter() {
    var sel = $('admin-filter-form'), key = state.links.map(function (l) { return l.slug + ':' + l.label; }).join('|');
    if (sel.getAttribute('data-k') === key) return;
    var cur = sel.value;
    sel.innerHTML = '<option value="all">All forms</option>' + state.links.map(function (l) {
      return '<option value="' + esc(l.slug) + '">' + esc((l.kind === 'precheck' ? 'Pre-check: ' : 'On the day: ') + (l.label || 'Form') + (l.event_name ? ' (' + l.event_name + ')' : '')) + '</option>';
    }).join('');
    sel.value = state.links.some(function (l) { return l.slug === cur; }) ? cur : 'all';
    sel.setAttribute('data-k', key);
  }

  /* ---------- movements ---------- */
  function renderMovements() {
    keepScroll(function () {
      $('admin-movements-table-body').innerHTML = state.movements.map(function (m) {
        return '<tr><td class="small mut">' + esc(localDT(m.timestamp)) + '</td>' +
          '<td>' + (m.token ? '<span class="ck-tok">#' + esc(m.token) + '</span>' : '<span class="mut">\u2014</span>') + '</td>' +
          '<td><b>' + esc(m.guest_name) + '</b></td>' +
          '<td><span class="tag ' + actionTag(m.action) + '"' + (actionTag(m.action) ? '' : ' style="background:rgba(59,130,246,.15);color:#2563eb"') + '>' + esc(m.action) + '</span></td>' +
          '<td class="small">' + esc(m.detail || '') + '</td>' +
          '<td class="small">' + esc(m.status_at_time) + '</td>' +
          '<td class="small">' + esc(m.operator_name || '--') + '</td></tr>';
      }).join('') || '<tr><td colspan="7" class="ck-empty">No movements match.</td></tr>';
    });
    $('mv-count').textContent = state.movements.length + ' result' + (state.movements.length === 1 ? '' : 's');
  }

  /* ---------- links ---------- */
  function linkState(l) { return !l.active ? 'disabled' : l.live ? 'live' : l.soon ? 'opens later' : 'expired'; }
  function fieldsSummary(f) {
    var on = FIELD_DEFS.filter(function (d) { return f && f[d[0]] && f[d[0]] !== 'off'; });
    if (!on.length) return 'Name and email only';
    return 'Name, email, ' + on.map(function (d) { return d[1].replace(/ \(.*\)$/, '').toLowerCase() + (f[d[0]] === 'optional' ? ' (optional)' : ''); }).join(', ');
  }
  function renderLinks() {
    keepScroll(function () {
      $('admin-links-list').innerHTML = state.links.map(function (l) {
        var st = linkState(l), url = location.origin + '/f/' + l.slug, qr = '/api/checkin/links/' + encodeURIComponent(l.slug) + '/qr.svg';
        var tag = st === 'live' ? TAG_OK : st === 'disabled' || st === 'opens later' ? TAG_WARN : TAG_BAD;
        return '<div class="card pad ck-link"><div class="ck-linkrow"><div class="ck-linkmain"><div class="top">' +
          '<div><b>' + esc(l.label || 'Guest form') + '</b> <span class="tag ' + tag + '">' + esc(st) + '</span><span class="tag">' + (l.kind === 'precheck' ? 'Pre-check' : 'On the day') + '</span>' + (l.event_name ? '<span class="tag">' + esc(l.event_name) + '</span>' : '') + '</div></div>' +
          '<div class="small mut" style="margin-top:4px">' + (l.opens_at ? 'Opens ' + esc(localDT(l.opens_at)) + ' &middot; ' : '') + 'Closes ' + esc(localDT(l.expires_at)) + '</div>' +
          '<div class="small" style="margin-top:4px">Asks for: ' + esc(fieldsSummary(l.fields)) + '</div>' +
          '<div class="small" style="margin-top:4px">' + esc(l.people || 0) + ' ' + (+l.people === 1 ? 'person' : 'people') + ' &middot; ' +
            '<span class="' + (+l.unscreened ? 'warn-t' : '') + '">' + esc(l.unscreened || 0) + ' not screened</span> &middot; ' +
            '<span class="' + (+l.flagged ? 'bad-t' : '') + '">' + esc(l.flagged || 0) + ' flagged</span>' +
            (+l.people ? ' &middot; <button type="button" class="ck-linkbtn" data-act="link-people" data-slug="' + esc(l.slug) + '">See people</button>' : '') + '</div>' +
          '<div class="ck-copyrow"><input type="text" readonly value="' + esc(url) + '" aria-label="Form link"><button type="button" class="b" data-act="copy" data-url="' + esc(url) + '">Copy</button></div>' +
          '<div class="acts2"><button type="button" class="b sm" data-act="link-edit" data-slug="' + esc(l.slug) + '">' + ico('edit') + 'Edit</button>' +
          '<a class="b sm" href="' + esc(qr) + '?download=1" download>' + ico('download') + 'QR (SVG)</a>' +
          '<button type="button" class="b sm" data-act="qr-png" data-slug="' + esc(l.slug) + '" data-label="' + esc(l.label) + '">' + ico('download') + 'QR (PNG)</button>' +
          '<button type="button" class="b sm" data-act="link-toggle" data-slug="' + esc(l.slug) + '" data-active="' + (l.active ? '1' : '0') + '">' + (l.active ? 'Disable' : 'Enable') + '</button>' +
          '<button type="button" class="b sm d" data-act="link-delete" data-slug="' + esc(l.slug) + '">Delete</button></div></div>' +
          '<img class="ck-qr" src="' + esc(qr) + '" alt="QR code for ' + esc(l.label || 'form') + '" loading="lazy"></div></div>';
      }).join('') || '<div class="card pad ck-empty" style="padding:26px 12px!important">No form links yet. Create one above to start collecting guests.</div>';
    });
  }
  async function qrPng(slug, label) {
    try {
      var j = await api('GET', '/api/checkin/links/' + encodeURIComponent(slug) + '/qr.json');
      var cell = Math.max(4, Math.floor(1200 / (j.size + 8))), quiet = cell * 4, px = j.size * cell + quiet * 2;
      var cv = document.createElement('canvas'); cv.width = px; cv.height = px;
      var ctx = cv.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, px, px); ctx.fillStyle = '#000';
      j.rows.forEach(function (row, r) { for (var k = 0; k < row.length; k++) if (row.charAt(k) === '1') ctx.fillRect(quiet + k * cell, quiet + r * cell, cell, cell); });
      cv.toBlob(function (blob) {
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'qr-' + (String(label || 'form').replace(/[^A-Za-z0-9-]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'form') + '.png';
        document.body.appendChild(a); a.click(); document.body.removeChild(a);
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
      }, 'image/png');
    } catch (e) { if (e.message !== 'Signed out') alert('Could not make the QR code: ' + e.message); }
  }

  /* ---------- link builder ---------- */
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function toLocalInput(d) { return d && !isNaN(d) ? d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + 'T' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) : ''; }
  function fromLocalInput(v) { if (!v) return ''; var d = new Date(v); return isNaN(d) ? 'bad' : d.toISOString(); }
  function curFields() {
    var p = $('link-preset').value;
    if (p === 'basic') return Object.assign({}, BASIC);
    if (p === 'full') return Object.assign({}, FULL);
    var f = {};
    FIELD_DEFS.forEach(function (d) { var el = $('lf-' + d[0]); f[d[0]] = el ? el.value : FULL[d[0]]; });
    return f;
  }
  function renderFieldPicker(f) {
    $('link-fields').innerHTML = '<div class="small mut" style="margin-bottom:6px">First name, last name and email are always asked.</div>' + FIELD_DEFS.map(function (d) {
      var opts = d[0] === 'family' ? [['optional', 'Ask'], ['off', 'Do not ask']] : [['required', 'Required'], ['optional', 'Optional'], ['off', 'Do not ask']];
      return '<label class="ck-field"><span>' + esc(d[1]) + '</span><select id="lf-' + d[0] + '">' + opts.map(function (o) { return '<option value="' + o[0] + '"' + (f[d[0]] === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select></label>';
    }).join('');
  }
  function presetOf(f) {
    var same = function (a) { return FIELD_DEFS.every(function (d) { return f[d[0]] === a[d[0]]; }); };
    return same(BASIC) ? 'basic' : same(FULL) ? 'full' : 'custom';
  }
  function onPreset() {
    var p = $('link-preset').value;
    renderFieldPicker(p === 'basic' ? BASIC : p === 'full' ? FULL : curFieldsFromPicker());
    setHidden($('link-fields'), p !== 'custom');
  }
  function curFieldsFromPicker() {
    var f = {}, any = false;
    FIELD_DEFS.forEach(function (d) { var el = $('lf-' + d[0]); if (el) any = true; f[d[0]] = el ? el.value : FULL[d[0]]; });
    return any ? f : Object.assign({}, FULL);
  }
  function fillEvents() {
    var sel = $('link-event'), cur = sel.value;
    sel.innerHTML = '<option value="">No event (standard Conditions of Entry)</option>' + state.events.map(function (e) {
      return '<option value="' + esc(e.id) + '">' + esc(e.name + ' - ' + new Date(e.starts_at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })) + '</option>';
    }).join('');
    sel.value = cur;
  }
  function resetBuilder() {
    state.editSlug = null;
    $('link-builder-title').textContent = 'Create a form link';
    $('link-save').innerHTML = ico('plus') + 'Create link';
    $('link-save').setAttribute('data-act', 'link-create');
    setHidden($('link-cancel'), true);
    $('link-label').value = ''; $('link-kind').value = 'precheck'; $('link-event').value = '';
    $('link-opens').value = ''; $('link-closes').value = '';
    $('link-preset').value = 'basic'; onPreset();
    $('link-err').textContent = '';
  }
  function editLink(slug) {
    var l = state.links.filter(function (x) { return x.slug === slug; })[0];
    if (!l) return;
    state.editSlug = slug;
    $('link-builder-title').textContent = 'Edit form link: ' + (l.label || 'Form');
    $('link-save').innerHTML = 'Save changes';
    $('link-save').setAttribute('data-act', 'link-update');
    setHidden($('link-cancel'), false);
    $('link-label').value = l.label || '';
    $('link-kind').value = l.kind === 'precheck' ? 'precheck' : 'gate';
    $('link-event').value = l.event_id || '';
    $('link-opens').value = toLocalInput(utc(l.opens_at));
    $('link-closes').value = toLocalInput(utc(l.expires_at));
    var p = presetOf(l.fields || FULL);
    $('link-preset').value = p;
    renderFieldPicker(l.fields || FULL);
    setHidden($('link-fields'), p !== 'custom');
    $('link-err').textContent = '';
    setHidden($('link-created'), true);
    $('link-builder').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  /** Closing time: what was entered, else the event start (pre-check) / end (on the day), else 3 days. */
  function linkBody() {
    var opens = fromLocalInput($('link-opens').value), closes = fromLocalInput($('link-closes').value);
    if (opens === 'bad' || closes === 'bad') return 'Check the opening and closing times.';
    var evId = $('link-event').value, kind = $('link-kind').value; // no closing time: the server uses the event start / gate close
    if (closes && Date.parse(closes) <= Date.now()) return 'The closing time has already passed.';
    return { label: $('link-label').value.trim(), kind: kind, event_id: evId, fields: curFields(), opens_at: opens || '', expires_at: closes || '', hours: 72 };
  }
  function copyText(text, btn) {
    var done = function () { if (!btn) return; var old = btn.textContent; btn.textContent = 'Copied'; setTimeout(function () { btn.textContent = old; }, 1500); };
    if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text); done(); }); return; }
    fallbackCopy(text); done();
  }
  function fallbackCopy(text) {
    var t = document.createElement('textarea');
    t.value = text; t.style.position = 'fixed'; t.style.opacity = '0';
    document.body.appendChild(t); t.select();
    try { document.execCommand('copy'); } catch (e) { /* ignore */ }
    document.body.removeChild(t);
  }
  async function createLink() {
    var body = linkBody();
    if (typeof body === 'string') { $('link-err').textContent = body; return; }
    $('link-err').textContent = '';
    try {
      var j = await api('POST', '/api/checkin/links', body);
      var url = j.url || (location.origin + '/f/' + j.slug);
      $('link-created-url').value = url;
      $('link-created-copy').setAttribute('data-url', url);
      setHidden($('link-created'), false);
      resetBuilder();
      await loadLinks(true);
    } catch (e) { if (e.message !== 'Signed out') $('link-err').textContent = 'Could not create link: ' + e.message; }
  }
  async function updateLink() {
    if (!state.editSlug) return;
    var body = linkBody();
    if (typeof body === 'string') { $('link-err').textContent = body; return; }
    try {
      await api('PATCH', '/api/checkin/links/' + encodeURIComponent(state.editSlug), { settings: body });
      resetBuilder();
      await loadLinks(true);
    } catch (e) { if (e.message !== 'Signed out') $('link-err').textContent = 'Could not save: ' + e.message; }
  }

  /* ---------- data loading + polling ---------- */
  async function loadRows(force) {
    var j = await api('GET', '/api/checkin/guests');
    var s = JSON.stringify(j.rows);
    state.rows = j.rows || [];
    if (force || s !== sig.rows) {
      if (force || (!editing() && !isModalOpen())) { sig.rows = s; renderAttendees(); }
    }
  }
  function fillActions(list) {
    var sel = $('mv-action'), key = list.join('|');
    if (sel.getAttribute('data-k') === key) return;
    var cur = sel.value;
    sel.innerHTML = '<option value="">All actions</option>' + list.map(function (a) { return '<option value="' + esc(a) + '">' + esc(a) + '</option>'; }).join('');
    sel.value = cur; sel.setAttribute('data-k', key);
  }
  var mvTimer = null;
  function mvChanged(now) { clearTimeout(mvTimer); mvTimer = setTimeout(function () { loadMovements(true).catch(function () {}); }, now ? 0 : 300); }
  async function loadMovements(force) {
    var qs = new URLSearchParams({ q: $('mv-search').value.trim(), action: $('mv-action').value, from: $('mv-from').value, to: $('mv-to').value });
    var j = await api('GET', '/api/checkin/movements?' + qs.toString());
    fillActions(j.actions || []);
    var s = JSON.stringify(j.rows);
    state.movements = j.rows || [];
    if (force || s !== sig.movements) {
      if (force || (!editing() && !isModalOpen())) { sig.movements = s; renderMovements(); }
    }
  }
  async function loadLinks(force) {
    var j = await api('GET', '/api/checkin/links');
    var s = JSON.stringify(j.rows);
    state.links = j.rows || [];
    fillFormFilter();
    if (state.tab !== 'links') return;
    if (force || s !== sig.links) {
      if (force || (!editing() && !isModalOpen())) { sig.links = s; renderLinks(); }
    }
  }
  async function loadEvents() {
    try { var j = await api('GET', '/api/checkin/events'); state.events = j.rows || []; fillEvents(); } catch (e) { /* events are optional */ }
  }
  async function loadAll(force) {
    var jobs = [loadRows(force)];
    if (state.tab === 'movements') jobs.push(loadMovements(force));
    // Links feed the form filter on the attendees tab too; refresh them every poll on the links tab, otherwise every ~30s.
    if (state.tab === 'links' || force || ++state.linkTick % 10 === 0) jobs.push(loadLinks(force));
    await Promise.all(jobs);
  }
  async function poll() {
    if (!root || polling || document.hidden) return;
    polling = true;
    try { await loadAll(false); } catch (e) { /* transient: keep what we have */ }
    polling = false;
  }

  function switchTab(tab) {
    state.tab = tab;
    ['attendees', 'movements', 'links'].forEach(function (t) {
      var b = $('admin-subtab-' + t);
      b.classList.toggle('on', t === tab);
      b.setAttribute('aria-pressed', t === tab ? 'true' : 'false');
      setHidden($('admin-panel-' + t), t !== tab);
    });
    setHidden($('admin-filters'), tab !== 'attendees');
    loadAll(true).catch(function () {});
  }

  /* ---------- guest details modal ---------- */
  function statusTagClass(st) { return st === 'approved' ? TAG_OK : st === 'rejected' ? TAG_BAD : st === 'conditional' ? TAG_WARN : ''; }
  function telHref(p) { return 'tel:' + String(p || '').replace(/[^0-9+]/g, ''); }

  async function openDetails(id) {
    var seq = ++detailSeq;
    detailId = id;
    var j;
    try { j = await api('GET', '/api/checkin/guests/' + encodeURIComponent(id)); }
    catch (e) { if (e.message !== 'Signed out') alert('Could not load guest: ' + e.message); return; }
    if (seq !== detailSeq) return;
    var g = j.guest || {};
    $('modal-det-name').textContent = (g.first_name || '') + ' ' + (g.last_name || '');
    $('modal-det-token').textContent = '#' + (g.token || 'N/A');
    $('modal-det-email').textContent = g.email || '--';
    $('modal-det-phone').textContent = g.phone || '--';
    $('modal-det-residence').textContent = g.residence || 'Not specified';
    $('modal-det-social').textContent = g.social_handle || 'Not specified';
    $('modal-det-community').textContent = g.community || 'Not specified';
    $('modal-det-accompanying').textContent = g.accompanying ? 'Accompanying: ' + g.accompanying : 'No accompanying checks';
    $('modal-det-screening').textContent = g.screening === 'flagged' ? 'Flagged' : g.screening === 'cleared' ? 'Cleared' : 'Not screened yet';
    if (g.screening && g.screening_by) $('modal-det-screening').textContent += ' by ' + g.screening_by + (g.screening_at ? ', ' + new Date(g.screening_at).toLocaleString() : '');
    $('modal-det-screening').className = g.screening === 'flagged' ? 'bad-t' : g.screening === 'cleared' ? 'ok-t' : 'warn-t';
    $('modal-det-forms').textContent = (j.forms && j.forms.length) ? j.forms.map(function (f) { return (f.kind === 'precheck' ? 'Pre-check: ' : 'On the day: ') + f.label + (f.event_name ? ' (' + f.event_name + ')' : '') + ', ' + localDT(f.last_at); }).join('; ') : 'None (imported or added by staff)';

    var vname = j.voucher_name || '', v = j.voucher, action = $('modal-det-vouch-action');
    $('modal-det-verifiers').textContent = vname || 'None specified';
    setHidden($('modal-det-vouch-expansion'), true);
    if (v) {
      $('modal-det-verifiers-phone').textContent = 'Phone: ' + (v.phone || 'N/A');
      action.innerHTML = '<button type="button" class="b sm" data-act="toggle-voucher">' + ico('down') + 'Voucher details</button>';
      var vs = $('vouch-exp-status');
      vs.textContent = String(v.status || '').toUpperCase().replace('_', ' ');
      vs.className = 'tag ' + statusTagClass(v.status);
      var call = $('vouch-exp-call');
      call.textContent = v.phone || 'N/A';
      call.setAttribute('href', telHref(v.phone));
      $('vouch-exp-name').textContent = (v.first_name || '') + ' ' + (v.last_name || '');
    } else {
      $('modal-det-verifiers-phone').textContent = vname ? 'Manual entry (No database profile match)' : 'No voucher listed';
      action.innerHTML = '';
    }

    var fc = $('modal-det-family');
    fc.innerHTML = (j.family && j.family.length) ? j.family.map(function (f) {
      return '<div class="ck-fam"><span>' + esc(f.first_name) + ' ' + esc(f.last_name) + ' <span class="mut">(' + esc(f.family_rel || 'Relative') + (f.age != null && f.age !== '' ? ', age ' + esc(f.age) : '') + ')</span></span><span class="ck-tok">#' + esc(f.token) + '</span></div>';
    }).join('') : '<span class="small mut">No family members attached</span>';

    var gid = g.id || id;
    $('modal-det-licence').innerHTML = ['front', 'back'].map(function (side) {
      var has = side === 'front' ? g.has_front : g.has_back, label = side === 'front' ? 'Front' : 'Back';
      var src = '/api/checkin/guests/' + encodeURIComponent(gid) + '/licence?side=' + side;
      return '<figure class="ck-ph"><figcaption>' + label + '</figcaption>' + (has
        ? '<img src="' + esc(src) + '" alt="Driver\'s licence ' + label.toLowerCase() + '" data-act="zoom" data-src="' + esc(src) + '" tabindex="0">'
        : '<div class="ck-miss small">' + ico('image') + '<div>' + label + ' missing</div></div>') + '</figure>';
    }).join('');
    renderNotes(j.notes);

    setHidden($('modal-guest-details'), false);
    document.body.style.overflow = 'hidden';
    var cb = $('modal-guest-details').querySelector('.ck-x'); if (cb) cb.focus();
  }
  function renderNotes(notes) {
    var el = $('modal-det-notes');
    if (!el) return;
    el.innerHTML = (notes && notes.length) ? notes.map(function (n) {
      return '<div class="ck-note"><div class="hd"><b>' + esc(n.author_name || 'Staff') + '</b><span class="mut small">' + esc(localDT(n.created_at)) + '</span>' +
        '<button type="button" class="b sm d" data-act="del-note" data-note="' + esc(n.id) + '" aria-label="Delete note">Delete</button></div>' +
        '<div class="bd">' + esc(n.body) + '</div></div>';
    }).join('') : '<span class="small mut">No notes yet.</span>';
  }
  async function addNote() {
    var ta = $('modal-note-input'), body = ta.value.trim();
    if (!detailId || !body) return;
    try { var j = await api('POST', '/api/checkin/guests/' + encodeURIComponent(detailId) + '/notes', { body: body }); ta.value = ''; renderNotes(j.notes); loadAll(true).catch(function () {}); }
    catch (e) { if (e.message !== 'Signed out') alert('Could not add note: ' + e.message); }
  }
  async function delNote(noteId) {
    if (!detailId || !confirm('Delete this note?')) return;
    try { await api('DELETE', '/api/checkin/guests/' + encodeURIComponent(detailId) + '/notes/' + encodeURIComponent(noteId)); }
    catch (e) { if (e.message !== 'Signed out') alert('Could not delete note: ' + e.message); return; }
    var id = detailId, j = await api('GET', '/api/checkin/guests/' + encodeURIComponent(id)).catch(function () { return null; });
    if (j && detailId === id) renderNotes(j.notes);
    loadAll(true).catch(function () {});
  }
  function zoom(src) { $('photo-zoom-img').setAttribute('src', src); setHidden($('photo-zoom'), false); }

  function closeDetails() {
    detailSeq++;
    detailId = null;
    setHidden($('modal-guest-details'), true);
    $('modal-det-licence').innerHTML = '';
    setHidden($('photo-zoom'), true);
    document.body.style.overflow = '';
  }
  async function deleteGuest() {
    if (!detailId) return;
    var id = detailId, name = $('modal-det-name').textContent.trim();
    if (!confirm('Delete ' + name + ' permanently? Their ID photo is removed too. This cannot be undone.')) return;
    try { await api('DELETE', '/api/checkin/guests/' + encodeURIComponent(id)); }
    catch (e) { if (e.message !== 'Signed out') alert('Could not delete: ' + e.message); return; }
    closeDetails();
    await loadAll(true);
  }

  /* ---------- import / export ---------- */
  function handleImport(input) {
    var file = input.files && input.files[0];
    if (!file) return;
    var reader = new FileReader();
    reader.onerror = function () { input.value = ''; alert('Could not read that file.'); };
    reader.onload = async function (e) {
      try {
        if (!window.XLSX) throw new Error('Spreadsheet reader not loaded.');
        var wb = XLSX.read(new Uint8Array(e.target.result), { type: 'array' });
        var sheet = wb.Sheets[wb.SheetNames[0]];
        var json = XLSX.utils.sheet_to_json(sheet);
        var rows = json.map(function (r) {
          return {
            fname: String(r.FirstName || r['First Name'] || ''),
            lname: String(r.LastName || r['Last Name'] || ''),
            email: String(r.Email == null ? '' : r.Email),
            phone: String(r.Phone == null ? '' : r.Phone),
            status: String(r.Status || 'approved')
          };
        });
        if (!rows.length) { alert('No rows found in that file.'); return; }
        var res = await api('POST', '/api/checkin/import', { rows: rows });
        var msg = 'Import finished: ' + res.created + ' added, ' + (res.skipped || []).length + ' skipped.';
        if ((res.skipped || []).length) {
          msg += '\n\n' + res.skipped.slice(0, 15).map(function (s) { return 'Row ' + s.row + ': ' + s.reason; }).join('\n');
          if (res.skipped.length > 15) msg += '\n...and ' + (res.skipped.length - 15) + ' more.';
        }
        alert(msg);
        await loadAll(true);
      } catch (err) { if (err.message !== 'Signed out') alert('Import failed: ' + err.message); }
      finally { input.value = ''; }
    };
    reader.readAsArrayBuffer(file);
  }

  function csvCell(v) {
    var s = String(v == null ? '' : v);
    if (/^[=+\-@\t\r]/.test(s) && !/^\+?\d[\d\s()-]{5,}$/.test(s)) s = "'" + s; // neutralise spreadsheet formulas, keep plain phone numbers
    return '"' + s.replace(/"/g, '""') + '"';
  }
  function exportCsv() {
    var linkName = {}; state.links.forEach(function (l) { linkName[l.slug] = l.label || 'Form'; });
    var head = ['Token', 'First', 'Last', 'Email', 'Phone', 'Status', 'Screening', 'Forms', 'Primary/Family', 'Relationship', 'Group with', 'Checked in', 'ID photos', 'Source', 'Created'];
    var lines = [head].concat(state.rows.map(function (r) {
      return [r.token, r.first_name, r.last_name, r.email, r.phone, r.status, r.screening || 'not screened',
        String(r.forms || '').split(',').filter(Boolean).map(function (s) { return linkName[s] || 'Deleted link'; }).join('; '), r.is_primary ? 'Primary' : 'Family', r.family_rel || '',
        r.parent_id && r.parent_first != null ? r.parent_first + ' ' + r.parent_last + ' (#' + r.parent_token + ')' : '',
        r.checked_in ? 'Yes' : 'No', r.has_licence ? 'Front + back' : r.has_front ? 'Front only' : r.has_back ? 'Back only' : 'No', r.source || '', r.created_at || ''];
    })).map(function (row) { return row.map(csvCell).join(','); });
    var blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'attendees-' + new Date().toISOString().slice(0, 10) + '.csv';
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  }

  /* ---------- events ---------- */
  async function onClick(e) {
    var b = e.target.closest('[data-act]');
    if (!b) return;
    var d = b.dataset;
    switch (d.act) {
      case 'import': $('admin-file-input').click(); break;
      case 'export': exportCsv(); break;
      case 'refresh': loadAll(true).catch(function () {}); break;
      case 'subtab': switchTab(d.tab); break;
      case 'inspect': openDetails(d.id); break;
      case 'close-modal': closeDetails(); break;
      case 'toggle-voucher': setHidden($('modal-det-vouch-expansion'), !$('modal-det-vouch-expansion').hidden); break;
      case 'delete-guest': deleteGuest(); break;
      case 'add-note': addNote(); break;
      case 'del-note': delNote(d.note); break;
      case 'zoom': zoom(d.src); break;
      case 'copy': copyText(d.url, b); break;
      case 'link-create': createLink(); break;
      case 'link-update': updateLink(); break;
      case 'link-cancel': resetBuilder(); break;
      case 'link-edit': editLink(d.slug); break;
      case 'qr-png': qrPng(d.slug, d.label); break;
      case 'link-people':
        $('admin-filter-form').value = d.slug; $('admin-filter-screen').value = 'all'; $('admin-filter-status').value = 'all';
        switchTab('attendees');
        break;
      case 'link-toggle':
        try { await api('PATCH', '/api/checkin/links/' + encodeURIComponent(d.slug), { active: d.active !== '1' }); await loadLinks(true); }
        catch (err) { if (err.message !== 'Signed out') alert(err.message); }
        break;
      case 'link-delete':
        if (!confirm('Delete this link? Anyone holding it will no longer be able to use it.')) break;
        try { await api('DELETE', '/api/checkin/links/' + encodeURIComponent(d.slug)); await loadLinks(true); }
        catch (err) { if (err.message !== 'Signed out') alert(err.message); }
        break;
    }
  }
  function onChange(e) {
    var t = e.target;
    if (t.getAttribute && t.getAttribute('data-chg') === 'status') changeStatus(t);
    else if (t.getAttribute && t.getAttribute('data-chg') === 'screen') changeScreening(t);
    else if (t.id === 'admin-filter-status' || t.id === 'admin-filter-screen' || t.id === 'admin-filter-form') renderAttendees();
    else if (t.id === 'link-preset') onPreset();
    else if (t.id === 'admin-file-input') handleImport(t);
  }
  function onKey(e) {
    if (!root) return;
    if (e.key === 'Escape' && !$('photo-zoom').hidden) { setHidden($('photo-zoom'), true); return; }
    if (e.key === 'Escape' && isModalOpen()) closeDetails();
    if (e.key === 'Enter' && e.target && e.target.getAttribute && e.target.getAttribute('data-act') === 'zoom') zoom(e.target.getAttribute('data-src'));
  }
  function onBackdrop(e) { if (e.target === e.currentTarget) closeDetails(); }
  function listen(target, type, fn) { target.addEventListener(type, fn); bound.push([target, type, fn]); }

  function mount(el) {
    if (root) unmount();
    root = el;
    state = { rows: [], movements: [], links: [], events: [], tab: 'attendees', editSlug: null, linkTick: 0 };
    sig = { rows: '', movements: '', links: '' };
    detailId = null; detailSeq = 0; polling = false;
    root.innerHTML = TEMPLATE;
    listen(root, 'click', onClick);
    listen(root, 'change', onChange);
    listen($('admin-search-input'), 'input', renderAttendees);
    listen($('mv-search'), 'input', function () { mvChanged(false); });
    ['mv-action', 'mv-from', 'mv-to'].forEach(function (id) { listen($(id), 'change', function () { mvChanged(true); }); });
    listen($('mv-clear'), 'click', function () { $('mv-search').value = ''; $('mv-action').value = ''; $('mv-from').value = ''; $('mv-to').value = ''; mvChanged(true); });
    listen($('modal-guest-details'), 'click', onBackdrop);
    listen($('photo-zoom'), 'click', function () { setHidden($('photo-zoom'), true); });
    listen(document, 'keydown', onKey);
    timer = setInterval(poll, 3000);
    resetBuilder();
    loadEvents();
    loadAll(true).catch(function (e) {
      if (e.message !== 'Signed out' && $('admin-table-body')) $('admin-table-body').innerHTML = '<tr><td colspan="8" class="ck-empty bad-t">' + esc(e.message) + '</td></tr>';
    });
  }
  function unmount() {
    clearInterval(timer); timer = null; clearTimeout(mvTimer);
    bound.forEach(function (x) { x[0].removeEventListener(x[1], x[2]); });
    bound = [];
    document.body.style.overflow = '';
    if (root) root.innerHTML = '';
    root = null;
  }
  window.CSGCheckinAdmin = { mount: mount, unmount: unmount };
})();
