'use strict';
const f = document.getElementById('f'), m = document.getElementById('m'), go = document.getElementById('go');
const show = (t, c = 'err') => { m.textContent = t; m.className = 'msg ' + c; };

const nx = new URLSearchParams(location.search).get('next'), dest = /^\/(gate|checkin|training|profile)$/.test(nx || '') ? nx : '/';
fetch('/api/session', { credentials: 'same-origin' }).then(r => { if (r.ok) location.replace(dest); }).catch(() => {});

f.addEventListener('submit', async e => {
  e.preventDefault();
  const email = f.email.value.trim(), password = f.password.value;
  if (!email || !password) return show('Enter your email and password.');
  go.disabled = true; m.className = 'msg';
  try {
    const r = await fetch('/api/auth/sign-in/email', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });
    if (r.ok) { location.replace(dest); return; }
    const j = await r.json().catch(() => ({}));
    if (r.status === 429) show(j.message || 'Too many attempts. Please wait and try again.');
    else if (r.status === 403) show(j.message || 'This login has been disabled.');
    else show('Incorrect email or password.');
    f.password.value = '';
  } catch { show('Could not reach the server. Check your connection.'); }
  go.disabled = false;
});
