'use strict';
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var icons = function () { if (window.lucide) window.lucide.createIcons(); };
  var PAGE = '/checkin';

  var state = { rows: [], movements: [], links: [], tab: 'roster' };
  var sig = { rows: '', movements: '', links: '' };
  var detailId = null, detailSeq = 0, polling = false;

  async function api(method, url, body) {
    var r = await fetch(url, { method: method, credentials: 'same-origin', headers: body !== undefined ? { 'content-type': 'application/json' } : undefined, body: body !== undefined ? JSON.stringify(body) : undefined });
    if (r.status === 401) { location.replace('/login?next=' + PAGE); throw new Error('Signed out'); }
    var j = await r.json().catch(function () { return {}; });
    if (!r.ok) throw new Error(j.error || 'Request failed (' + r.status + ')');
    return j;
  }

  /* ---------- header ---------- */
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
    if (polling || document.hidden) return;
    polling = true;
    try { await loadAll(false); } catch (e) { /* transient: keep what we have */ }
    polling = false;
  }
  setInterval(poll, 3000);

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
  document.addEventListener('click', async function (e) {
    var b = e.target.closest('[data-act]');
    if (!b) return;
    var d = b.dataset;
    switch (d.act) {
      case 'signout': signOut(); break;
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
  });
  document.addEventListener('change', function (e) {
    var t = e.target;
    if (t.getAttribute && t.getAttribute('data-chg') === 'status') changeStatus(t);
    else if (t.id === 'admin-filter-status') renderRoster();
    else if (t.id === 'admin-file-input') handleImport(t);
  });
  $('admin-search-input').addEventListener('input', renderRoster);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && isModalOpen()) closeDetails(); });
  $('modal-guest-details').addEventListener('click', function (e) { if (e.target === e.currentTarget) closeDetails(); });

  /* ---------- init ---------- */
  icons();
  api('GET', '/api/session').then(renderNav).catch(function () {});
  loadAll(true).catch(function (e) {
    if (e.message !== 'Signed out') $('admin-table-body').innerHTML = '<tr><td colspan="7" class="p-6 text-center text-rose-400">' + esc(e.message) + '</td></tr>';
  });
})();
