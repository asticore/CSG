(function () {
  'use strict';
  var root = null, timer = null, bound = [];
  var $ = function (id) { return root ? root.querySelector('#' + id) : null; };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var icons = function () { if (window.lucide) window.lucide.createIcons(); };
  var PAGE = '/checkin';
  var TEMPLATE = `<div class="ck"><div class="bg-slate-950 text-slate-100 rounded-2xl p-2 sm:p-4 font-sans antialiased"><div class="w-full max-w-7xl mx-auto space-y-3">

    <div class="bg-slate-900 p-3.5 rounded-2xl border border-slate-800 flex flex-wrap items-center justify-between gap-3">
      <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2 class="text-base font-bold text-white">Admin Control Console</h2>
        <span class="px-2 py-0.5 bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 rounded text-[10px] font-bold">
          Live Polling Active (3s)
        </span>
        <span class="px-2 py-0.5 bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 rounded text-[10px] font-bold">
          100% Unique Alphanumeric Tokens
        </span>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <button type="button" data-act="import" class="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold rounded-lg shadow transition flex items-center space-x-1.5 cursor-pointer">
          <i data-lucide="upload" class="w-3.5 h-3.5"></i>
          <span>Import CSV / XLSX</span>
        </button>
        <input type="file" id="admin-file-input" accept=".csv, .xlsx, .xls" class="hidden">

        <button type="button" data-act="export" class="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold rounded-lg border border-slate-700 transition flex items-center space-x-1.5">
          <i data-lucide="download" class="w-3.5 h-3.5"></i>
          <span>Export CSV</span>
        </button>

        <button type="button" data-act="refresh" class="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold rounded-lg border border-slate-700 transition flex items-center space-x-1.5">
          <i data-lucide="refresh-cw" class="w-3.5 h-3.5"></i>
          <span>Refresh Now</span>
        </button>
      </div>
    </div>

    <div id="admin-filters" class="flex flex-wrap items-center justify-between gap-2 bg-slate-900/50 p-2.5 rounded-xl border border-slate-800">
      <div class="flex items-center space-x-2">
        <select id="admin-filter-status" aria-label="Filter by status" class="bg-slate-950 border border-slate-800 text-xs rounded-lg px-2.5 py-1.5 text-slate-300 focus:outline-none focus:border-indigo-500">
          <option value="all">All Statuses</option>
          <option value="approved">Approved / Safe</option>
          <option value="conditional">Conditional</option>
          <option value="rejected">Flagged / Denied</option>
          <option value="pending_review">Pending Review</option>
        </select>
      </div>

      <div class="relative w-full sm:w-64">
        <input type="text" id="admin-search-input" aria-label="Search guests" placeholder="Search name, email, phone, token..." autocomplete="off" class="w-full bg-slate-950 border border-slate-800 rounded-lg pl-8 pr-3 py-1.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-indigo-500">
        <i data-lucide="search" class="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2.5"></i>
      </div>
    </div>

    <div class="flex flex-wrap items-center gap-2 border-b border-slate-800 pb-2">
      <button type="button" id="admin-subtab-roster" data-act="subtab" data-tab="roster" class="px-3 py-1 bg-indigo-600 text-white text-xs font-bold rounded-lg shadow transition">
        Member Database Roster
      </button>
      <button type="button" id="admin-subtab-movements" data-act="subtab" data-tab="movements" class="px-3 py-1 bg-slate-800 text-slate-400 hover:text-white text-xs font-bold rounded-lg transition">
        Gate Movements Log
      </button>
      <button type="button" id="admin-subtab-links" data-act="subtab" data-tab="links" class="px-3 py-1 bg-slate-800 text-slate-400 hover:text-white text-xs font-bold rounded-lg transition">
        Form Links
      </button>
    </div>

    <div id="admin-panel-roster" class="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-xl">
      <div class="overflow-x-auto">
        <table class="w-full text-left text-xs text-slate-300">
          <thead class="bg-slate-950 text-slate-400 font-semibold border-b border-slate-800 text-[11px] uppercase tracking-wider">
            <tr>
              <th class="p-3">Token Code</th>
              <th class="p-3">Full Name</th>
              <th class="p-3">Relationship / Group</th>
              <th class="p-3">Contact</th>
              <th class="p-3">ID Upload</th>
              <th class="p-3">Status</th>
              <th class="p-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody id="admin-table-body" class="divide-y divide-slate-800/60 font-medium"></tbody>
        </table>
      </div>
    </div>

    <div id="admin-panel-movements" class="hidden bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-xl">
      <div class="p-3 bg-slate-950 border-b border-slate-800 flex items-center justify-between">
        <h3 class="text-xs font-bold text-white">Live Gate Movement History</h3>
        <span class="text-[10px] text-slate-400">Recorded entry/exit actions</span>
      </div>
      <div id="admin-movements-scroll" class="overflow-auto max-h-[500px]">
        <table class="w-full text-left text-xs text-slate-300">
          <thead class="bg-slate-950 text-slate-400 font-semibold border-b border-slate-800 text-[11px] uppercase tracking-wider sticky top-0">
            <tr>
              <th class="p-3">Timestamp</th>
              <th class="p-3">Token</th>
              <th class="p-3">Guest Name</th>
              <th class="p-3">Action</th>
              <th class="p-3">Status Result</th>
              <th class="p-3">Operator</th>
            </tr>
          </thead>
          <tbody id="admin-movements-table-body" class="divide-y divide-slate-800/60 font-mono text-[11px]"></tbody>
        </table>
      </div>
    </div>

    <div id="admin-panel-links" class="hidden space-y-3">
      <div class="bg-slate-900 border border-slate-800 rounded-2xl shadow-xl p-3.5 space-y-3">
        <div>
          <h3 class="text-xs font-bold text-white">Create a guest form link</h3>
          <p class="text-[10px] text-slate-400">Share the link with guests. It stops working after the chosen time, or when you disable it.</p>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-[1fr_auto_auto] gap-2">
          <input type="text" id="link-label" maxlength="80" placeholder="Label (e.g. Email invite, WhatsApp)" aria-label="Link label" class="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-indigo-500">
          <select id="link-hours" aria-label="Valid for" class="bg-slate-950 border border-slate-800 text-xs rounded-lg px-2.5 py-1.5 text-slate-300 focus:outline-none focus:border-indigo-500">
            <option value="24">Valid for 24 hours</option>
            <option value="72">Valid for 3 days</option>
            <option value="168">Valid for 7 days</option>
            <option value="336">Valid for 14 days</option>
            <option value="720">Valid for 30 days</option>
          </select>
          <button type="button" data-act="link-create" class="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold rounded-lg shadow transition flex items-center justify-center space-x-1.5">
            <i data-lucide="plus" class="w-3.5 h-3.5"></i>
            <span>Create Link</span>
          </button>
        </div>
        <div id="link-created" class="hidden bg-slate-950 p-2.5 rounded-xl border border-emerald-800/60 space-y-1.5">
          <span class="text-[10px] uppercase font-bold text-emerald-400 block">New link created</span>
          <div class="flex items-center gap-2">
            <input type="text" id="link-created-url" readonly aria-label="New link URL" class="flex-1 min-w-0 bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1.5 text-[11px] font-mono text-slate-200 focus:outline-none">
            <button type="button" id="link-created-copy" data-act="copy" data-url="" class="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold rounded-lg border border-slate-700 transition flex-none">Copy</button>
          </div>
        </div>
      </div>

      <div id="admin-links-list" class="space-y-2"></div>
    </div>

  </div><div id="modal-guest-details" role="dialog" aria-modal="true" aria-label="Guest details" class="hidden fixed inset-0 z-[2000] bg-slate-950/80 backdrop-blur-sm flex items-start sm:items-center justify-center p-4">
    <div class="bg-slate-900 border border-slate-800 rounded-2xl max-w-lg w-full p-4 space-y-3 shadow-2xl max-h-[90dvh] overflow-y-auto">
      <div class="flex items-center justify-between border-b border-slate-800 pb-2">
        <div>
          <h3 id="modal-det-name" class="text-sm font-bold text-white">Guest Details</h3>
          <span id="modal-det-token" class="text-xs font-mono text-indigo-400 font-bold">#--</span>
        </div>
        <button type="button" data-act="close-modal" aria-label="Close" class="text-slate-400 hover:text-white p-1">
          <i data-lucide="x" class="w-4 h-4"></i>
        </button>
      </div>

      <div class="grid grid-cols-2 gap-2 text-xs">
        <div class="bg-slate-950 p-2.5 rounded-lg border border-slate-800 min-w-0">
          <span class="text-slate-500 text-[10px] uppercase font-bold block">Email</span>
          <span id="modal-det-email" class="text-slate-200 font-mono text-[11px] break-all">--</span>
        </div>
        <div class="bg-slate-950 p-2.5 rounded-lg border border-slate-800 min-w-0">
          <span class="text-slate-500 text-[10px] uppercase font-bold block">Phone</span>
          <span id="modal-det-phone" class="text-slate-200 font-mono text-[11px]">--</span>
        </div>
        <div class="bg-slate-950 p-2.5 rounded-lg border border-slate-800 min-w-0">
          <span class="text-slate-500 text-[10px] uppercase font-bold block">Residence</span>
          <span id="modal-det-residence" class="text-slate-200 break-words">--</span>
        </div>
        <div class="bg-slate-950 p-2.5 rounded-lg border border-slate-800 min-w-0">
          <span class="text-slate-500 text-[10px] uppercase font-bold block">Social Media</span>
          <span id="modal-det-social" class="text-slate-200 break-words">--</span>
        </div>
        <div class="bg-slate-950 p-2.5 rounded-lg border border-slate-800 col-span-2 min-w-0">
          <span class="text-slate-500 text-[10px] uppercase font-bold block">Community</span>
          <span id="modal-det-community" class="text-slate-200 break-words">--</span>
        </div>
      </div>

      <div class="space-y-2 bg-slate-950/80 p-3 rounded-xl border border-slate-800">
        <div>
          <span class="text-[10px] uppercase font-bold tracking-wider text-amber-400 block mb-1">Community Voucher / Verifier</span>
          <div id="modal-det-vouch-box" class="bg-slate-900 p-2.5 rounded-lg border border-slate-800 space-y-2">
            <div class="flex items-center justify-between gap-2">
              <div class="min-w-0">
                <span id="modal-det-verifiers" class="text-slate-200 font-medium block text-xs">--</span>
                <span id="modal-det-verifiers-phone" class="text-[10px] text-slate-400 font-mono block">--</span>
              </div>
              <div id="modal-det-vouch-action" class="flex-none"></div>
            </div>

            <div id="modal-det-vouch-expansion" class="hidden pt-2 border-t border-slate-800 space-y-1.5">
              <div class="flex items-center justify-between text-[10px] bg-slate-950 p-2 rounded border border-amber-500/30">
                <span class="text-slate-300 font-bold">Voucher Status:</span>
                <span id="vouch-exp-status" class="px-2 py-0.5 rounded text-[9px] font-bold">--</span>
              </div>
              <div class="grid grid-cols-2 gap-2 text-[10px] text-slate-300 bg-slate-950 p-2 rounded border border-slate-800">
                <div>
                  <span class="text-slate-500 block">Direct Call:</span>
                  <a id="vouch-exp-call" href="#" class="text-indigo-400 font-mono font-bold hover:underline">--</a>
                </div>
                <div>
                  <span class="text-slate-500 block">Name:</span>
                  <span id="vouch-exp-name" class="text-slate-200 font-medium">--</span>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div class="border-t border-slate-800/80 pt-2">
          <span class="text-[10px] uppercase font-bold tracking-wider text-indigo-400 block mb-1">Group &amp; Accompanying Details</span>
          <div id="modal-det-family" class="text-slate-300 space-y-1"></div>
          <p id="modal-det-accompanying" class="text-slate-400 text-[10px] mt-1 italic">--</p>
        </div>
      </div>

      <div class="bg-slate-950 p-3 rounded-xl border border-slate-800">
        <span class="text-[10px] uppercase font-bold text-slate-400 block mb-1.5">Driver's License Photo</span>
        <div id="modal-det-licence" class="bg-slate-900 border border-slate-800 rounded-lg p-2 flex items-center justify-center text-center min-h-[6rem]"></div>
      </div>

      <div class="pt-1 flex justify-end">
        <button type="button" id="modal-delete-btn" data-act="delete-guest" class="px-3 py-1.5 bg-rose-950 hover:bg-rose-900 text-rose-300 border border-rose-800 rounded-lg text-xs font-bold transition flex items-center space-x-1.5">
          <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
          <span>Delete guest</span>
        </button>
      </div>
    </div>
  </div></div></div>`;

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
  var BADGE_OK = 'bg-emerald-950 text-emerald-300 border border-emerald-800';
  var BADGE_WARN = 'bg-amber-950 text-amber-300 border border-amber-800';
  var BADGE_BAD = 'bg-rose-950 text-rose-300 border border-rose-800';
  var STATUS_OPTS = [['approved', '✓ Safe / Approved'], ['conditional', '? Conditional'], ['rejected', '✕ Flagged / Denied'], ['pending_review', '⏱ Pending Review']];
  function actionBadge(a) { return a === 'CHECK IN' ? BADGE_OK : a === 'DENIED' ? BADGE_BAD : BADGE_WARN; }
  function utc(ts) { var d = new Date(String(ts || '').replace(' ', 'T') + 'Z'); return isNaN(d) ? null : d; }
  function localDT(ts) { var d = utc(ts); return d ? d.toLocaleString() : String(ts || ''); }
  function isModalOpen() { return !$('modal-guest-details').classList.contains('hidden'); }
  function editing() {
    var a = document.activeElement;
    if (!a || !a.matches || !a.matches('select, input, textarea')) return false;
    return !!(a.closest('#admin-table-body') || a.closest('#admin-panel-links') || a.closest('#admin-movements-table-body'));
  }
  function keepScroll(fn) {
    var y = window.scrollY, box = $('admin-movements-scroll'), t = box ? box.scrollTop : 0, xs = document.querySelector('#admin-panel-roster .overflow-x-auto'), l = xs ? xs.scrollLeft : 0;
    fn();
    if (box) box.scrollTop = t;
    if (xs) xs.scrollLeft = l;
    window.scrollTo(window.scrollX, y);
  }

  /* ---------- roster ---------- */
  function filteredRows() {
    var f = $('admin-filter-status').value, q = $('admin-search-input').value.toLowerCase().trim().replace(/^#/, '');
    return state.rows.filter(function (r) {
      if (f !== 'all' && r.status !== f) return false;
      return (r.first_name + ' ' + r.last_name + ' ' + (r.email || '') + ' ' + (r.phone || '') + ' ' + (r.token || '')).toLowerCase().indexOf(q) >= 0;
    });
  }
  function renderRoster() {
    var rows = filteredRows();
    keepScroll(function () {
      $('admin-table-body').innerHTML = rows.map(function (r) {
        var conn = (!r.is_primary && r.parent_id && r.parent_first != null)
          ? '<div class="text-[10px] text-indigo-400 font-mono mt-0.5">Group with: ' + esc(r.parent_first) + ' ' + esc(r.parent_last) + ' (#' + esc(r.parent_token) + ')</div>' : '';
        var id = r.has_licence
          ? '<span class="text-emerald-400 font-bold text-[10px] flex items-center space-x-1"><i data-lucide="shield-check" class="w-3.5 h-3.5"></i><span>Attached</span></span>'
          : '<span class="text-rose-400 font-bold text-[10px] flex items-center space-x-1"><i data-lucide="shield-alert" class="w-3.5 h-3.5"></i><span>Missing</span></span>';
        return '<tr class="hover:bg-slate-900/50 transition">' +
          '<td class="p-3 font-mono font-bold text-indigo-400">#' + esc(r.token || 'N/A') + '</td>' +
          '<td class="p-3 font-semibold text-white">' + esc(r.first_name) + ' ' + esc(r.last_name) +
          (!r.is_primary ? ' <span class="ml-1 text-[9px] px-1.5 py-0.5 bg-indigo-950 border border-indigo-800 text-indigo-300 rounded font-bold">Family</span>' : '') + conn + '</td>' +
          '<td class="p-3 text-slate-400 text-[11px]">' + esc(r.family_rel || (r.is_primary ? 'Primary Contact' : 'Relative')) + '</td>' +
          '<td class="p-3 font-mono text-[11px] text-slate-400">' + esc(r.phone || r.email || '--') + '</td>' +
          '<td class="p-3">' + id + '</td>' +
          '<td class="p-3"><select data-chg="status" data-id="' + esc(r.id) + '" aria-label="Status" class="bg-slate-950 border border-slate-800 rounded px-2 py-1 text-[11px] font-bold text-white focus:outline-none">' +
          STATUS_OPTS.map(function (o) { return '<option value="' + o[0] + '"' + (r.status === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select></td>' +
          '<td class="p-3 text-right"><button type="button" data-act="inspect" data-id="' + esc(r.id) + '" class="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded text-xs font-semibold transition">Inspect</button></td></tr>';
      }).join('') || '<tr><td colspan="7" class="p-6 text-center text-slate-500">No guests match.</td></tr>';
      icons();
    });
  }

  async function changeStatus(sel) {
    var id = sel.getAttribute('data-id'), status = sel.value;
    var linked = state.rows.filter(function (r) { return r.parent_id === id; }).length;
    var fam = false;
    if (linked > 0) fam = confirm('Also apply to ' + linked + ' linked family member' + (linked === 1 ? '' : 's') + '?');
    sel.blur();
    try { await api('PATCH', '/api/checkin/guests/' + encodeURIComponent(id), { status: status, family: fam }); }
    catch (e) { if (e.message !== 'Signed out') alert('Could not update status: ' + e.message); }
    await loadAll(true);
  }

  /* ---------- movements ---------- */
  function renderMovements() {
    keepScroll(function () {
      $('admin-movements-table-body').innerHTML = state.movements.map(function (m) {
        return '<tr class="hover:bg-slate-900/50">' +
          '<td class="p-3 text-slate-400">' + esc(localDT(m.timestamp)) + '</td>' +
          '<td class="p-3 font-bold text-indigo-400">#' + esc(m.token) + '</td>' +
          '<td class="p-3 text-white font-sans">' + esc(m.guest_name) + '</td>' +
          '<td class="p-3"><span class="px-2 py-0.5 rounded text-[10px] font-bold ' + actionBadge(m.action) + '">' + esc(m.action) + '</span></td>' +
          '<td class="p-3 text-slate-400 font-sans">' + esc(m.status_at_time) + '</td>' +
          '<td class="p-3 text-slate-400 font-sans">' + esc(m.operator_name || '--') + '</td></tr>';
      }).join('') || '<tr><td colspan="6" class="p-6 text-center text-slate-500 font-sans">No gate movements yet.</td></tr>';
    });
  }

  /* ---------- links ---------- */
  function linkState(l) { return !l.active ? 'disabled' : l.live ? 'live' : 'expired'; }
  function renderLinks() {
    keepScroll(function () {
      $('admin-links-list').innerHTML = state.links.map(function (l) {
        var st = linkState(l), url = location.origin + '/f/' + l.slug;
        var badge = st === 'live' ? BADGE_OK : st === 'disabled' ? BADGE_WARN : BADGE_BAD;
        return '<div class="bg-slate-900 border border-slate-800 rounded-2xl p-3 space-y-2">' +
          '<div class="flex flex-wrap items-center justify-between gap-2">' +
          '<div class="flex flex-wrap items-center gap-2 min-w-0"><span class="text-xs font-bold text-white break-words">' + esc(l.label || 'Guest form') + '</span>' +
          '<span class="px-2 py-0.5 rounded text-[10px] font-bold uppercase ' + badge + '">' + esc(st) + '</span></div>' +
          '<div class="text-[10px] text-slate-400">Expires ' + esc(localDT(l.expires_at)) + ' &middot; ' + esc(l.submissions || 0) + ' submission' + (+l.submissions === 1 ? '' : 's') + '</div></div>' +
          '<div class="flex items-center gap-2"><input type="text" readonly value="' + esc(url) + '" aria-label="Form link" class="flex-1 min-w-0 bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-[11px] font-mono text-slate-200 focus:outline-none focus:border-indigo-500">' +
          '<button type="button" data-act="copy" data-url="' + esc(url) + '" class="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold rounded-lg border border-slate-700 transition flex-none">Copy</button></div>' +
          '<div class="flex flex-wrap items-center gap-2">' +
          '<button type="button" data-act="link-toggle" data-slug="' + esc(l.slug) + '" data-active="' + (l.active ? '1' : '0') + '" class="px-3 py-1 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold rounded-lg border border-slate-700 transition">' + (l.active ? 'Disable' : 'Enable') + '</button>' +
          '<button type="button" data-act="link-delete" data-slug="' + esc(l.slug) + '" class="px-3 py-1 bg-rose-950 hover:bg-rose-900 text-rose-300 border border-rose-800 rounded-lg text-xs font-bold transition">Delete</button></div></div>';
      }).join('') || '<div class="bg-slate-900 border border-slate-800 rounded-2xl p-6 text-center text-xs text-slate-500">No form links yet. Create one above to start collecting guests.</div>';
    });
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
    try {
      var j = await api('POST', '/api/checkin/links', { label: $('link-label').value.trim(), hours: +$('link-hours').value });
      var url = j.url || (location.origin + '/f/' + j.slug);
      $('link-created-url').value = url;
      $('link-created-copy').setAttribute('data-url', url);
      $('link-created').classList.remove('hidden');
      $('link-label').value = '';
      await loadLinks(true);
    } catch (e) { if (e.message !== 'Signed out') alert('Could not create link: ' + e.message); }
  }

  /* ---------- data loading + polling ---------- */
  async function loadRows(force) {
    var j = await api('GET', '/api/checkin/guests');
    var s = JSON.stringify(j.rows);
    state.rows = j.rows || [];
    if (force || s !== sig.rows) {
      if (force || (!editing() && !isModalOpen())) { sig.rows = s; renderRoster(); }
    }
  }
  async function loadMovements(force) {
    var j = await api('GET', '/api/checkin/movements');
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
    if (force || s !== sig.links) {
      if (force || (!editing() && !isModalOpen())) { sig.links = s; renderLinks(); }
    }
  }
  async function loadAll(force) {
    var jobs = [loadRows(force)];
    if (state.tab === 'movements') jobs.push(loadMovements(force));
    if (state.tab === 'links') jobs.push(loadLinks(force));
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
    ['roster', 'movements', 'links'].forEach(function (t) {
      $('admin-subtab-' + t).className = t === tab ? 'px-3 py-1 bg-indigo-600 text-white text-xs font-bold rounded-lg shadow transition' : 'px-3 py-1 bg-slate-800 text-slate-400 hover:text-white text-xs font-bold rounded-lg transition';
      $('admin-panel-' + t).classList.toggle('hidden', t !== tab);
    });
    $('admin-filters').classList.toggle('hidden', tab !== 'roster');
    loadAll(true).catch(function () {});
  }

  /* ---------- guest details modal ---------- */
  function statusBadgeClass(st) { return st === 'approved' ? BADGE_OK : st === 'rejected' ? BADGE_BAD : BADGE_WARN; }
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

    var vname = j.voucher_name || '', v = j.voucher, action = $('modal-det-vouch-action');
    $('modal-det-verifiers').textContent = vname || 'None specified';
    $('modal-det-vouch-expansion').classList.add('hidden');
    if (v) {
      $('modal-det-verifiers-phone').textContent = 'Phone: ' + (v.phone || 'N/A');
      action.innerHTML = '<button type="button" data-act="toggle-voucher" class="px-2.5 py-1 bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40 rounded-lg text-[10px] font-bold transition flex items-center space-x-1 cursor-pointer"><i data-lucide="chevron-down" class="w-3.5 h-3.5"></i><span>Expand Voucher Details</span></button>';
      var vs = $('vouch-exp-status');
      vs.textContent = String(v.status || '').toUpperCase().replace('_', ' ');
      vs.className = 'px-2 py-0.5 rounded text-[9px] font-bold ' + statusBadgeClass(v.status);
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
      return '<div class="flex items-center justify-between text-[11px] bg-slate-900 p-1.5 rounded border border-slate-800"><span>' + esc(f.first_name) + ' ' + esc(f.last_name) + ' (' + esc(f.family_rel || 'Relative') + ')</span> <span class="font-mono text-emerald-400 font-bold">#' + esc(f.token) + '</span></div>';
    }).join('') : '<span class="text-slate-500 text-[11px]">No family members attached</span>';

    var lic = $('modal-det-licence');
    if (g.has_licence) {
      var src = '/api/checkin/guests/' + encodeURIComponent(g.id || id) + '/licence';
      lic.innerHTML = '<a href="' + esc(src) + '" target="_blank" rel="noopener" class="block w-full"><img src="' + esc(src) + '" alt="Driver\'s licence photo" class="max-h-80 w-full object-contain rounded"></a>';
      var img = lic.querySelector('img');
      img.addEventListener('error', function () { lic.innerHTML = '<span class="text-xs text-rose-400">Could not load the ID photo.</span>'; });
    } else {
      lic.innerHTML = '<div class="space-y-1 p-2"><i data-lucide="image" class="w-8 h-8 text-slate-500 mx-auto"></i><span class="text-xs text-slate-300 block font-medium">No ID photo uploaded</span></div>';
    }

    $('modal-guest-details').classList.remove('hidden');
    document.body.style.overflow = 'hidden';
    icons();
  }
  function closeDetails() {
    detailSeq++;
    detailId = null;
    $('modal-guest-details').classList.add('hidden');
    $('modal-det-licence').innerHTML = '';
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
    var head = ['Token', 'First', 'Last', 'Email', 'Phone', 'Status', 'Primary/Family', 'Relationship', 'Group with', 'Checked in', 'ID photo', 'Source', 'Created'];
    var lines = [head].concat(state.rows.map(function (r) {
      return [r.token, r.first_name, r.last_name, r.email, r.phone, r.status, r.is_primary ? 'Primary' : 'Family', r.family_rel || '',
        r.parent_id && r.parent_first != null ? r.parent_first + ' ' + r.parent_last + ' (#' + r.parent_token + ')' : '',
        r.checked_in ? 'Yes' : 'No', r.has_licence ? 'Yes' : 'No', r.source || '', r.created_at || ''];
    })).map(function (row) { return row.map(csvCell).join(','); });
    var blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'checkin-roster-' + new Date().toISOString().slice(0, 10) + '.csv';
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
      case 'toggle-voucher': $('modal-det-vouch-expansion').classList.toggle('hidden'); break;
      case 'delete-guest': deleteGuest(); break;
      case 'copy': copyText(d.url, b); break;
      case 'link-create': createLink(); break;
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
    else if (t.id === 'admin-filter-status') renderRoster();
    else if (t.id === 'admin-file-input') handleImport(t);
  }
  function onKey(e) { if (e.key === 'Escape' && root && isModalOpen()) closeDetails(); }
  function onBackdrop(e) { if (e.target === e.currentTarget) closeDetails(); }
  function listen(target, type, fn) { target.addEventListener(type, fn); bound.push([target, type, fn]); }

  function mount(el) {
    if (root) unmount();
    root = el;
    state = { rows: [], movements: [], links: [], tab: 'roster' };
    sig = { rows: '', movements: '', links: '' };
    detailId = null; detailSeq = 0; polling = false;
    root.innerHTML = TEMPLATE;
    listen(root, 'click', onClick);
    listen(root, 'change', onChange);
    listen($('admin-search-input'), 'input', renderRoster);
    listen($('modal-guest-details'), 'click', onBackdrop);
    listen(document, 'keydown', onKey);
    icons();
    timer = setInterval(poll, 3000);
    loadAll(true).catch(function (e) {
      if (e.message !== 'Signed out' && $('admin-table-body')) $('admin-table-body').innerHTML = '<tr><td colspan="7" class="p-6 text-center text-rose-400">' + esc(e.message) + '</td></tr>';
    });
  }
  function unmount() {
    clearInterval(timer); timer = null;
    bound.forEach(function (x) { x[0].removeEventListener(x[1], x[2]); });
    bound = [];
    document.body.style.overflow = '';
    if (root) root.innerHTML = '';
    root = null;
  }
  window.CSGCheckinAdmin = { mount: mount, unmount: unmount };
})();
