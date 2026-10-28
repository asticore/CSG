'use strict';
const f = document.getElementById('f'), m = document.getElementById('m'), go = document.getElementById('go');
const show = (t, c = 'err') => { m.textContent = t; m.className = 'msg ' + c; };
f.addEventListener('submit', async e => {
  e.preventDefault();
  go.disabled = true; m.className = 'msg';
  try {
    const r = await fetch('/api/setup', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: f.token.value, name: f.name.value, email: f.email.value, password: f.pw.value }) });
    const j = await r.json().catch(() => ({}));
    if (r.ok) { show('Admin created. Redirecting to sign in...', 'ok'); setTimeout(() => location.replace('/login'), 1200); return; }
    show(j.error || 'Setup failed.');
  } catch { show('Could not reach the server.'); }
  go.disabled = false;
});
