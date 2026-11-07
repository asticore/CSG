'use strict';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const root = $('#root');
let data = null, canGate = false;

function toast(t) { const e = $('#toast'); e.textContent = t; e.style.display = 'block'; clearTimeout(toast.t); toast.t = setTimeout(() => e.style.display = 'none', 2600); }
async function api(method, url, body) {
  const r = await fetch(url, { method, credentials: 'same-origin', headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  if (r.status === 401) { location.replace('/login'); throw new Error('Signed out'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || 'Request failed'), { code: j.code });
  return j;
}
async function signOut() {
  try { await fetch('/api/auth/sign-out', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}' }); } catch (e) {}
  location.replace('/login');
}
$('#out').addEventListener('click', signOut);

const fmtDay = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const fmtTime = t => { if (!t) return ''; let [h, m] = t.split(':').map(Number); const ap = h >= 12 ? 'pm' : 'am'; h = h % 12 || 12; return m ? `${h}:${String(m).padStart(2, '0')}${ap}` : `${h}${ap}`; };

function passwordCard(forced) {
  return `<div class="card" id="pwcard"><h2>${forced ? 'Choose your own password' : 'Change password'}</h2>
    ${forced ? '<p class="mut">Your administrator gave you a temporary password. Choose a new one to continue.</p>' : ''}
    <form id="pwf" autocomplete="off"><label for="p0">Current password</label><input id="p0" type="password" autocomplete="current-password" required>
    <label for="p1">New password (12+ characters, upper and lower case, a number)</label><input id="p1" type="password" autocomplete="new-password" required>
    <label for="p2">Repeat new password</label><input id="p2" type="password" autocomplete="new-password" required>
    <button type="submit">Save password</button><div id="pwm" class="msg" role="alert"></div></form></div>`;
}
function wirePassword() {
  const f = $('#pwf'); if (!f) return;
  f.addEventListener('submit', async e => {
    e.preventDefault();
    const m = $('#pwm');
    if (f.p1.value !== f.p2.value) { m.textContent = 'The two new passwords do not match.'; m.className = 'msg err'; return; }
    try { await api('POST', '/api/me/password', { currentPassword: f.p0.value, newPassword: f.p1.value }); toast('Password changed'); load(); }
    catch (err) { m.textContent = err.message; m.className = 'msg err'; }
  });
}

function profileHtml(d) {
  const p = d.profile;
  if (!p) return `<div class="card"><h2>No volunteer profile</h2><p class="mut">Your login is not linked to a volunteer profile yet. Ask an administrator.</p></div>`;
  const now = d.today;
  const up = d.shifts.filter(s => s.date >= now && s.status !== 'No-show'), past = d.shifts.filter(s => s.date < now).reverse().slice(0, 8);
  const shiftHtml = s => { const dt = fmtDay(s.date); return `<div class="shift"><div class="d"><b>${dt.getDate()}</b><span>${dt.toLocaleDateString('en-AU', { month: 'short' })}</span></div>
    <div class="i"><b>${esc(s.shift.name)}</b><div>${dt.toLocaleDateString('en-AU', { weekday: 'long' })} ${esc(fmtTime(s.shift.start))}${s.shift.end ? ' - ' + esc(fmtTime(s.shift.end)) : ''}</div>
    <div>${esc(s.facility.name)}${s.facility.address ? ' &middot; ' + esc(s.facility.address) : ''}</div></div>${s.status !== 'Planned' && s.status !== 'Completed' ? `<span class="tag r">${esc(s.status)}</span>` : ''}</div>`; };
  const lic = (p.skills || []).map(k => { const e = (p.expiry || {})[k]; const soon = e && e <= new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10); const gone = e && e < now; return `<span class="tag ${gone ? 'r' : soon ? 'w' : 'g'}">${esc(k)}${e ? ' (expires ' + esc(e.split('-').reverse().join('/')) + ')' : ''}</span>`; }).join('') || '<span class="mut">None recorded</span>';
  const custom = (d.customFields || []).filter(f => (p.custom || {})[f.id]).map(f => `<dt>${esc(f.label)}</dt><dd>${esc(p.custom[f.id])}</dd>`).join('');
  return `<div class="hello">Hi ${esc(p.preferredName || p.name.split(' ')[0])} &#128075;</div>
  <div class="card"><h2>Your upcoming shifts</h2>${up.length ? up.map(shiftHtml).join('') : '<p class="mut">No upcoming shifts booked.</p>'}</div>
  <div class="card"><h2>Your details</h2>
    <form id="pf" autocomplete="off">
      <div class="row2"><div><label for="ph">Mobile</label><input id="ph" type="tel" value="${esc(p.phone)}" autocomplete="tel"></div>
      <div><label for="pn">Preferred name</label><input id="pn" value="${esc(p.preferredName)}"></div></div>
      <label for="ad">Street address</label><input id="ad" value="${esc(p.address)}" autocomplete="street-address">
      <label for="pc">Postcode</label><input id="pc" inputmode="numeric" maxlength="4" value="${esc(p.postcode)}" autocomplete="postal-code">
      <h2 style="margin-top:20px">Emergency contact</h2>
      <div class="row2"><div><label for="en">Name</label><input id="en" value="${esc(p.emergency.name)}"></div><div><label for="ep">Phone</label><input id="ep" type="tel" value="${esc(p.emergency.phone)}"></div></div>
      <label for="er">Relationship</label><input id="er" value="${esc(p.emergency.relation)}">
      <button type="submit">Save my details</button><div id="pfm" class="msg" role="alert"></div></form></div>
  <div class="card"><h2>On file</h2><dl><dt>Name</dt><dd>${esc(p.name)}</dd><dt>Email</dt><dd>${esc(p.email)}</dd><dt>Suburb</dt><dd>${esc(p.suburb)}</dd><dt>Joined</dt><dd>${esc(p.joined ? p.joined.split('-').reverse().join('/') : '-')}</dd>${custom}</dl>
    <div style="margin-top:10px">${(p.tags || []).map(t => `<span class="tag">${esc(t)}</span>`).join('')}</div>
    <h2 style="margin-top:16px">Licences &amp; qualifications</h2>${lic}
    <p class="mut" style="font-size:12px;margin-bottom:0">To change your name, email or qualifications, contact an administrator.</p></div>
  ${past.length ? `<div class="card"><h2>Recent shifts</h2>${past.map(shiftHtml).join('')}</div>` : ''}`;
}

function gateCard() {
  return canGate ? '<a class="card" href="/gate" style="display:block;text-decoration:none;color:inherit;background:#4f46e5;border-color:#4f46e5;text-align:center;padding:18px"><h2 style="margin:0;color:#fff;font-size:20px">Open gate check-in</h2><p style="margin:4px 0 0;color:#e0e7ff">Scan or enter guest codes at the gate</p></a>' : '';
}

async function load() {
  try {
    const s = await api('GET', '/api/session');
    if (s.user.role === 'admin') return location.replace('/');
    if (s.user.mustChangePassword) { root.innerHTML = passwordCard(true); wirePassword(); return; }
    canGate = (s.pages || []).includes('gate');
    data = await api('GET', '/api/me');
    root.innerHTML = gateCard() + profileHtml(data) + passwordCard(false);
    wirePassword();
    const pf = $('#pf');
    if (pf) pf.addEventListener('submit', async e => {
      e.preventDefault();
      const m = $('#pfm');
      try {
        await api('PATCH', '/api/me/profile', { phone: $('#ph').value, preferredName: $('#pn').value, address: $('#ad').value, postcode: $('#pc').value, emergency: { name: $('#en').value, phone: $('#ep').value, relation: $('#er').value } });
        m.textContent = 'Saved.'; m.className = 'msg ok'; toast('Details saved');
      } catch (err) { m.textContent = err.message; m.className = 'msg err'; }
    });
  } catch (e) { if (e.message !== 'Signed out') root.innerHTML = `<div class="card"><h2>Could not load</h2><p class="mut">${esc(e.message)}</p></div>`; }
}
load();
