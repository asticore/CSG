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
    if (r.ok) {
      const j = await r.json().catch(() => ({}));
      if (j.twoFactorRedirect) { f.password.value = ''; window.showSecondStep(); go.disabled = false; return; }
      location.replace(dest); return;
    }
    const j = await r.json().catch(() => ({}));
    if (r.status === 429) show(j.message || 'Too many attempts. Please wait and try again.');
    else if (r.status === 403) show(j.message || 'This login has been disabled.');
    else show('Incorrect email or password.');
    f.password.value = '';
  } catch { show('Could not reach the server. Check your connection.'); }
  go.disabled = false;
});

/* ---- second step: authenticator code or one-time backup code ---- */
const f2 = document.getElementById('f2'), m2 = document.getElementById('m2'), code = document.getElementById('code'), go2 = document.getElementById('go2');
let backup = false;
const show2 = (t) => { m2.textContent = t; m2.className = 'msg err'; };
const mode = (b) => {
  backup = b;
  code.value = ''; m2.className = 'msg';
  code.maxLength = b ? 11 : 6; code.inputMode = b ? 'text' : 'numeric'; code.autocomplete = b ? 'off' : 'one-time-code';
  document.getElementById('f2h').textContent = b ? 'Enter one of your backup codes (like abcde-12345). Each works once.' : 'Enter the 6-digit code from your authenticator app.';
  document.getElementById('codel').textContent = b ? 'Backup code' : 'Code';
  document.getElementById('alt').textContent = b ? 'Use my authenticator app instead' : 'Use a backup code instead';
  code.focus();
};
window.showSecondStep = () => { f.hidden = true; f2.hidden = false; mode(false); };
document.getElementById('alt').onclick = () => mode(!backup);
document.getElementById('back').onclick = () => { f2.hidden = true; f.hidden = false; m.className = 'msg'; f.password.focus(); };
f2.addEventListener('submit', async e => {
  e.preventDefault();
  const v = code.value.trim();
  if (!v) return show2(backup ? 'Enter a backup code.' : 'Enter the 6-digit code.');
  go2.disabled = true; m2.className = 'msg';
  try {
    const r = await fetch('/api/auth/two-factor/' + (backup ? 'verify-backup-code' : 'verify-totp'), { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: v }) });
    if (r.ok) { location.replace(dest); return; }
    const j = await r.json().catch(() => ({}));
    if (r.status === 429) show2(j.message || 'Too many wrong codes. Try again in 15 minutes.');
    else if (r.status === 403) show2(j.message || 'This login has been disabled.');
    else if (j.code === 'INVALID_TWO_FACTOR_COOKIE' || j.code === 'TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE') { f2.hidden = true; f.hidden = false; show(j.code === 'INVALID_TWO_FACTOR_COOKIE' ? 'That took too long. Enter your password again.' : 'Too many wrong codes. Enter your password again.'); }
    else show2(backup ? 'That backup code is not right, or has been used already.' : 'That code is not right. Check the time on your phone and try the newest code.');
    code.value = '';
  } catch { show2('Could not reach the server. Check your connection.'); }
  go2.disabled = false;
});
