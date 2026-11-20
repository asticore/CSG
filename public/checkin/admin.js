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
      '<span class="tag">Live polling (3s)</span><span class="tag g">Unique entry codes</span><span class="sp"></span>' +
      '<div class="ck-tools">' +
        '<button type="button" class="b p" data-act="import">' + ico('upload') + 'Import CSV / XLSX</button>' +
        '<input type="file" id="admin-file-input" accept=".csv,.xlsx" hidden>' +
        '<button type="button" class="b" data-act="export">' + ico('download') + 'Export CSV</button>' +
        '<button type="button" class="b" data-act="refresh">' + ico('refresh') + 'Refresh</button>' +
      '</div></div>' +
    '<div class="seg" role="group" aria-label="Check-in sections">' +
      '<button type="button" id="admin-subtab-attendees" data-act="subtab" data-tab="attendees" class="on" aria-pressed="true">Attendees</button>' +
      '<button type="button" id="admin-subtab-movements" data-act="subtab" data-tab="movements" aria-pressed="false">Movements</button>' +
      '<button type="button" id="admin-subtab-links" data-act="subtab" data-tab="links" aria-pressed="false">Form Links</button>' +
      '<button type="button" id="admin-subtab-forms" data-act="subtab" data-tab="forms" aria-pressed="false">Forms</button>' +
      '<button type="button" id="admin-subtab-fields" data-act="subtab" data-tab="fields" aria-pressed="false" hidden>Field Library</button>' +
      '<button type="button" id="admin-subtab-tags" data-act="subtab" data-tab="tags" aria-pressed="false" hidden>Tag Library</button>' +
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
      '<select id="admin-filter-tag" aria-label="Filter by tag" style="max-width:260px"><option value="all">All tags</option></select>' +
      '<div class="ck-search">' + ico('search') + '<input type="text" id="admin-search-input" aria-label="Search guests" placeholder="Search name, email, phone, code..." autocomplete="off"></div>' +
      '<span class="sp"></span><span id="admin-count" class="mut small"></span>' +
    '</div>' +
    '<div id="admin-bulk" class="ck-bulk" hidden>' +
      '<b id="admin-bulk-count"></b>' +
      '<label class="small">Set status to <select id="admin-bulk-status" aria-label="New status for selected people">' +
        '<option value="approved">Approved / Safe</option><option value="conditional">Conditional</option><option value="rejected">Flagged / Denied</option><option value="pending_review">Pending review</option>' +
      '</select></label>' +
      '<button type="button" class="b p sm" data-act="bulk-apply">Apply</button>' +
      '<label class="small">Tag <select id="admin-bulk-tag" aria-label="Tag for selected people" style="max-width:240px"></select></label>' +
      '<button type="button" class="b sm" data-act="bulk-tag" data-mode="add">Add tag</button>' +
      '<button type="button" class="b sm" data-act="bulk-tag" data-mode="remove">Remove tag</button>' +
      '<button type="button" class="b sm" data-act="bulk-clear">Clear selection</button>' +
    '</div>' +
    '<div id="admin-panel-attendees" class="card"><table>' +
      '<thead><tr><th class="ck-cb"><input type="checkbox" id="admin-sel-all" aria-label="Select all people shown"></th><th>Code</th><th>Guest</th><th>Relationship / group</th><th>Contact</th><th>ID photos</th><th>Screening</th><th>Status</th><th></th></tr></thead>' +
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
        '<h3 style="margin:0" id="link-builder-title">Create a link</h3>' +
        '<p class="small mut" style="margin:2px 0 0">A link is a web address and QR code you can print or send now. It does not need a form yet: build the form later (Forms tab) and assign it here, or swap it for a different form at any time. The link only works between its start and finish dates.</p>' +
        '<div class="grid2" style="margin-top:12px">' +
          '<label>Label (only the team sees this)<input type="text" id="link-label" maxlength="80" placeholder="e.g. Poster at the front door"></label>' +
          '<label id="link-form-wrap">Form to show<select id="link-form"><option value="">No form yet (shows &quot;not available yet&quot;)</option></select></label>' +
          '<label>Link start date<input type="datetime-local" id="link-opens" aria-describedby="link-time-help"></label>' +
          '<label>Link finish date<input type="datetime-local" id="link-closes" aria-describedby="link-time-help"></label>' +
          '<div class="full small mut" id="link-time-help">The link works from the start date until the finish date, whichever form it shows. Leave the start date empty to start now. Leave the finish date empty to finish when the form\'s event starts (pre-check) or the gate closes (on the day), else after 30 days.</div>' +
        '</div>' +
        '<div class="ck-linkacts"><button type="button" class="b p" id="link-save" data-act="link-create">' + ico('plus') + 'Create link</button>' +
          '<button type="button" class="b" id="link-cancel" data-act="link-cancel" hidden>Cancel edit</button><span id="link-err" class="small bad-t" role="alert"></span></div>' +
        '<div id="link-created" class="note ok" style="margin:12px 0 0" hidden><b>New link created</b>' +
          '<div class="ck-copyrow"><input type="text" id="link-created-url" readonly aria-label="New link URL"><button type="button" class="b" id="link-created-copy" data-act="copy" data-url="">Copy</button></div>' +
          '<div class="acts2" style="margin-top:8px"><a class="b sm" id="link-created-svg" href="#" download>' + ico('download') + 'Download QR (SVG)</a>' +
            '<button type="button" class="b sm" id="link-created-png" data-act="qr-png" data-slug="" data-label="">' + ico('download') + 'Download QR (PNG)</button></div>' +
          '<div class="small mut" style="margin-top:6px">Share the QR code or the link. What people see depends on the form assigned to it, now or later.</div></div>' +
      '</div>' +
      '<div id="admin-links-list"></div>' +
    '</div>' +
    '<div id="admin-panel-forms" hidden>' +
      '<div class="card pad" id="form-builder" style="margin-bottom:14px">' +
        '<h3 style="margin:0" id="form-builder-title">Create a form</h3>' +
        '<p class="small mut" style="margin:2px 0 0">Build a pre-check form to send ahead of the event, or an on-the-day form for the gate. Then assign it to any link on the Form Links tab. One form can sit behind several links.</p>' +
        '<div class="grid2" style="margin-top:12px">' +
          '<label>Form name (only the team sees this)<input type="text" id="form-name" maxlength="80" placeholder="e.g. Pre-check: email invite"></label>' +
          '<label>Page title (guests see this)<input type="text" id="form-title" maxlength="120" placeholder="e.g. Chanukah in the City: pre-event check"></label>' +
          '<label>Purpose<select id="form-kind"><option value="precheck">Pre-check (before the event)</option><option value="gate">On the day (at the gate)</option></select></label>' +
          '<label>Event<select id="form-event"><option value="">No event (standard Conditions of Entry)</option></select></label>' +
          '<label class="full">Status when someone submits<select id="form-submit-status" aria-describedby="form-submit-help">' +
            '<option value="pending_review">Pending review (the team approves each person)</option>' +
            '<option value="approved">Approved automatically</option>' +
            '<option value="conditional">Conditional automatically (extra questions at the gate)</option></select></label>' +
          '<div class="full small mut" id="form-submit-help" style="margin-top:-4px">Applies to new people. Someone already on file only moves up from Pending review; nobody is moved down, and Flagged / Denied people stay that way. Family members always start as Pending review. Auto-approved people still show as Not screened until the team checks them.</div>' +
        '</div>' +
        '<div class="ck-lbl" style="margin-top:14px">Pages and fields</div>' +
        '<div class="small mut">Choose what each page asks and which answers are mandatory. Fields come from the field library. ' +
          'Start from: <button type="button" class="ck-linkbtn" data-act="lay-preset" data-p="basic">Basic (name, email, phone)</button> or ' +
          '<button type="button" class="ck-linkbtn" data-act="lay-preset" data-p="full">Full (licence, residence, voucher, family)</button>.</div>' +
        '<div id="lay-pages"></div>' +
        '<button type="button" class="b sm" data-act="lay-add-page" style="margin-top:8px">' + ico('plus') + 'Add page</button>' +
        '<div class="ck-linkacts"><button type="button" class="b p" id="form-save" data-act="form-create">' + ico('plus') + 'Create form</button>' +
          '<button type="button" class="b" id="form-cancel" data-act="form-cancel" hidden>Cancel edit</button><span id="form-err" class="small bad-t" role="alert"></span></div>' +
      '</div>' +
      '<div id="admin-forms-list"></div>' +
    '</div>' +
    '<div id="admin-panel-fields" hidden>' +
      '<div class="card pad" style="margin-bottom:14px">' +
        '<h3 style="margin:0" id="fld-form-title">Add a field to the library</h3>' +
        '<p class="small mut" style="margin:2px 0 0">Only the owner and super admins can add or change fields. Admins build each form from this list and choose which fields are mandatory.</p>' +
        '<div class="grid2" style="margin-top:12px">' +
          '<label>Field name (guests see this)<input type="text" id="fld-label" maxlength="120" placeholder="e.g. Proof of address"></label>' +
          '<label>Type<select id="fld-type"></select></label>' +
          '<label class="full" id="fld-opts-wrap" hidden>Choices (one per line)<textarea id="fld-opts" rows="4" maxlength="4000"></textarea></label>' +
          '<label class="full">Help text under the field (optional)<input type="text" id="fld-help" maxlength="300"></label>' +
        '</div>' +
        '<div class="ck-linkacts"><button type="button" class="b p" id="fld-save" data-act="fld-save">' + ico('plus') + 'Add field</button>' +
          '<button type="button" class="b" id="fld-cancel" data-act="fld-cancel" hidden>Cancel edit</button><span id="fld-err" class="small bad-t" role="alert"></span></div>' +
      '</div>' +
      '<div class="card"><table><thead><tr><th>Field</th><th>Type</th><th>Help / choices</th><th>Status</th><th></th></tr></thead><tbody id="fld-body"></tbody></table></div>' +
    '</div>' +
    '<div id="admin-panel-tags" hidden>' +
      '<div class="card pad" style="margin-bottom:14px">' +
        '<h3 style="margin:0" id="tag-form-title">Add a tag</h3>' +
        '<p class="small mut" style="margin:2px 0 0">Tags label attendees, for example the shule they belong to or an organisation such as QJBD, BATAR or AUJS. Only super admins can add, rename or delete tags; everyone on the check-in console can put them on attendees and filter by them. Tags never change status or screening.</p>' +
        '<div class="grid2" style="margin-top:12px">' +
          '<label>Tag name<input type="text" id="tag-name" maxlength="40" placeholder="e.g. AUJS"></label>' +
          '<label>Category (groups tags in lists)<input type="text" id="tag-cat" maxlength="40" list="tag-cats" placeholder="e.g. Shule or Organisation"><datalist id="tag-cats"></datalist></label>' +
          '<label>Colour<select id="tag-color"><option value="blue">Blue</option><option value="green">Green</option><option value="amber">Amber</option><option value="purple">Purple</option><option value="grey">Grey</option></select></label>' +
        '</div>' +
        '<div class="ck-linkacts"><button type="button" class="b p" id="tag-save" data-act="tag-save">' + ico('plus') + 'Add tag</button>' +
          '<button type="button" class="b" id="tag-cancel" data-act="tag-cancel" hidden>Cancel edit</button><span id="tag-err" class="small bad-t" role="alert"></span></div>' +
      '</div>' +
      '<div class="card"><table><thead><tr><th>Tag</th><th>Category</th><th>People</th><th></th></tr></thead><tbody id="tag-body"></tbody></table></div>' +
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
      '<div class="ck-lbl">Tags</div>' +
      '<div class="ck-box"><div id="modal-det-tags"></div>' +
        '<div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap"><select id="modal-tag-add" aria-label="Tag to add" style="flex:1;min-width:160px"></select><button type="button" class="b sm" data-act="tag-add-one">' + ico('plus') + 'Add tag</button></div></div>' +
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
      '<div class="ck-lbl">Other answers</div>' +
      '<div class="ck-box"><div id="modal-det-answers"></div></div>' +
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
  var TYPE_NAMES = { text: 'Short text', textarea: 'Long text', email: 'Email', phone: 'Phone', number: 'Number', date: 'Date', select: 'Drop-down', checkbox: 'Tick box', file: 'File upload (photo or PDF)', licence: 'Licence photos', voucher: 'Voucher name', family: 'Family members' };
  var CUSTOM_TYPES = ['text', 'textarea', 'email', 'phone', 'number', 'date', 'select', 'checkbox', 'file'];
  var UPLOADS = { licence: 1, family: 1, file: 1 };
  var FIXED = { fname: 1, lname: 1 }; // always on page 1 and mandatory
  var KEEP_IN_LIBRARY = { fname: 1, lname: 1, email: 1, phone: 1 };
  function defOf(id) { return state.defs.filter(function (d) { return d.id === id; })[0] || { id: id, label: id, type: 'text' }; }
  function copyLayout(l) { return { pages: (l && l.pages || []).map(function (p) { return { title: p.title || '', items: p.items.map(function (i) { return { id: i.id, required: !!i.required }; }) }; }) }; }
  var STATUS_OPTS = [['approved', '✓ Safe / Approved'], ['conditional', '? Conditional'], ['rejected', '✕ Flagged / Denied'], ['pending_review', '⏱ Pending review']];
  function actionTag(a) { return a === 'CHECK IN' ? TAG_OK : a === 'CHECK OUT' ? TAG_WARN : a === 'DENIED' ? TAG_BAD : ''; }
  function setHidden(el, h) { if (el) el.hidden = !!h; }
  function utc(ts) { var d = new Date(String(ts || '').replace(' ', 'T') + 'Z'); return isNaN(d) ? null : d; }
  function localDT(ts) { var d = utc(ts); return d ? d.toLocaleString() : String(ts || ''); }
  function isModalOpen() { return !$('modal-guest-details').hidden; }
  function editing() {
    var a = document.activeElement;
    if (!a || !a.matches || !a.matches('select, input:not([type=checkbox]), textarea')) return false;
    return !!(a.closest('#admin-table-body') || a.closest('#admin-panel-links') || a.closest('#admin-panel-forms') || a.closest('#admin-movements-table-body'));
  }
  function keepScroll(fn) {
    var y = window.scrollY, box = $('admin-movements-scroll'), t = box ? box.scrollTop : 0, xs = $('admin-panel-attendees'), l = xs ? xs.scrollLeft : 0;
    fn();
    if (box) box.scrollTop = t;
    if (xs) xs.scrollLeft = l;
    window.scrollTo(window.scrollX, y);
  }

  /* ---------- tags ---------- */
  var TAG_CLASS = { blue: '', green: 'g', amber: 'w', purple: 't-purple', grey: 't-grey' };
  function tagOf(id) { return state.tags.filter(function (t) { return t.id === id; })[0]; }
  function tagIds(r) { return String(r.tags || '').split(',').filter(function (id) { return id && tagOf(id); }); }
  function tagLabel(t) { return (t.category ? t.category + ': ' : '') + t.name; }
  function tagChip(t, removable) {
    return '<span class="tag ' + (TAG_CLASS[t.color] || '') + '" title="' + esc(tagLabel(t)) + '">' + esc(t.name) +
      (removable ? ' <button type="button" class="ck-linkbtn" data-act="tag-rm-one" data-tag="' + esc(t.id) + '" aria-label="Remove tag ' + esc(t.name) + '" style="color:inherit;padding:0 0 0 2px">×</button>' : '') + '</span>';
  }
  /** <option>s grouped by category. */
  function tagOptions(skip) {
    var groups = {}, order = [];
    state.tags.forEach(function (t) { if (skip && skip[t.id]) return; var k = t.category || 'Other'; if (!groups[k]) { groups[k] = []; order.push(k); } groups[k].push(t); });
    return order.map(function (k) { return '<optgroup label="' + esc(k) + '">' + groups[k].map(function (t) { return '<option value="' + esc(t.id) + '">' + esc(t.name) + '</option>'; }).join('') + '</optgroup>'; }).join('');
  }
  function fillTagSelects() {
    var f = $('admin-filter-tag'), cur = f.value;
    f.innerHTML = '<option value="all">All tags</option><option value="none">No tags</option>' + tagOptions();
    f.value = cur === 'none' || tagOf(cur) ? cur : 'all';
    var b = $('admin-bulk-tag'), bc = b.value;
    b.innerHTML = state.tags.length ? tagOptions() : '<option value="">No tags yet</option>';
    if (tagOf(bc)) b.value = bc;
    $('tag-cats').innerHTML = ['Shule', 'Organisation'].concat(state.tags.map(function (t) { return t.category; })).filter(function (c, i, a) { return c && a.indexOf(c) === i; }).map(function (c) { return '<option value="' + esc(c) + '">'; }).join('');
  }
  async function loadTags() {
    try {
      var j = await api('GET', '/api/checkin/tags');
      var s = JSON.stringify(j);
      if (s === sig.tags) return;
      sig.tags = s;
      state.tags = j.rows || []; state.canTag = !!j.can_edit;
      setHidden($('admin-subtab-tags'), !state.canTag);
      fillTagSelects();
      if (state.tab === 'tags') renderTagLib();
      renderAttendees();
      if (detailId) renderDetailTags();
    } catch (e) { /* tags are optional */ }
  }
  function renderTagLib() {
    $('tag-body').innerHTML = state.tags.map(function (t) {
      return '<tr><td>' + tagChip(t) + '</td><td class="small">' + esc(t.category || 'Other') + '</td>' +
        '<td class="small"><button type="button" class="ck-linkbtn" data-act="tag-people" data-id="' + esc(t.id) + '">' + esc(t.people) + ' ' + (+t.people === 1 ? 'person' : 'people') + '</button></td>' +
        '<td style="text-align:right;white-space:nowrap"><button type="button" class="b sm" data-act="tag-edit" data-id="' + esc(t.id) + '">' + ico('edit') + 'Edit</button> ' +
        '<button type="button" class="b sm d" data-act="tag-del" data-id="' + esc(t.id) + '">' + ico('trash') + 'Delete</button></td></tr>';
    }).join('') || '<tr><td colspan="4" class="ck-empty">No tags yet. Add the first one above.</td></tr>';
  }
  function tagReset() {
    state.tagEdit = null;
    $('tag-form-title').textContent = 'Add a tag';
    $('tag-save').innerHTML = ico('plus') + 'Add tag';
    setHidden($('tag-cancel'), true);
    $('tag-name').value = ''; $('tag-cat').value = ''; $('tag-color').value = 'blue'; $('tag-err').textContent = '';
  }
  function tagEdit(id) {
    var t = tagOf(id); if (!t) return;
    state.tagEdit = id;
    $('tag-form-title').textContent = 'Edit tag: ' + t.name;
    $('tag-save').innerHTML = 'Save changes';
    setHidden($('tag-cancel'), false);
    $('tag-name').value = t.name; $('tag-cat').value = t.category || ''; $('tag-color').value = t.color || 'blue'; $('tag-err').textContent = '';
    $('tag-form-title').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  async function tagSave() {
    var body = { name: $('tag-name').value.trim(), category: $('tag-cat').value.trim(), color: $('tag-color').value };
    try {
      if (state.tagEdit) await api('PATCH', '/api/checkin/tags/' + encodeURIComponent(state.tagEdit), body);
      else await api('POST', '/api/checkin/tags', body);
      tagReset();
      await loadTags();
    } catch (e) { if (e.message !== 'Signed out') $('tag-err').textContent = e.message; }
  }
  async function tagDelete(id) {
    var t = tagOf(id); if (!t) return;
    if (!confirm('Delete the tag "' + tagLabel(t) + '"?' + (+t.people ? ' It comes off ' + t.people + ' ' + (+t.people === 1 ? 'person' : 'people') + '.' : '') + ' This cannot be undone.')) return;
    try { await api('DELETE', '/api/checkin/tags/' + encodeURIComponent(id)); if (state.tagEdit === id) tagReset(); await loadTags(); await loadAll(true); }
    catch (e) { if (e.message !== 'Signed out') alert(e.message); }
  }
  async function tagPeople(ids, tagId, mode) {
    return api('POST', '/api/checkin/guests/bulk-tag', { ids: ids, tag_id: tagId, action: mode });
  }
  async function bulkTag(btn, mode) {
    var ids = selectedIds(), t = tagOf($('admin-bulk-tag').value);
    if (!ids.length || !t) { if (!t) alert(state.canTag ? 'Add a tag in the Tag Library first.' : 'No tags yet. A super admin adds them in the Tag Library.'); return; }
    if (!confirm((mode === 'add' ? 'Add the tag "' + tagLabel(t) + '" to ' : 'Remove the tag "' + tagLabel(t) + '" from ') + ids.length + ' ' + (ids.length === 1 ? 'person' : 'people') + '?')) return;
    btn.disabled = true;
    try {
      var j = await tagPeople(ids, t.id, mode);
      alert(j.changed + ' ' + (j.changed === 1 ? 'person' : 'people') + (mode === 'add' ? ' tagged' : ' untagged') + ' "' + t.name + '"' + (j.changed < ids.length ? ' (' + (ids.length - j.changed) + (mode === 'add' ? ' already had it)' : ' did not have it)') : '') + '.');
    } catch (e) { if (e.message !== 'Signed out') alert('Could not update tags: ' + e.message); }
    btn.disabled = false;
    await loadAll(true);
    loadTags();
  }
  function renderDetailTags() {
    var el = $('modal-det-tags'); if (!el || !detailId) return;
    var have = {}; (state.detailTags || []).forEach(function (id) { have[id] = 1; });
    var mine = state.tags.filter(function (t) { return have[t.id]; });
    el.innerHTML = mine.length ? mine.map(function (t) { return tagChip(t, true); }).join('') : '<span class="small mut">No tags</span>';
    var opts = tagOptions(have);
    $('modal-tag-add').innerHTML = opts || '<option value="">' + (state.tags.length ? 'Every tag is on already' : 'No tags in the library yet') + '</option>';
  }
  async function tagOne(tagId, mode) {
    if (!detailId || !tagId) return;
    var id = detailId;
    try { await tagPeople([id], tagId, mode); }
    catch (e) { if (e.message !== 'Signed out') alert('Could not update tags: ' + e.message); return; }
    if (detailId !== id) return;
    if (mode === 'add') state.detailTags = (state.detailTags || []).concat([tagId]);
    else state.detailTags = (state.detailTags || []).filter(function (x) { return x !== tagId; });
    renderDetailTags();
    loadAll(true).catch(function () {});
  }

  /* ---------- attendees ---------- */
  function filteredRows() {
    var f = $('admin-filter-status').value, sc = $('admin-filter-screen').value, fm = $('admin-filter-form').value, tg = $('admin-filter-tag').value, q = $('admin-search-input').value.toLowerCase().trim().replace(/^#/, '');
    return state.rows.filter(function (r) {
      if (f !== 'all' && r.status !== f) return false;
      if (sc !== 'all' && (r.screening || '') !== sc) return false;
      if (fm !== 'all' && String(r.forms || '').split(',').indexOf(fm) < 0) return false;
      if (tg === 'none' ? tagIds(r).length : tg !== 'all' && tagIds(r).indexOf(tg) < 0) return false;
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
        return '<tr' + (state.sel[r.id] ? ' class="sel"' : '') + '>' +
          '<td class="ck-cb"><input type="checkbox" data-chg="sel" data-id="' + esc(r.id) + '"' + (state.sel[r.id] ? ' checked' : '') + ' aria-label="Select ' + esc(r.first_name + ' ' + r.last_name) + '"></td>' +
          '<td><span class="ck-tok">#' + esc(r.token || 'N/A') + '</span></td>' +
          '<td><b>' + esc(r.first_name) + ' ' + esc(r.last_name) + '</b>' + (!r.is_primary ? ' <span class="tag">Family</span>' : '') + (r.notes_count ? ' <span class="tag" title="Notes">' + esc(r.notes_count) + ' note' + (+r.notes_count === 1 ? '' : 's') + '</span>' : '') + conn +
          (tagIds(r).length ? '<div>' + tagIds(r).map(function (id) { return tagChip(tagOf(id)); }).join('') + '</div>' : '') + '</td>' +
          '<td class="small mut">' + esc(r.family_rel || (r.is_primary ? 'Primary contact' : 'Relative')) + '</td>' +
          '<td class="small">' + esc(r.phone || r.email || '--') + '</td>' +
          '<td>' + id + '</td>' +
          '<td><select class="ck-sc" data-chg="screen" data-sc="' + esc(r.screening || '') + '" data-id="' + esc(r.id) + '" aria-label="Screening"' + (r.screening_by ? ' title="' + esc('By ' + r.screening_by + (r.screening_at ? ', ' + new Date(r.screening_at).toLocaleString() : '')) + '"' : '') + '>' +
          SCREEN_OPTS.map(function (o) { return '<option value="' + o[0] + '"' + ((r.screening || '') === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select></td>' +
          '<td><select class="ck-st" data-chg="status" data-st="' + esc(r.status) + '" data-id="' + esc(r.id) + '" aria-label="Status">' +
          STATUS_OPTS.map(function (o) { return '<option value="' + o[0] + '"' + (r.status === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select></td>' +
          '<td style="text-align:right"><button type="button" class="b sm" data-act="inspect" data-id="' + esc(r.id) + '">Inspect</button></td></tr>';
      }).join('') || '<tr><td colspan="9" class="ck-empty">No guests match.</td></tr>';
    });
    renderBulk(rows);
  }

  /* ---------- bulk status ---------- */
  function selectedIds() {
    // Drop ticks for people who no longer exist (deleted elsewhere).
    var live = {}; state.rows.forEach(function (r) { live[r.id] = 1; });
    return Object.keys(state.sel).filter(function (id) { return live[id]; });
  }
  function renderBulk(rows) {
    var ids = selectedIds(), all = $('admin-sel-all');
    setHidden($('admin-bulk'), !ids.length || state.tab !== 'attendees');
    $('admin-bulk-count').textContent = ids.length + ' selected';
    var shown = (rows || filteredRows()).filter(function (r) { return state.sel[r.id]; }).length;
    var total = (rows || filteredRows()).length;
    all.checked = total > 0 && shown === total;
    all.indeterminate = shown > 0 && shown < total;
  }
  function toggleSel(cb) {
    var id = cb.getAttribute('data-id');
    if (cb.checked) state.sel[id] = 1; else delete state.sel[id];
    var tr = cb.closest('tr'); if (tr) tr.classList.toggle('sel', cb.checked);
    renderBulk();
  }
  function toggleAll(cb) {
    filteredRows().forEach(function (r) { if (cb.checked) state.sel[r.id] = 1; else delete state.sel[r.id]; });
    renderAttendees();
  }
  async function bulkApply(btn) {
    var ids = selectedIds(), sel = $('admin-bulk-status'), label = sel.options[sel.selectedIndex].text;
    if (!ids.length) return;
    if (!confirm('Set ' + ids.length + ' ' + (ids.length === 1 ? 'person' : 'people') + ' to "' + label + '"?')) return;
    btn.disabled = true;
    try {
      var j = await api('POST', '/api/checkin/guests/bulk-status', { ids: ids, status: sel.value });
      state.sel = {};
      alert(j.changed + ' ' + (j.changed === 1 ? 'person' : 'people') + ' changed to "' + label + '"' + (j.changed < ids.length ? ' (' + (ids.length - j.changed) + ' already had it)' : '') + '.');
    } catch (e) { if (e.message !== 'Signed out') alert('Could not update: ' + e.message); }
    btn.disabled = false;
    await loadAll(true);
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
  function layoutSummary(l) {
    var pages = (l && l.pages) || [];
    return pages.map(function (p, n) {
      return (pages.length > 1 ? 'Page ' + (n + 1) + (p.title ? ' (' + p.title + ')' : '') + ': ' : '') + p.items.map(function (i) { return defOf(i.id).label + (i.required ? '' : ' (optional)'); }).join(', ');
    }).join(' | ');
  }
  function formOptions(sel) {
    return '<option value="">No form yet</option>' + state.forms.map(function (f) {
      return '<option value="' + esc(f.id) + '"' + (f.id === sel ? ' selected' : '') + '>' + esc(f.name + ' (' + (f.kind === 'precheck' ? 'pre-check' : 'on the day') + ')') + '</option>';
    }).join('');
  }
  function renderLinks() {
    keepScroll(function () {
      $('admin-links-list').innerHTML = (state.links.length > 1 ? '<div class="acts2" style="margin-bottom:8px"><a class="b sm" href="/api/checkin/links-qr.zip" download>' + ico('download') + 'Download all QR codes (zip)</a></div>' : '') + state.links.map(function (l) {
        var st = linkState(l), url = location.origin + '/f/' + l.slug, qr = '/api/checkin/links/' + encodeURIComponent(l.slug) + '/qr.svg';
        var tag = st === 'live' ? TAG_OK : st === 'disabled' || st === 'opens later' ? TAG_WARN : TAG_BAD;
        var has = !!l.form_id;
        return '<div class="card pad ck-link"><div class="ck-linkrow"><div class="ck-linkmain"><div class="top">' +
          '<div><b>' + esc(l.label || 'Form link') + '</b> <span class="tag ' + tag + '">' + esc(st) + '</span>' +
            (has ? '<span class="tag">' + (l.kind === 'precheck' ? 'Pre-check' : 'On the day') + '</span>' + (l.event_name ? '<span class="tag">' + esc(l.event_name) + '</span>' : '') +
              (l.submit_status === 'approved' ? '<span class="tag ' + TAG_OK + '">Auto-approves</span>' : l.submit_status === 'conditional' ? '<span class="tag ' + TAG_WARN + '">Auto-conditional</span>' : '')
              : '<span class="tag ' + TAG_WARN + '">No form assigned</span>') + '</div></div>' +
          '<label class="small" style="display:block;margin-top:6px">Form shown by this link ' +
            '<select data-chg="assign" data-slug="' + esc(l.slug) + '" aria-label="Form shown by ' + esc(l.label || 'this link') + '">' + formOptions(l.form_id) + '</select></label>' +
          (has ? (l.title ? '<div class="small" style="margin-top:4px">Page title: <b>' + esc(l.title) + '</b></div>' : '') +
            '<div class="small" style="margin-top:4px">Asks for: ' + esc(layoutSummary(l.layout)) + '</div>'
            : '<div class="small mut" style="margin-top:4px">Anyone who opens this link sees a friendly &quot;not available yet&quot; page until you pick a form.</div>') +
          '<div class="small mut" style="margin-top:4px">' + (l.opens_at ? 'Link start date ' + esc(localDT(l.opens_at)) + ' &middot; ' : '') + 'Link finish date ' + esc(localDT(l.expires_at)) + '</div>' +
          '<div class="small" style="margin-top:4px">' + esc(l.people || 0) + ' ' + (+l.people === 1 ? 'person' : 'people') + ' &middot; ' +
            '<span class="' + (+l.unscreened ? 'warn-t' : '') + '">' + esc(l.unscreened || 0) + ' not screened</span> &middot; ' +
            '<span class="' + (+l.flagged ? 'bad-t' : '') + '">' + esc(l.flagged || 0) + ' flagged</span>' +
            (+l.people ? ' &middot; <button type="button" class="ck-linkbtn" data-act="link-people" data-slug="' + esc(l.slug) + '">See people</button>' : '') + '</div>' +
          '<div class="ck-copyrow"><input type="text" readonly value="' + esc(url) + '" aria-label="Form link"><button type="button" class="b" data-act="copy" data-url="' + esc(url) + '">Copy</button></div>' +
          '<div class="acts2"><button type="button" class="b sm" data-act="link-edit" data-slug="' + esc(l.slug) + '">' + ico('edit') + 'Edit dates</button>' +
          '<a class="b sm" href="' + esc(qr) + '?download=1" download>' + ico('download') + 'QR (SVG)</a>' +
          '<button type="button" class="b sm" data-act="qr-png" data-slug="' + esc(l.slug) + '" data-label="' + esc(l.label) + '">' + ico('download') + 'QR (PNG)</button>' +
          '<button type="button" class="b sm" data-act="link-toggle" data-slug="' + esc(l.slug) + '" data-active="' + (l.active ? '1' : '0') + '">' + (l.active ? 'Disable' : 'Enable') + '</button>' +
          '<button type="button" class="b sm d" data-act="link-delete" data-slug="' + esc(l.slug) + '">Delete</button></div></div>' +
          '<img class="ck-qr" src="' + esc(qr) + '" alt="QR code for ' + esc(l.label || 'form') + '" loading="lazy"></div></div>';
      }).join('') || '<div class="card pad ck-empty" style="padding:26px 12px!important">No links yet. Create one above, even before the form is ready.</div>';
    });
  }
  function renderForms() {
    keepScroll(function () {
      $('admin-forms-list').innerHTML = state.forms.map(function (f) {
        return '<div class="card pad ck-link"><div class="ck-linkmain"><div class="top"><div><b>' + esc(f.name || 'Form') + '</b> <span class="tag">' + (f.kind === 'precheck' ? 'Pre-check' : 'On the day') + '</span>' +
          (f.event_name ? '<span class="tag">' + esc(f.event_name) + '</span>' : '') +
          (f.submit_status === 'approved' ? '<span class="tag ' + TAG_OK + '">Auto-approves</span>' : f.submit_status === 'conditional' ? '<span class="tag ' + TAG_WARN + '">Auto-conditional</span>' : '') +
          '<span class="tag ' + (+f.links ? TAG_OK : TAG_WARN) + '">' + (+f.links ? 'Used by ' + esc(f.links) + ' link' + (+f.links === 1 ? '' : 's') : 'Not on any link') + '</span></div></div>' +
          (f.title ? '<div class="small" style="margin-top:4px">Page title: <b>' + esc(f.title) + '</b></div>' : '') +
          '<div class="small" style="margin-top:4px">Asks for: ' + esc(layoutSummary(f.layout)) + '</div>' +
          '<div class="acts2"><button type="button" class="b sm" data-act="form-edit" data-id="' + esc(f.id) + '">' + ico('edit') + 'Edit</button>' +
          '<button type="button" class="b sm d" data-act="form-delete" data-id="' + esc(f.id) + '" data-links="' + esc(f.links) + '">Delete</button></div></div></div>';
      }).join('') || '<div class="card pad ck-empty" style="padding:26px 12px!important">No forms yet. Build one above, then assign it to a link.</div>';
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
  /* page builder: state.layout is the working copy */
  function renderBuilder() {
    var L = state.layout, used = {};
    L.pages.forEach(function (p) { p.items.forEach(function (i) { used[i.id] = 1; }); });
    $('lay-pages').innerHTML = L.pages.map(function (p, n) {
      var avail = state.defs.filter(function (d) { return !used[d.id] && !d.archived && !(n === 0 && UPLOADS[d.type]); });
      return '<div class="ck-page"><div class="ck-page-hd"><b>Page ' + (n + 1) + '</b>' +
        '<input type="text" data-lay="ptitle" data-p="' + n + '" maxlength="80" value="' + esc(p.title) + '" placeholder="Page heading (optional)" aria-label="Page ' + (n + 1) + ' heading">' +
        (n > 0 ? '<button type="button" class="b sm d" data-act="lay-rm-page" data-p="' + n + '">Remove page</button>' : '') + '</div>' +
        (n === 0 ? '<div class="small mut" style="margin:4px 0 6px">Page 1 checks who the person is, so first name, last name and email or phone stay here. Uploads (licence, files, family) go on page 2 or later.</div>' : '') +
        p.items.map(function (it, k) {
          var d = defOf(it.id), fixed = FIXED[it.id], fam = d.type === 'family';
          return '<div class="ck-item"><span class="nm">' + esc(d.label) + ' <span class="mut small">' + esc(TYPE_NAMES[d.type] || d.type) + (d.archived ? ', retired' : '') + '</span></span>' +
            '<label class="ck-req"><input type="checkbox" data-lay="req" data-p="' + n + '" data-k="' + k + '"' + (it.required ? ' checked' : '') + (fixed || fam ? ' disabled' : '') + '> Mandatory</label>' +
            '<button type="button" class="b sm" data-act="lay-up" data-p="' + n + '" data-k="' + k + '" aria-label="Move up"' + (k === 0 ? ' disabled' : '') + '>&uarr;</button>' +
            '<button type="button" class="b sm" data-act="lay-down" data-p="' + n + '" data-k="' + k + '" aria-label="Move down"' + (k === p.items.length - 1 ? ' disabled' : '') + '>&darr;</button>' +
            (L.pages.length > 1 && !fixed ? '<select data-lay="move" data-p="' + n + '" data-k="' + k + '" aria-label="Move to page">' + L.pages.map(function (_, m) { return '<option value="' + m + '"' + (m === n ? ' selected' : '') + (m === 0 && UPLOADS[d.type] ? ' disabled' : '') + '>Page ' + (m + 1) + '</option>'; }).join('') + '</select>' : '') +
            (fixed ? '' : '<button type="button" class="b sm d" data-act="lay-rm" data-p="' + n + '" data-k="' + k + '" aria-label="Remove ' + esc(d.label) + '">' + ico('x') + '</button>') + '</div>';
        }).join('') +
        (avail.length ? '<select data-lay="add" data-p="' + n + '" aria-label="Add a field to page ' + (n + 1) + '" style="margin-top:6px"><option value="">+ Add a field from the library...</option>' +
          avail.map(function (d) { return '<option value="' + esc(d.id) + '">' + esc(d.label + ' (' + (TYPE_NAMES[d.type] || d.type) + ')') + '</option>'; }).join('') + '</select>' : '') +
        '</div>';
    }).join('');
  }
  function layAct(act, n, k) {
    var L = state.layout, items = L.pages[n] && L.pages[n].items;
    if (act === 'lay-up' && items && k > 0) items.splice(k - 1, 0, items.splice(k, 1)[0]);
    else if (act === 'lay-down' && items && k < items.length - 1) items.splice(k + 1, 0, items.splice(k, 1)[0]);
    else if (act === 'lay-rm' && items) items.splice(k, 1);
    else if (act === 'lay-add-page') { if (L.pages.length >= 10) { $('form-err').textContent = 'A form can have up to 10 pages.'; return; } L.pages.push({ title: '', items: [] }); }
    else if (act === 'lay-rm-page' && n > 0) {
      if (items.length && !confirm('Remove page ' + (n + 1) + '? Its fields move to the page before.')) return;
      L.pages[n - 1].items = L.pages[n - 1].items.concat(n - 1 === 0 ? items.filter(function (i) { return !UPLOADS[defOf(i.id).type]; }) : items);
      if (n - 1 === 0) { var up = items.filter(function (i) { return UPLOADS[defOf(i.id).type]; }); if (up.length) { if (!L.pages[n + 1]) L.pages.push({ title: '', items: [] }); L.pages[n + 1].items = up.concat(L.pages[n + 1].items); } }
      L.pages.splice(n, 1);
    }
    $('form-err').textContent = '';
    renderBuilder();
  }
  function layChange(t) {
    var L = state.layout, n = +t.getAttribute('data-p'), k = +t.getAttribute('data-k'), what = t.getAttribute('data-lay');
    if (what === 'req') L.pages[n].items[k].required = t.checked;
    else if (what === 'move') { var it = L.pages[n].items.splice(k, 1)[0]; L.pages[+t.value].items.push(it); renderBuilder(); }
    else if (what === 'add' && t.value) { var d = defOf(t.value); L.pages[n].items.push({ id: d.id, required: d.type !== 'family' && d.type !== 'checkbox' }); renderBuilder(); }
  }
  function usePreset(p) {
    if (!state.presets[p]) return;
    var has = state.layout.pages.some(function (pg, n) { return pg.items.length > (n === 0 ? 4 : 0); });
    if (has && !confirm('Replace the pages and fields below with the ' + (p === 'full' ? 'Full' : 'Basic') + ' starting point?')) return;
    state.layout = copyLayout(state.presets[p]);
    renderBuilder();
  }
  function fillEvents() {
    var sel = $('form-event'), cur = sel.value;
    sel.innerHTML = '<option value="">No event (standard Conditions of Entry)</option>' + state.events.map(function (e) {
      return '<option value="' + esc(e.id) + '">' + esc(e.name + ' - ' + new Date(e.starts_at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })) + '</option>';
    }).join('');
    sel.value = cur;
  }
  function fillFormSelect() {
    var sel = $('link-form'); if (!sel) return;
    var cur = sel.value;
    sel.innerHTML = '<option value="">No form yet (shows &quot;not available yet&quot;)</option>' + state.forms.map(function (f) {
      return '<option value="' + esc(f.id) + '">' + esc(f.name + ' (' + (f.kind === 'precheck' ? 'pre-check' : 'on the day') + ')') + '</option>';
    }).join('');
    sel.value = state.forms.some(function (f) { return f.id === cur; }) ? cur : '';
  }
  /* form builder */
  function resetBuilder() {
    state.editForm = null;
    state.layoutTouched = false;
    $('form-builder-title').textContent = 'Create a form';
    $('form-save').innerHTML = ico('plus') + 'Create form';
    $('form-save').setAttribute('data-act', 'form-create');
    setHidden($('form-cancel'), true);
    $('form-name').value = ''; $('form-title').value = ''; $('form-kind').value = 'precheck'; $('form-event').value = ''; $('form-submit-status').value = 'pending_review';
    state.layout = copyLayout(state.presets.basic || { pages: [{ title: '', items: [{ id: 'fname', required: true }, { id: 'lname', required: true }, { id: 'email', required: true }, { id: 'phone', required: true }] }] });
    renderBuilder();
    $('form-err').textContent = '';
  }
  function editForm(id) {
    var f = state.forms.filter(function (x) { return x.id === id; })[0];
    if (!f) return;
    state.editForm = id;
    $('form-builder-title').textContent = 'Edit form: ' + (f.name || 'Form');
    $('form-save').innerHTML = 'Save changes';
    $('form-save').setAttribute('data-act', 'form-update');
    setHidden($('form-cancel'), false);
    $('form-name').value = f.name || '';
    $('form-title').value = f.title || '';
    $('form-kind').value = f.kind === 'precheck' ? 'precheck' : 'gate';
    $('form-event').value = f.event_id || '';
    $('form-submit-status').value = f.submit_status || 'pending_review';
    state.layout = copyLayout(f.layout);
    state.layoutTouched = true;
    renderBuilder();
    $('form-err').textContent = '';
    $('form-builder').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function formBody() {
    var layout = copyLayout(state.layout);
    layout.pages = layout.pages.filter(function (p, n) { return n === 0 || p.items.length; });
    return { name: $('form-name').value.trim(), title: $('form-title').value.trim(), kind: $('form-kind').value, event_id: $('form-event').value, layout: layout, submit_status: $('form-submit-status').value };
  }
  async function saveForm(create) {
    var body = formBody();
    $('form-err').textContent = '';
    try {
      if (create) await api('POST', '/api/checkin/forms', body);
      else await api('PATCH', '/api/checkin/forms/' + encodeURIComponent(state.editForm), { settings: body });
      resetBuilder();
      await Promise.all([loadForms(true), loadLinks(true)]);
    } catch (e) { if (e.message !== 'Signed out') $('form-err').textContent = 'Could not save the form: ' + e.message; }
  }
  /* link box: label, start / finish dates and (when creating) the form to show */
  function resetLinkBox() {
    state.editSlug = null;
    $('link-builder-title').textContent = 'Create a link';
    $('link-save').innerHTML = ico('plus') + 'Create link';
    $('link-save').setAttribute('data-act', 'link-create');
    setHidden($('link-cancel'), true);
    setHidden($('link-form-wrap'), false);
    $('link-label').value = ''; $('link-form').value = ''; $('link-opens').value = ''; $('link-closes').value = '';
    $('link-err').textContent = '';
  }
  function editLink(slug) {
    var l = state.links.filter(function (x) { return x.slug === slug; })[0];
    if (!l) return;
    state.editSlug = slug;
    $('link-builder-title').textContent = 'Edit link: ' + (l.label || 'Form link');
    $('link-save').innerHTML = 'Save changes';
    $('link-save').setAttribute('data-act', 'link-update');
    setHidden($('link-cancel'), false);
    setHidden($('link-form-wrap'), true); // the form is changed from the list
    $('link-label').value = l.label || '';
    $('link-opens').value = toLocalInput(utc(l.opens_at));
    $('link-closes').value = toLocalInput(utc(l.expires_at));
    $('link-err').textContent = '';
    setHidden($('link-created'), true);
    $('link-builder').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function linkBody() {
    var opens = fromLocalInput($('link-opens').value), closes = fromLocalInput($('link-closes').value);
    if (opens === 'bad' || closes === 'bad') return 'Check the link start and finish dates.';
    if (closes && Date.parse(closes) <= Date.now()) return 'The link finish date has already passed.';
    if (opens && closes && Date.parse(opens) >= Date.parse(closes)) return 'The link finish date must be after the link start date.';
    return { label: $('link-label').value.trim(), form_id: $('link-form').value, opens_at: opens || '', expires_at: closes || '' };
  }
  async function assignForm(sel) {
    try { await api('PATCH', '/api/checkin/links/' + encodeURIComponent(sel.getAttribute('data-slug')), { form_id: sel.value || null }); await Promise.all([loadLinks(true), loadForms(true)]); }
    catch (e) { if (e.message !== 'Signed out') alert(e.message); await loadLinks(true); }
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
      $('link-created-svg').setAttribute('href', '/api/checkin/links/' + encodeURIComponent(j.slug) + '/qr.svg?download=1');
      $('link-created-png').setAttribute('data-slug', j.slug);
      $('link-created-png').setAttribute('data-label', body.label || 'form');
      setHidden($('link-created'), false);
      resetLinkBox();
      await loadLinks(true);
    } catch (e) { if (e.message !== 'Signed out') $('link-err').textContent = 'Could not create link: ' + e.message; }
  }
  async function updateLink() {
    if (!state.editSlug) return;
    var body = linkBody();
    if (typeof body === 'string') { $('link-err').textContent = body; return; }
    try {
      await api('PATCH', '/api/checkin/links/' + encodeURIComponent(state.editSlug), { settings: { label: body.label, opens_at: body.opens_at, expires_at: body.expires_at } });
      resetLinkBox();
      await loadLinks(true);
    } catch (e) { if (e.message !== 'Signed out') $('link-err').textContent = 'Could not save: ' + e.message; }
  }

  /* ---------- field library (owner only) ---------- */
  async function loadFields() {
    try {
      var j = await api('GET', '/api/checkin/fields');
      state.defs = j.rows || []; state.canEdit = !!j.can_edit; state.presets = j.presets || {};
      setHidden($('admin-subtab-fields'), !state.canEdit);
      if (!state.editForm && !state.layoutTouched) resetBuilder(); else renderBuilder();
      if (state.tab === 'fields') renderFieldLib();
      if (state.tab === 'links') renderLinks();
      if (state.tab === 'forms') renderForms();
    } catch (e) { /* keeps the built-in list */ }
  }
  function renderFieldLib() {
    if (!$('fld-type').options.length) $('fld-type').innerHTML = CUSTOM_TYPES.map(function (t) { return '<option value="' + t + '">' + esc(TYPE_NAMES[t]) + '</option>'; }).join('');
    $('fld-body').innerHTML = state.defs.map(function (d) {
      return '<tr><td><b>' + esc(d.label) + '</b>' + (d.builtin ? ' <span class="tag">Built in</span>' : '') + '</td>' +
        '<td class="small">' + esc(TYPE_NAMES[d.type] || d.type) + '</td>' +
        '<td class="small mut">' + esc([d.help, d.options && d.options.length ? 'Choices: ' + d.options.join(', ') : ''].filter(Boolean).join(' | ')) + '</td>' +
        '<td>' + (d.archived ? '<span class="tag w">Retired</span>' : '<span class="tag g">In use</span>') + '</td>' +
        '<td style="text-align:right;white-space:nowrap"><button type="button" class="b sm" data-act="fld-edit" data-id="' + esc(d.id) + '">' + ico('edit') + 'Edit</button> ' +
        (KEEP_IN_LIBRARY[d.id] ? '' : '<button type="button" class="b sm' + (d.archived ? '' : ' d') + '" data-act="fld-archive" data-id="' + esc(d.id) + '" data-on="' + (d.archived ? '0' : '1') + '">' + (d.archived ? 'Restore' : 'Retire') + '</button>') + '</td></tr>';
    }).join('');
  }
  function fldReset() {
    state.fldEdit = null;
    $('fld-form-title').textContent = 'Add a field to the library';
    $('fld-save').innerHTML = ico('plus') + 'Add field';
    setHidden($('fld-cancel'), true);
    $('fld-label').value = ''; $('fld-help').value = ''; $('fld-opts').value = '';
    $('fld-type').disabled = false; $('fld-type').value = 'text';
    setHidden($('fld-opts-wrap'), true);
    $('fld-err').textContent = '';
  }
  function fldEdit(id) {
    var d = defOf(id);
    renderFieldLib();
    state.fldEdit = id;
    $('fld-form-title').textContent = 'Edit field: ' + d.label;
    $('fld-save').innerHTML = 'Save changes';
    setHidden($('fld-cancel'), false);
    $('fld-label').value = d.label; $('fld-help').value = d.help || ''; $('fld-opts').value = (d.options || []).join('\n');
    if (CUSTOM_TYPES.indexOf(d.type) < 0) $('fld-type').innerHTML += '<option value="' + esc(d.type) + '">' + esc(TYPE_NAMES[d.type] || d.type) + '</option>';
    $('fld-type').value = d.type; $('fld-type').disabled = true;
    setHidden($('fld-opts-wrap'), d.type !== 'select');
    $('fld-err').textContent = '';
    $('fld-form-title').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  async function fldSave() {
    var body = { label: $('fld-label').value.trim(), type: $('fld-type').value, help: $('fld-help').value.trim(), options: $('fld-opts').value.split('\n').map(function (x) { return x.trim(); }).filter(Boolean) };
    try {
      if (state.fldEdit) await api('PATCH', '/api/checkin/fields/' + encodeURIComponent(state.fldEdit), body);
      else await api('POST', '/api/checkin/fields', body);
      fldReset();
      await loadFields();
    } catch (e) { if (e.message !== 'Signed out') $('fld-err').textContent = e.message; }
  }
  async function fldArchive(id, on) {
    if (on && !confirm('Retire "' + defOf(id).label + '"? Admins can no longer add it to forms. Forms that already use it keep it, and answers are kept.')) return;
    try { await api('PATCH', '/api/checkin/fields/' + encodeURIComponent(id), { archived: on }); await loadFields(); }
    catch (e) { if (e.message !== 'Signed out') alert(e.message); }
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
  async function loadForms(force) {
    var j = await api('GET', '/api/checkin/forms');
    var s = JSON.stringify(j.rows);
    state.forms = j.rows || [];
    fillFormSelect();
    if (state.tab !== 'forms' && state.tab !== 'links') return;
    if (force || s !== sig.forms) {
      sig.forms = s;
      if (force || (!editing() && !isModalOpen())) { if (state.tab === 'forms') renderForms(); else renderLinks(); }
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
    if (state.tab === 'links' || state.tab === 'forms' || force) jobs.push(loadForms(force));
    if (++state.tagTick % 10 === 0) jobs.push(loadTags());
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
    ['attendees', 'movements', 'links', 'forms', 'fields', 'tags'].forEach(function (t) {
      var b = $('admin-subtab-' + t);
      b.classList.toggle('on', t === tab);
      b.setAttribute('aria-pressed', t === tab ? 'true' : 'false');
      setHidden($('admin-panel-' + t), t !== tab);
    });
    setHidden($('admin-filters'), tab !== 'attendees');
    renderBulk();
    if (tab === 'fields') renderFieldLib();
    if (tab === 'tags') { renderTagLib(); loadTags(); }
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
    $('modal-det-answers').innerHTML = (j.answers && j.answers.length) ? j.answers.map(function (a) {
      var v = a.has_file
        ? '<a href="/api/checkin/guests/' + encodeURIComponent(gid) + '/files/' + encodeURIComponent(a.field_id) + '" target="_blank" rel="noopener">' + esc(a.value || 'Open file') + '</a>'
        : esc(a.value || '--');
      return '<div class="ck-fam"><span class="mut">' + esc(a.label || a.field_id) + '</span><span style="text-align:right;word-break:break-word">' + v + '</span></div>';
    }).join('') : '<span class="small mut">No other answers</span>';
    renderNotes(j.notes);
    state.detailTags = j.tags || [];
    renderDetailTags();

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
        if (!window.CSGSheet) throw new Error('Spreadsheet reader not loaded.');
        var json = await CSGSheet.read(e.target.result);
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
    var head = ['Token', 'First', 'Last', 'Email', 'Phone', 'Status', 'Screening', 'Forms', 'Primary/Family', 'Relationship', 'Group with', 'Tags', 'Checked in', 'ID photos', 'Other answers', 'Source', 'Created'];
    var lines = [head].concat(state.rows.map(function (r) {
      return [r.token, r.first_name, r.last_name, r.email, r.phone, r.status, r.screening || 'not screened',
        String(r.forms || '').split(',').filter(Boolean).map(function (s) { return linkName[s] || 'Deleted link'; }).join('; '), r.is_primary ? 'Primary' : 'Family', r.family_rel || '',
        r.parent_id && r.parent_first != null ? r.parent_first + ' ' + r.parent_last + ' (#' + r.parent_token + ')' : '',
        tagIds(r).map(function (id) { return tagLabel(tagOf(id)); }).join('; '),
        r.checked_in ? 'Yes' : 'No', r.has_licence ? 'Front + back' : r.has_front ? 'Front only' : r.has_back ? 'Back only' : 'No', r.answers || '', r.source || '', r.created_at || ''];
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
      case 'bulk-apply': bulkApply(b); break;
      case 'bulk-clear': state.sel = {}; renderAttendees(); break;
      case 'bulk-tag': bulkTag(b, d.mode); break;
      case 'tag-add-one': tagOne($('modal-tag-add').value, 'add'); break;
      case 'tag-rm-one': tagOne(d.tag, 'remove'); break;
      case 'tag-save': tagSave(); break;
      case 'tag-cancel': tagReset(); break;
      case 'tag-edit': tagEdit(d.id); break;
      case 'tag-del': tagDelete(d.id); break;
      case 'tag-people':
        $('admin-filter-tag').value = d.id; $('admin-filter-form').value = 'all'; $('admin-filter-screen').value = 'all'; $('admin-filter-status').value = 'all';
        switchTab('attendees');
        break;
      case 'close-modal': closeDetails(); break;
      case 'toggle-voucher': setHidden($('modal-det-vouch-expansion'), !$('modal-det-vouch-expansion').hidden); break;
      case 'delete-guest': deleteGuest(); break;
      case 'add-note': addNote(); break;
      case 'del-note': delNote(d.note); break;
      case 'zoom': zoom(d.src); break;
      case 'copy': copyText(d.url, b); break;
      case 'lay-up': case 'lay-down': case 'lay-rm': case 'lay-add-page': case 'lay-rm-page': state.layoutTouched = true; layAct(d.act, +d.p, +d.k); break;
      case 'lay-preset': state.layoutTouched = true; usePreset(d.p); break;
      case 'fld-save': fldSave(); break;
      case 'fld-cancel': fldReset(); break;
      case 'fld-edit': fldEdit(d.id); break;
      case 'fld-archive': fldArchive(d.id, d.on === '1'); break;
      case 'link-create': createLink(); break;
      case 'link-update': updateLink(); break;
      case 'link-cancel': resetLinkBox(); break;
      case 'form-create': saveForm(true); break;
      case 'form-update': saveForm(false); break;
      case 'form-cancel': resetBuilder(); break;
      case 'form-edit': editForm(d.id); break;
      case 'form-delete':
        if (!confirm(+d.links ? 'Delete this form? The ' + d.links + ' link' + (+d.links === 1 ? '' : 's') + ' using it keep working as links but show "not available yet" until you assign another form.' : 'Delete this form?')) break;
        try { await api('DELETE', '/api/checkin/forms/' + encodeURIComponent(d.id)); await Promise.all([loadForms(true), loadLinks(true)]); }
        catch (err) { if (err.message !== 'Signed out') alert(err.message); }
        break;
      case 'link-edit': editLink(d.slug); break;
      case 'qr-png': qrPng(d.slug, d.label); break;
      case 'link-people':
 $('admin-filter-tag').value = 'all';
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
    if (t.getAttribute && t.getAttribute('data-chg') === 'sel') toggleSel(t);
    else if (t.id === 'admin-sel-all') toggleAll(t);
    else if (t.getAttribute && t.getAttribute('data-chg') === 'status') changeStatus(t);
    else if (t.getAttribute && t.getAttribute('data-chg') === 'screen') changeScreening(t);
    else if (t.id === 'admin-filter-status' || t.id === 'admin-filter-screen' || t.id === 'admin-filter-form' || t.id === 'admin-filter-tag') renderAttendees();
    else if (t.getAttribute && t.getAttribute('data-chg') === 'assign') assignForm(t);
    else if (t.getAttribute && t.getAttribute('data-lay')) { state.layoutTouched = true; layChange(t); }
    else if (t.id === 'fld-type') setHidden($('fld-opts-wrap'), t.value !== 'select');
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
    state = { rows: [], movements: [], links: [], forms: [], events: [], tab: 'attendees', editSlug: null, editForm: null, linkTick: 0, defs: [], canEdit: false, presets: {}, layout: { pages: [{ title: '', items: [] }] }, layoutTouched: false, fldEdit: null, sel: {}, tagTick: 0, tags: [], canTag: false, tagEdit: null, detailTags: [] };
    sig = { rows: '', movements: '', links: '', forms: '', tags: '' };
    detailId = null; detailSeq = 0; polling = false;
    root.innerHTML = TEMPLATE;
    listen(root, 'click', onClick);
    listen(root, 'change', onChange);
    listen($('admin-search-input'), 'input', renderAttendees);
    listen(root, 'input', function (e) { var t = e.target; if (t.getAttribute && t.getAttribute('data-lay') === 'ptitle' && state.layout.pages[+t.getAttribute('data-p')]) state.layout.pages[+t.getAttribute('data-p')].title = t.value; });
    listen($('mv-search'), 'input', function () { mvChanged(false); });
    ['mv-action', 'mv-from', 'mv-to'].forEach(function (id) { listen($(id), 'change', function () { mvChanged(true); }); });
    listen($('mv-clear'), 'click', function () { $('mv-search').value = ''; $('mv-action').value = ''; $('mv-from').value = ''; $('mv-to').value = ''; mvChanged(true); });
    listen($('modal-guest-details'), 'click', onBackdrop);
    listen($('photo-zoom'), 'click', function () { setHidden($('photo-zoom'), true); });
    listen(document, 'keydown', onKey);
    timer = setInterval(poll, 3000);
    resetBuilder();
    resetLinkBox();
    loadFields();
    loadTags();
    loadEvents();
    loadAll(true).catch(function (e) {
      if (e.message !== 'Signed out' && $('admin-table-body')) $('admin-table-body').innerHTML = '<tr><td colspan="9" class="ck-empty bad-t">' + esc(e.message) + '</td></tr>';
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
