(function () {
  'use strict';
  var root = null, bound = [], list = null, detail = null, curId = null, users = undefined, editRoles = false, seq = 0;
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var ROLES = [
    ['duty_officer', 'Duty Officer', 'Covers all events at all sites.'],
    ['shift_supervisor', 'Shift Supervisor', 'Head of this event / location.'],
    ['soc_head', 'SOC head', 'Security Operations Command - runs the cameras.'],
    ['ra_head', 'R&A head', 'Review & Assessment - reviewing people.'],
    ['team', 'Team members', 'Everyone else working this event.']
  ];
  var ROLE_NAME = {}; ROLES.forEach(function (r) { ROLE_NAME[r[0]] = r[1]; });
  /** Gate window per event: minutes before start / after end (defaults: 6 hours before, closes at the end). */
  function openMin(e) { return e && e.gate_open_before_min != null ? +e.gate_open_before_min : 360; }
  function closeMin(e) { return e && e.gate_close_after_min != null ? +e.gate_close_after_min : 0; }
  function span(min) {
    if (min >= 1440 && min % 1440 === 0) return (min / 1440) + (min === 1440 ? ' day' : ' days');
    if (min >= 60 && min % 60 === 0) return (min / 60) + 'h';
    if (min > 60) return Math.floor(min / 60) + 'h ' + (min % 60) + 'm';
    return min + ' min';
  }

  function ensureCss() {
    if (document.querySelector('link[data-csg-events]')) return;
    var l = document.createElement('link'); l.rel = 'stylesheet'; l.href = '/vendor/csg-events.css'; l.setAttribute('data-csg-events', '1');
    document.head.appendChild(l);
  }
  async function api(method, url, body) {
    var r = await fetch(url, { method: method, credentials: 'same-origin', headers: body !== undefined ? { 'content-type': 'application/json' } : undefined, body: body !== undefined ? JSON.stringify(body) : undefined });
    if (r.status === 401) { location.replace('/login?next=/events'); throw new Error('Signed out'); }
    var j = await r.json().catch(function () { return {}; });
    if (!root) throw new Error('Signed out');
    return { ok: r.ok, status: r.status, data: j };
  }
  function toast(msg) { var t = document.getElementById('toast'); if (!t) return; t.textContent = msg; t.style.display = 'block'; clearTimeout(toast.t); toast.t = setTimeout(function () { t.style.display = 'none'; }, 2200); }

  /* ---- time helpers ---- */
  var D = function (s) { return new Date(s); };
  function fmtDay(d) { return d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }); }
  function fmtTime(d) { return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }); }
  function range(e) {
    var a = D(e.starts_at), b = D(e.ends_at);
    if (a.toDateString() === b.toDateString()) return fmtDay(a) + ', ' + fmtTime(a) + ' - ' + fmtTime(b);
    return fmtDay(a) + ' ' + fmtTime(a) + ' - ' + fmtDay(b) + ' ' + fmtTime(b);
  }
  function stateHtml(e, open) {
    var now = Date.now();
    if (now > Date.parse(e.ends_at) + closeMin(e) * 60000) return '<span class="ev-state ended">Ended</span>';
    if (open) return '<span class="ev-state open"><span class="ev-dot"></span>Gate open</span>';
    var o = D(Date.parse(e.starts_at) - openMin(e) * 60000);
    return '<span class="ev-state">Gate opens ' + (openMin(e) ? esc(span(openMin(e))) + ' before start' : 'at the start') + ' (' + esc(fmtDay(o) + ' ' + fmtTime(o)) + ')</span>';
  }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function dateVal(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function timeVal(d) { return pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function roleBadges(my) { return (my || []).map(function (r) { return '<span class="tag g">' + esc(ROLE_NAME[r] || r) + '</span>'; }).join(''); }

  /* ---- list ---- */
  function holdersHtml(e) {
    var by = {};
    (e.roles || []).forEach(function (r) { (by[r.role] = by[r.role] || []).push(r.name); });
    var parts = ROLES.filter(function (r) { return r[0] !== 'team' && by[r[0]]; }).map(function (r) { return esc(r[1]) + ': <b>' + esc(by[r[0]].join(', ')) + '</b>'; });
    if (by.team) parts.push('Team: <b>' + by.team.length + '</b>');
    return parts.join(' &middot; ');
  }
  function cardHtml(e) {
    return '<button type="button" class="card ev-card" data-act="open" data-id="' + esc(e.id) + '">' +
      '<h3>' + esc(e.name) + '</h3>' + (e.site ? '<div class="ev-site">' + esc(e.site) + '</div>' : '') +
      '<div class="ev-when">' + esc(range(e)) + '</div>' +
      '<div>' + stateHtml(e, e.gate_open) + '</div>' +
      ((e.my_roles || []).length ? '<div>' + roleBadges(e.my_roles) + '</div>' : '') +
      (holdersHtml(e) ? '<div class="ev-holders">' + holdersHtml(e) + '</div>' : '') +
      '</button>';
  }
  function renderList() {
    detail = null; curId = null;
    var mgr = list.manager, evs = list.events || [];
    root.innerHTML = '<div class="ev-root"><div class="ev-bar"><h2>Events</h2><span class="sp"></span>' +
      (mgr ? '<button type="button" class="b p ev-new" data-act="new">+ New event</button>' : '') + '</div>' +
      (evs.length ? '<div class="ev-grid">' + evs.map(cardHtml).join('') + '</div>' :
        '<div class="card pad ev-empty"><b>No upcoming events.</b><div class="small">' + (mgr ? 'Use "+ New event" to create one.' : 'You are not rostered on any event yet.') + '</div></div>') + '</div>';
  }
  async function loadList() {
    var my = ++seq;
    root.innerHTML = '<p class="mut">Loading...</p>';
    try {
      var r = await api('GET', '/api/events');
      if (my !== seq) return;
      if (!r.ok) { root.innerHTML = '<div class="note err">' + esc(r.data.error || 'Could not load events.') + '</div>'; return; }
      list = r.data; renderList();
    } catch (e) { if (root && e.message !== 'Signed out') root.innerHTML = '<div class="note err">Could not reach the server.</div>'; }
  }

  /* ---- detail ---- */
  function rolesView(d) {
    var by = {};
    d.roles.forEach(function (r) { (by[r.role] = by[r.role] || []).push(r); });
    return '<div class="ev-roles">' + ROLES.map(function (r) {
      var ppl = by[r[0]] || [];
      return '<div class="ev-role"><div class="nm">' + esc(r[1]) + '</div><div class="ds">' + esc(r[2]) + '</div><div class="ev-people">' +
        (ppl.length ? ppl.map(function (p) { return '<span class="tag">' + esc(p.name) + '</span>'; }).join('') : '<span class="mut small">Nobody assigned</span>') + '</div></div>';
    }).join('') + '</div>';
  }
  function rolesEditor(d) {
    if (!users) return '<div class="note plain">You need the Logins page to pick people.</div>';
    var has = {}; d.roles.forEach(function (r) { has[r.role + ':' + r.user_id] = 1; });
    return '<div class="ev-roles">' + ROLES.map(function (r) {
      return '<div class="ev-role"><div class="nm">' + esc(r[1]) + '</div><div class="ds">' + esc(r[2]) + '</div><div class="ev-pick" data-role="' + r[0] + '">' +
        users.map(function (u) { return '<label><input type="checkbox" value="' + esc(u.id) + '"' + (has[r[0] + ':' + u.id] ? ' checked' : '') + '>' + esc(u.name || u.email) + '</label>'; }).join('') + '</div></div>';
    }).join('') + '</div><div class="acts"><button type="button" class="b" data-act="roles-cancel">Cancel</button><button type="button" class="b p" data-act="roles-save">Save roles</button></div>';
  }
  function itemOf(d, kind) { return d.items.filter(function (i) { return i.kind === kind; }); }
  function metaLine(it) { return it ? '<div class="ev-meta">Last updated by ' + esc(it.updated_by || '?') + ' &middot; ' + esc(D(String(it.updated_at).replace(' ', 'T') + 'Z').toLocaleString()) + '</div>' : ''; }
  function docBlock(d, kind, canEdit, taId, placeholder, saveAct) {
    var it = itemOf(d, kind)[0];
    if (canEdit) return '<div class="card pad"><textarea id="' + taId + '" class="ev-ta" maxlength="20000" placeholder="' + esc(placeholder) + '" aria-label="' + esc(placeholder) + '">' + esc(it ? it.body : '') + '</textarea>' +
      '<div class="acts" style="margin-top:10px"><button type="button" class="b p" data-act="' + saveAct + '">Save</button></div>' + metaLine(it) + '</div>';
    return '<div class="card pad">' + (it ? '<div class="ev-body">' + esc(it.body) + '</div>' + metaLine(it) : '<span class="mut small">Nothing written yet.</span>') + '</div>';
  }
  function listsBlock(d, canRa) {
    var ls = itemOf(d, 'list');
    return '<div class="card">' + (ls.length ? ls.map(function (it) {
      return '<div class="ev-item"><div class="hd"><b>' + esc(it.title) + '</b>' + (canRa ? '<button type="button" class="b sm" data-act="list-edit" data-item="' + it.id + '">Edit</button><button type="button" class="b sm d" data-act="list-del" data-item="' + it.id + '">Delete</button>' : '') + '</div>' +
        '<div class="ev-body">' + esc(it.body) + '</div>' + metaLine(it) + '</div>';
    }).join('') : '<div class="ev-item mut small">No lists yet.</div>') + '</div>' +
      (canRa ? '<div style="margin-top:10px"><button type="button" class="b p" data-act="list-add">+ Add list</button></div>' : '');
  }
  function renderDetail() {
    var d = detail, e = d.event, mgr = d.manager, my = d.my_roles || [];
    var canDuty = mgr || my.indexOf('duty_officer') >= 0, canRa = mgr || my.indexOf('ra_head') >= 0;
    root.innerHTML = '<div class="ev-root"><div class="ev-back"><button type="button" class="b" data-act="back">&larr; All events</button></div>' +
      '<div class="card pad"><div class="ev-bar" style="margin-bottom:6px"><h2 style="margin:0">' + esc(e.name) + '</h2><span class="sp"></span>' +
        (mgr ? '<button type="button" class="b" data-act="edit">Edit</button><button type="button" class="b d" data-act="delete">Delete</button>' : '') + '</div>' +
      (e.site ? '<div class="ev-site">' + esc(e.site) + '</div>' : '') +
      '<div class="ev-when" style="margin:4px 0 8px">' + esc(range(e)) + '</div>' +
      '<div>' + stateHtml(e, d.gate_open) + roleBadges(my) + '</div>' +
      (e.notes ? '<div class="ev-body" style="margin-top:10px">' + esc(e.notes) + '</div>' : '') +
      '<div class="ev-meta" style="margin-top:10px">Gate: opens ' + (openMin(e) ? esc(span(openMin(e))) + ' before the start' : 'at the start') + ', closes ' + (closeMin(e) ? esc(span(closeMin(e))) + ' after the end' : 'at the end') + '. ' +
        'Conditions of Entry: ' + (e.conditions ? 'custom for this event' : 'standard') + ' <button type="button" class="ev-linkbtn" data-act="conditions">View</button></div>' +
      (d.gate_open ? '<div style="margin-top:14px"><button type="button" class="b p ev-gatebtn" data-act="gate">Open gate for this event</button></div>' : '') + '</div>' +
      '<div class="ev-sec"><div class="ev-bar" style="margin-bottom:4px"><h3>Team &amp; roles</h3><span class="sp"></span>' + (mgr && !editRoles ? '<button type="button" class="b sm" data-act="roles-edit">Assign roles</button>' : '') + '</div>' +
        '<p class="ev-help">The Duty Officer covers every event at every site. The Shift Supervisor heads this event. SOC runs the cameras; R&amp;A reviews people.</p>' +
        '<div class="card pad">' + (editRoles ? rolesEditor(d) : rolesView(d)) + '</div></div>' +
      '<div class="ev-sec"><h3>Operational run sheet</h3><p class="ev-help">Everyone on the event can read it. ' + (canDuty ? 'You can edit it.' : 'The Duty Officer keeps it up to date.') + '</p>' +
        docBlock(d, 'runsheet', canDuty, 'ev-runsheet', 'Run sheet: timings, positions, contacts...', 'save-runsheet') + '</div>' +
      '<div class="ev-sec"><h3>R&amp;A - Review &amp; Assessment</h3><p class="ev-help">Situational analysis and working lists. ' + (canRa ? 'You can edit these.' : 'Read-only; maintained by the R&amp;A head.') + '</p>' +
        '<div class="thlbl" style="margin:6px 0">Situational analysis</div>' + docBlock(d, 'sitrep', canRa, 'ev-sitrep', 'Situational analysis...', 'save-sitrep') +
        '<div class="thlbl" style="margin:14px 0 6px">Lists</div>' + listsBlock(d, canRa) + '</div></div>';
  }
  async function loadDetail(id, keepScroll) {
    var my = ++seq, y = window.scrollY;
    if (!keepScroll) root.innerHTML = '<p class="mut">Loading...</p>';
    try {
      var r = await api('GET', '/api/events/' + encodeURIComponent(id));
      if (my !== seq) return;
      if (!r.ok) { root.innerHTML = '<div class="note err">' + esc(r.data.error || 'Could not load the event.') + '</div><button type="button" class="b" data-act="back">&larr; All events</button>'; return; }
      detail = r.data; curId = id;
      if (detail.manager && users === undefined) {
        try { var u = await api('GET', '/api/admin/users'); users = u.ok ? (u.data.users || []).filter(function (x) { return !x.banned; }) : null; } catch (e) { users = null; }
        if (my !== seq) return;
      }
      renderDetail();
      if (keepScroll) window.scrollTo(0, y);
    } catch (e) { if (root && e.message !== 'Signed out') root.innerHTML = '<div class="note err">Could not reach the server.</div>'; }
  }

  /* ---- modal ---- */
  function closeModal() { var m = root && root.querySelector('.overlay'); if (m) m.remove(); }
  function openModal(html) {
    closeModal();
    var o = document.createElement('div'); o.className = 'overlay'; o.setAttribute('role', 'dialog'); o.setAttribute('aria-modal', 'true');
    o.innerHTML = '<div class="modal ev-modal">' + html + '</div>';
    root.appendChild(o);
    var f = o.querySelector('input,textarea'); if (f) f.focus();
    return o;
  }
  /** Standard Conditions of Entry (sent by the server with the event list and each event). */
  function stdConditions() { return (detail && detail.default_conditions) || (list && list.default_conditions) || ''; }
  function eventForm(e) {
    var s = e ? D(e.starts_at) : null, n = e ? D(e.ends_at) : null;
    return '<h2>' + (e ? 'Edit event' : 'New event') + '</h2>' +
      '<label class="fld">Name<input id="evf-name" maxlength="120" value="' + esc(e ? e.name : '') + '"></label>' +
      '<label class="fld">Site / location<input id="evf-site" maxlength="120" value="' + esc(e ? e.site : '') + '"></label>' +
      '<label class="fld">Date<input id="evf-date" type="date" value="' + (s ? dateVal(s) : '') + '"></label>' +
      '<div class="row2"><label class="fld">Start time<input id="evf-start" type="time" value="' + (s ? timeVal(s) : '') + '"></label>' +
      '<label class="fld">End time<input id="evf-end" type="time" value="' + (n ? timeVal(n) : '') + '"></label></div>' +
      '<div class="small mut" style="margin-bottom:8px">If the end is earlier than the start, the event ends the next day.</div>' +
      '<label class="fld">Notes<textarea id="evf-notes" rows="3" maxlength="2000">' + esc(e ? e.notes : '') + '</textarea></label>' +
      '<div class="row2"><label class="fld">Gate opens (hours before start)<input id="evf-open" type="number" min="0" max="336" step="0.25" value="' + (openMin(e) / 60) + '"></label>' +
      '<label class="fld">Gate closes (hours after end)<input id="evf-close" type="number" min="0" max="48" step="0.25" value="' + (closeMin(e) / 60) + '"></label></div>' +
      '<div class="small mut" style="margin-bottom:8px">Rostered team members can use the gate desk for this event only inside this window.</div>' +
      '<label class="fld">Conditions of Entry<textarea id="evf-conditions" rows="8" maxlength="40000" placeholder="Leave empty to use the standard Conditions of Entry.">' + esc((e && e.conditions) || stdConditions()) + '</textarea></label>' +
      '<div class="small mut" style="margin-bottom:8px">Starts with the standard text: change anything that is different for this event. Guests must accept these on every form linked to this event. Leave a blank line between paragraphs; start a line with "# " for a heading. ' +
        '<button type="button" class="ev-linkbtn" data-act="cond-standard">Reset to the standard text</button></div>' +
      '<div class="ev-err" id="evf-err" role="alert"></div>' +
      '<div class="acts"><button type="button" class="b" data-act="modal-close">Cancel</button><button type="button" class="b p" data-act="event-save" data-id="' + esc(e ? e.id : '') + '">' + (e ? 'Save' : 'Create event') + '</button></div>';
  }
  async function saveEvent(id) {
    var v = function (k) { return root.querySelector('#evf-' + k).value; }, err = root.querySelector('#evf-err');
    var name = v('name').trim(), d = v('date'), st = v('start'), en = v('end');
    if (!name || !d || !st || !en) { err.textContent = 'Enter a name, date, start and end time.'; return; }
    var a = new Date(d + 'T' + st), b = new Date(d + 'T' + en);
    if (isNaN(a) || isNaN(b)) { err.textContent = 'Check the date and times.'; return; }
    if (b <= a) b = new Date(b.getTime() + 86400000);
    var ob = v('open'), cb = v('close');
    if (ob !== '' && (isNaN(+ob) || +ob < 0 || +ob > 336)) { err.textContent = 'Gate opening: 0 to 336 hours before the start.'; return; }
    if (cb !== '' && (isNaN(+cb) || +cb < 0 || +cb > 48)) { err.textContent = 'Gate closing: 0 to 48 hours after the end.'; return; }
    var body = { name: name, site: v('site').trim(), starts_at: a.toISOString(), ends_at: b.toISOString(), notes: v('notes').trim(),
      gate_open_before_min: ob === '' ? 360 : Math.round(+ob * 60), gate_close_after_min: cb === '' ? 0 : Math.round(+cb * 60), conditions: v('conditions').trim() };
    // Unchanged standard text is stored as blank, so the event keeps following the standard text if it is updated later.
    if (body.conditions === stdConditions().trim()) body.conditions = '';
    var r = await api(id ? 'PUT' : 'POST', id ? '/api/events/' + encodeURIComponent(id) : '/api/events', body);
    if (!r.ok) { err.textContent = r.data.error || 'Could not save.'; return; }
    closeModal(); toast(id ? 'Event saved' : 'Event created');
    if (id) loadDetail(id, true); else { var nid = r.data.id; await loadList(); if (nid) loadDetail(nid); }
  }
  /** Conditions text: blank line between paragraphs, "# " starts a heading. Rendered as text only. */
  function conditionsView(text, name) {
    return '<h2>Conditions of Entry</h2><div class="ev-site" style="margin-bottom:8px">' + esc(name) + '</div><div class="ev-cond">' +
      String(text || '').split(/\n\s*\n/).map(function (p) { p = p.trim(); return !p ? '' : p.indexOf('# ') === 0 ? '<h4>' + esc(p.slice(2)) + '</h4>' : '<p>' + esc(p) + '</p>'; }).join('') +
      '</div><div class="acts"><button type="button" class="b" data-act="modal-close">Close</button></div>';
  }
  function listForm(it) {
    return '<h2>' + (it ? 'Edit list' : 'Add list') + '</h2><label class="fld">Title<input id="evl-title" maxlength="160" value="' + esc(it ? it.title : '') + '"></label>' +
      '<label class="fld">Contents<textarea id="evl-body" rows="8" maxlength="20000">' + esc(it ? it.body : '') + '</textarea></label>' +
      '<div class="ev-err" id="evl-err" role="alert"></div><div class="acts"><button type="button" class="b" data-act="modal-close">Cancel</button><button type="button" class="b p" data-act="list-save" data-item="' + (it ? it.id : '') + '">Save</button></div>';
  }

  /* ---- actions ---- */
  async function saveDoc(kind, taId) {
    var body = root.querySelector('#' + taId).value.trim();
    if (!body) { toast('Write something first'); return; }
    var r = await api('POST', '/api/events/' + encodeURIComponent(curId) + '/items', { kind: kind, body: body });
    if (!r.ok) { toast(r.data.error || 'Could not save'); return; }
    toast('Saved'); loadDetail(curId, true);
  }
  async function act(b) {
    var a = b.getAttribute('data-act');
    try {
      switch (a) {
        case 'new': openModal(eventForm(null)); break;
        case 'open': loadDetail(b.getAttribute('data-id')); window.scrollTo(0, 0); break;
        case 'back': editRoles = false; await loadList(); break;
        case 'edit': openModal(eventForm(detail.event)); break;
        case 'modal-close': closeModal(); break;
        case 'cond-standard':
          var ta = root.querySelector('#evf-conditions');
          if (ta.value.trim() && !confirm('Replace the text in the box with the standard Conditions of Entry?')) break;
          ta.value = stdConditions();
          break;
        case 'conditions': openModal(conditionsView(detail.event.conditions || detail.default_conditions, detail.event.name)); break;
        case 'event-save': await saveEvent(b.getAttribute('data-id')); break;
        case 'delete':
          if (!confirm('Delete "' + detail.event.name + '"? Roles and documents for it are removed too.')) break;
          var r = await api('DELETE', '/api/events/' + encodeURIComponent(curId));
          if (!r.ok) { toast(r.data.error || 'Could not delete'); break; }
          toast('Event deleted'); await loadList(); break;
        case 'roles-edit': editRoles = true; renderDetail(); break;
        case 'roles-cancel': editRoles = false; renderDetail(); break;
        case 'roles-save':
          var as = [];
          root.querySelectorAll('.ev-pick').forEach(function (p) { p.querySelectorAll('input:checked').forEach(function (i) { as.push({ user_id: i.value, role: p.getAttribute('data-role') }); }); });
          var rr = await api('PUT', '/api/events/' + encodeURIComponent(curId) + '/roles', { assignments: as });
          if (!rr.ok) { toast(rr.data.error || 'Could not save roles'); break; }
          editRoles = false; toast('Roles saved'); loadDetail(curId, true); break;
        case 'save-runsheet': await saveDoc('runsheet', 'ev-runsheet'); break;
        case 'save-sitrep': await saveDoc('sitrep', 'ev-sitrep'); break;
        case 'list-add': openModal(listForm(null)); break;
        case 'list-edit': openModal(listForm(detail.items.filter(function (i) { return String(i.id) === b.getAttribute('data-item'); })[0])); break;
        case 'list-save':
          var iid = b.getAttribute('data-item'), t = root.querySelector('#evl-title').value.trim(), bd = root.querySelector('#evl-body').value;
          if (!t) { root.querySelector('#evl-err').textContent = 'Give the list a title.'; break; }
          var lr = iid ? await api('PUT', '/api/events/' + encodeURIComponent(curId) + '/items/' + iid, { title: t, body: bd }) : await api('POST', '/api/events/' + encodeURIComponent(curId) + '/items', { kind: 'list', title: t, body: bd });
          if (!lr.ok) { root.querySelector('#evl-err').textContent = lr.data.error || 'Could not save.'; break; }
          closeModal(); toast('List saved'); loadDetail(curId, true); break;
        case 'list-del':
          if (!confirm('Delete this list?')) break;
          var dr = await api('DELETE', '/api/events/' + encodeURIComponent(curId) + '/items/' + b.getAttribute('data-item'));
          if (!dr.ok) { toast(dr.data.error || 'Could not delete'); break; }
          loadDetail(curId, true); break;
        case 'gate':
          try { localStorage.setItem('csg-gate-event', curId); } catch (e) {}
          try { history.pushState({ tab: 'gate' }, '', '/gate'); window.dispatchEvent(new PopStateEvent('popstate', { state: { tab: 'gate' } })); } catch (e) { location.assign('/gate'); }
          break;
      }
    } catch (e) { if (e.message !== 'Signed out') toast('Could not reach the server'); }
  }
  function onClick(e) {
    var b = e.target.closest('[data-act]');
    if (b && root && root.contains(b)) act(b);
    else if (e.target.classList && e.target.classList.contains('overlay')) closeModal();
  }
  function onKey(e) { if (e.key === 'Escape' && root && root.querySelector('.overlay')) closeModal(); }
  function listen(t, ty, fn) { t.addEventListener(ty, fn); bound.push([t, ty, fn]); }

  function mount(el) {
    if (root) unmount();
    ensureCss();
    root = el; list = null; detail = null; curId = null; users = undefined; editRoles = false;
    listen(root, 'click', onClick); listen(document, 'keydown', onKey);
    loadList();
  }
  function unmount() {
    seq++;
    bound.forEach(function (x) { x[0].removeEventListener(x[1], x[2]); }); bound = [];
    if (root) root.innerHTML = '';
    root = null;
  }
  window.CSGEvents = { mount: mount, unmount: unmount };
})();
