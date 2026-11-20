import { Hono } from 'hono';
import type { AppEnv, Env, AuthUser } from './types';
import { createAuth, type Auth } from './auth';
import { admin } from './admin';
import { data } from './data';
import { meRoutes, passwordRoute } from './me';
import { runBackup } from './backup';
import { isOwner, isOwnerEmail, isSuper, mfaRequired, mfaSetupPending, pagesFor } from './pages';
import { training, trainingAdmin } from './training';
import { reports } from './reports';
import { branding, serveLogo } from './branding';
import { clock, events, gateEvent } from './events';
import { protect } from './protect';
import { checkinAdmin, cleanupPending, gate, isLiveLink, publicForm } from './checkin';
import { actor, audit, clearThrottle, clientIp, isEmail, nowIso, str, throttled } from './util';
import { checkPasswordStrength, hashPassword, safeEqual } from './password';

let cached: { key: string; auth: Auth } | null = null;
const getAuth = (env: Env): Auth => {
  const key = env.BASE_URL + env.BETTER_AUTH_SECRET;
  if (!cached || cached.key !== key) cached = { key, auth: createAuth(env) };
  return cached.auth;
};

const app = new Hono<AppEnv>();

/* ------------------------------ security headers ------------------------------ */
const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https://tile.openstreetmap.org https://*.tile.openstreetmap.org",
  "connect-src 'self'",
  "font-src 'self'",
  "manifest-src 'self'",
  "form-action 'self'",
  "base-uri 'none'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  'upgrade-insecure-requests',
].join('; ');

function harden(res: Response, path: string): Response {
  const r = new Response(res.body, res);
  const h = r.headers;
  h.set('Content-Security-Policy', CSP);
  h.set('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
  h.set('X-Content-Type-Options', 'nosniff');
  h.set('X-Frame-Options', 'DENY');
  h.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  h.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()');
  h.set('Cross-Origin-Opener-Policy', 'same-origin');
  h.set('Cross-Origin-Resource-Policy', 'same-origin');
  // Keep out of Google / Bing / archives. robots.txt also disallows everything.
  h.set('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet, noimageindex');
  if (path.startsWith('/api/') || path.endsWith('.html') || !path.includes('.')) h.set('Cache-Control', 'no-store');
  else h.set('Cache-Control', 'private, no-cache');
  return r;
}

/* ------------------------------ CSRF: same-origin only for writes ------------------------------ */
app.use('/api/*', async (c, next) => {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
    const origin = c.req.header('origin');
    const ok = origin ? origin === new URL(c.env.BASE_URL).origin : ['same-origin', 'none'].includes(c.req.header('sec-fetch-site') || '');
    if (!ok) return c.json({ error: 'Cross-origin request blocked' }, 403);
  }
  await next();
});

// Cap request bodies before any parsing: 4 MB for data saves, 9 MB-ish for uploads, 20 KB for everything else.
// The Content-Length header is only a hint (a chunked request has none, or can lie), so the real bytes are counted as they are read.
const bodyLimit = (path: string) =>
  path === '/api/data' ? 4_100_000 : path === '/api/branding/logo' ? 2_200_000 : path === '/api/training-admin/image' ? 5_400_000 : /^\/api\/public\/form\/[A-Za-z0-9]+\/(apply|family)$/.test(path) ? 60_000_000 : 20_000;

app.use('/api/*', async (c, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) return next();
  const max = bodyLimit(new URL(c.req.url).pathname);
  const declared = c.req.header('content-length');
  if (declared !== undefined && (!/^\d+$/.test(declared) || Number(declared) > max)) return c.json({ error: 'Payload too large' }, 413);
  const body = c.req.raw.body;
  if (!body) return next();
  // Read at most max + 1 bytes; refuse as soon as the limit is crossed, then hand the handlers an ordinary request with the bytes read.
  const reader = body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) { await reader.cancel().catch(() => {}); return c.json({ error: 'Payload too large' }, 413); }
    parts.push(value);
  }
  const buf = new Uint8Array(total);
  let off = 0;
  for (const part of parts) { buf.set(part, off); off += part.byteLength; }
  const headers = new Headers(c.req.raw.headers);
  headers.delete('transfer-encoding');
  // A JSON body of literally `null` would make handlers that read `body.field` throw (a 500). Treat it as an empty object.
  let out: Uint8Array<ArrayBuffer> = buf;
  if ((headers.get('content-type') || '').includes('json') && total <= 8 && new TextDecoder().decode(buf).trim() === 'null') out = new Uint8Array([123, 125]);
  headers.set('content-length', String(out.byteLength));
  c.req.raw = new Request(c.req.raw.url, { method: c.req.raw.method, headers, body: out });
  await next();
});

app.onError((err, c) => {
  console.error('unhandled', err);
  return c.json({ error: 'Server error' }, 500);
});

app.get('/robots.txt', (c) => c.text('User-agent: *\nDisallow: /\n'));

/* ------------------------------ first-admin bootstrap ------------------------------ */
const userCount = async (env: Env) => (await env.DB.prepare('SELECT COUNT(*) AS n FROM "user"').first<{ n: number }>())?.n ?? 0;

/** Edge burst limit per IP (5 per 10 s). Fails open if the binding is missing or errors; the D1 lockouts still apply. */
async function burstLimited(env: Env, key: string): Promise<boolean> {
  if (!env.AUTH_LIMIT) return false;
  try {
    return !(await env.AUTH_LIMIT.limit({ key })).success;
  } catch {
    return false;
  }
}

app.post('/api/setup', async (c) => {
  const ip = clientIp(c);
  if (await burstLimited(c.env, `setup:${ip}`)) return c.json({ error: 'Too many attempts.' }, 429);
  if (await throttled(c.env, `setup:${ip}`, 5, 900)) return c.json({ error: 'Too many attempts.' }, 429);
  const b: any = await c.req.json().catch(() => null);
  const want = c.env.SETUP_TOKEN || '';
  const enc = new TextEncoder();
  const tok = typeof b?.token === 'string' ? b.token : '';
  const ok = want.length >= 24 && tok.length === want.length && safeEqual(enc.encode(tok), enc.encode(want));
  if ((await userCount(c.env)) > 0 || !ok) return c.json({ error: 'Setup is not available.' }, 403);
  const email = str(b?.email, 254).toLowerCase();
  const name = str(b?.name, 100);
  const pw = typeof b?.password === 'string' ? b.password : '';
  if (!isEmail(email) || !name) return c.json({ error: 'Enter a name and a valid email.' }, 400);
  if (email !== c.env.ADMIN_EMAIL.toLowerCase()) return c.json({ error: 'Setup is not available.' }, 403);
  const weak = checkPasswordStrength(pw);
  if (weak) return c.json({ error: weak }, 400);
  const id = crypto.randomUUID().replace(/-/g, '');
  const t = nowIso();
  await c.env.DB.batch([
    c.env.DB.prepare('INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt", role, banned, "mustChangePassword") VALUES (?, ?, ?, 1, ?, ?, \'admin\', 0, 0)').bind(id, name, email, t, t),
    c.env.DB.prepare("INSERT INTO account (id, \"accountId\", \"providerId\", \"userId\", password, \"createdAt\", \"updatedAt\") VALUES (?, ?, 'credential', ?, ?, ?, ?)").bind(crypto.randomUUID().replace(/-/g, ''), id, id, await hashPassword(pw), t, t),
  ]);
  await audit(c.env, email, 'setup.first-admin', '', ip, id);
  return c.json({ ok: true });
});

/* ------------------------------ auth (allow-listed Better Auth endpoints) ------------------------------ */
const AUTH_ALLOW: Record<string, string[]> = {
  '/api/auth/sign-in/email': ['POST'],
  '/api/auth/sign-out': ['POST'],
  // Two-step sign-in. Verify runs before there is a session (the challenge) and while enrolling; the rest need a session.
  '/api/auth/two-factor/verify-totp': ['POST'],
  '/api/auth/two-factor/verify-backup-code': ['POST'],
  '/api/auth/two-factor/enable': ['POST'],
  '/api/auth/two-factor/disable': ['POST'],
  '/api/auth/two-factor/generate-backup-codes': ['POST'],
};
const MFA_PATHS = new Set(Object.keys(AUTH_ALLOW).filter((p) => p.includes('/two-factor/')));

/**
 * Second step of sign-in and two-step enrolment. The code check itself is Better Auth's (per-challenge limit of 5 wrong codes,
 * then the password is needed again; per-account lockout of 8 wrong codes in a row for 15 minutes); this adds an edge burst
 * limit and per-IP / per-login failure counts, never lets a code be remembered per device, and keeps the raw session token
 * out of JSON that page JavaScript can read.
 */
async function mfaAuth(c: any, path: string, ip: string): Promise<Response> {
  const verify = path.endsWith('/verify-totp') || path.endsWith('/verify-backup-code');
  if (await burstLimited(c.env, `mfa:${ip}`)) return c.json({ message: 'Too many attempts. Wait a few seconds and try again.' }, 429);
  const si = await sessionInfo(c);
  if (si?.impersonatedBy) return c.json({ message: 'Not available while signed in as someone else.' }, 403);
  if (si?.user.banned) return c.json({ message: 'This login has been disabled.' }, 403);
  const kIp = `mfa-ip:${ip}`, kUser = si ? `mfa-user:${si.user.id}` : '';
  if (verify && ((await throttled(c.env, kIp, 20, 900, false)) || (kUser && (await throttled(c.env, kUser, 10, 900, false))))) {
    return c.json({ message: 'Too many wrong codes. Try again in 15 minutes.' }, 429);
  }
  // Never "trust this device" (it would skip the second step on later sign-ins) and never ask for a session-less success.
  const b: any = await c.req.raw.clone().json().catch(() => null);
  if (!b || typeof b !== 'object' || Array.isArray(b)) return c.json({ message: 'Invalid request.' }, 400);
  delete b.trustDevice;
  delete b.disableSession;
  const headers = new Headers(c.req.raw.headers);
  headers.delete('content-length');
  const res = await getAuth(c.env).handler(new Request(c.req.raw.url, { method: 'POST', headers, body: JSON.stringify(b) }));
  const h = new Headers(res.headers);
  h.delete('content-length');
  h.set('cache-control', 'no-store');
  const j: any = await res.clone().json().catch(() => null);
  const email = si?.user.email || (isEmail(str(j?.user?.email, 254).toLowerCase()) ? str(j.user.email, 254).toLowerCase() : '');
  if (verify && (res.status === 400 || res.status === 401)) {
    const now = Date.now();
    await c.env.DB.batch([kIp, ...(kUser ? [kUser] : [])].map((k) => c.env.DB.prepare('INSERT INTO login_attempt (email, ok, ts) VALUES (?, 0, ?)').bind(k, now)));
    await audit(c.env, email || '(challenge)', 'mfa.fail', j?.code || String(res.status), ip, si?.user.id ?? null);
  } else if (res.status === 200) {
    if (j && typeof j === 'object') {
      delete j.token;
      if (j.session && typeof j.session === 'object') delete j.session.token;
    }
    if (verify) {
      if (!si) await audit(c.env, email, 'login.ok', 'two-step', ip, j?.user?.id ?? null);
      else if (!si.user.twoFactorEnabled) await audit(c.env, email, 'mfa.enabled', '', ip, si.user.id);
      if (kUser) await clearThrottle(c.env, kUser);
    } else if (si) {
      await audit(c.env, email, path.endsWith('/enable') ? 'mfa.enrol-start' : path.endsWith('/disable') ? 'mfa.disabled' : 'mfa.backup-codes-new', '', ip, si.user.id);
    }
    return new Response(JSON.stringify(j ?? {}), { status: 200, headers: h });
  }
  return new Response(res.body, { status: res.status, headers: h });
}

app.all('/api/auth/*', async (c) => {
  const path = new URL(c.req.url).pathname;
  if (!AUTH_ALLOW[path]?.includes(c.req.method)) return c.json({ error: 'Not found' }, 404);
  const ip = clientIp(c);
  if (MFA_PATHS.has(path)) return mfaAuth(c, path, ip);
  let email = '';
  const isSignIn = path.endsWith('/sign-in/email');
  const kPair = () => `in:${email}:${ip}`, kEmail = () => `in:${email}`, kIp = () => `ip:${ip}`;
  if (isSignIn) {
    if (await burstLimited(c.env, `in:${ip}`)) return c.json({ message: 'Too many attempts. Wait a few seconds and try again.' }, 429);
    const b: any = await c.req.raw.clone().json().catch(() => null);
    email = str(b?.email, 254).toLowerCase();
    // Lockout (15 min): 8 failures for this email from this IP, 40 failures for the email from anywhere, 40 from one IP.
    // The per-IP pair keeps a stranger from locking you out of your own account with a handful of guesses.
    if ((await throttled(c.env, kPair(), 8, 900, false)) || (await throttled(c.env, kEmail(), 40, 900, false)) || (await throttled(c.env, kIp(), 40, 900, false))) {
      return c.json({ message: 'Too many failed attempts. Try again in 15 minutes.' }, 429);
    }
  }
  const res = await getAuth(c.env).handler(c.req.raw);
  if (!isSignIn) return res;
  const who = isEmail(email) ? email : '(invalid email)'; // never log what was typed in the email box if it is not an email
  if (res.status === 200) {
    await clearThrottle(c.env, kPair());
    const j: any = await res.clone().json().catch(() => null);
    // Password right but two-step sign-in is on: no session exists yet, the browser now asks for the code (see mfaAuth).
    await audit(c.env, who, j?.twoFactorRedirect ? 'login.password-ok' : 'login.ok', j?.twoFactorRedirect ? 'waiting for second step' : '', ip);
    // The session lives in the HttpOnly cookie; do not also hand the raw token to page JavaScript.
    if (j && typeof j === 'object') {
      delete j.token;
      const h = new Headers(res.headers);
      h.delete('content-length');
      return new Response(JSON.stringify(j), { status: 200, headers: h });
    }
  } else if (res.status === 401) {
    const now = Date.now();
    await c.env.DB.batch([kPair(), kEmail(), kIp()].map((k) => c.env.DB.prepare('INSERT INTO login_attempt (email, ok, ts) VALUES (?, 0, ?)').bind(k, now)));
    await audit(c.env, who, 'login.fail', String(res.status), ip);
  }
  return res;
});

/* ------------------------------ session ------------------------------ */
async function sessionInfo(c: any): Promise<{ user: AuthUser; impersonatedBy: string | null } | null> {
  const s: any = await getAuth(c.env).api.getSession({ headers: c.req.raw.headers });
  return s?.user ? { user: s.user as AuthUser, impersonatedBy: s.session?.impersonatedBy || null } : null;
}
async function sessionUser(c: any): Promise<AuthUser | null> {
  return (await sessionInfo(c))?.user ?? null;
}

app.get('/api/session', async (c) => {
  const si = await sessionInfo(c);
  if (!si) return c.json({ error: 'Not signed in' }, 401);
  const u = si.user;
  const setupPending = !si.impersonatedBy && mfaSetupPending(c.env, u);
  const pages = (u.mustChangePassword || setupPending) && !si.impersonatedBy ? [] : [...(await pagesFor(c.env, u))];
  return c.json({ user: { id: u.id, name: u.name, email: u.email, role: u.role, mustChangePassword: !!u.mustChangePassword && !si.impersonatedBy }, mfa: { enabled: !!u.twoFactorEnabled, required: mfaRequired(c.env, u), setupRequired: setupPending }, pages, owner: isSuper(c.env, u), primaryOwner: isOwner(c.env, u), superAdmin: !!u.superAdmin && u.role === 'admin', impersonating: !!si.impersonatedBy });
});

const needUser = async (c: any, next: any) => {
  const si = await sessionInfo(c);
  if (!si) return c.json({ error: 'Not signed in' }, 401);
  const u = si.user;
  c.set('impersonatedBy', si.impersonatedBy);
  if (u.banned) return c.json({ error: 'Login disabled' }, 403);
  c.set('user', u);
  await next();
};
const needReady = async (c: any, next: any) => {
  if (c.get('user').mustChangePassword && !c.get('impersonatedBy')) return c.json({ error: 'Change your password first.', code: 'MUST_CHANGE_PASSWORD' }, 403);
  if (!c.get('impersonatedBy') && mfaSetupPending(c.env, c.get('user'))) return c.json({ error: 'Set up two-step sign-in first.', code: 'MFA_SETUP_REQUIRED' }, 403);
  await next();
};
const needAdmin = async (c: any, next: any) => {
  const u = c.get('user');
  if (u.role !== 'admin') return c.json({ error: 'Forbidden' }, 403);
  c.set('pages', await pagesFor(c.env, u)); // read fresh on every request: a permission change applies immediately
  c.set('owner', isSuper(c.env, u)); // owner-level powers (the owner or a super admin)
  await next();
};
// Like needAdmin's page lookup, but for any role (team pages can be given to non-admin logins).
const withPages = async (c: any, next: any) => {
  const u = c.get('user');
  c.set('pages', await pagesFor(c.env, u));
  c.set('owner', isSuper(c.env, u)); // owner-level powers (the owner or a super admin)
  await next();
};
const needPage = (key: string) => async (c: any, next: any) => {
  if (!c.get('pages').has(key)) return c.json({ error: 'You do not have access to this page.' }, 403);
  await next();
};

const me = new Hono<AppEnv>();
me.use('/password', async (c, next) => (c.get('impersonatedBy') ? c.json({ error: 'Not available while signed in as someone else.' }, 403) : next()));
me.route('/password', passwordRoute(getAuth)); // allowed while a password change is pending
me.use('*', needReady);
me.route('/', meRoutes(getAuth));
app.use('/api/me/*', needUser);
app.use('/api/me', needUser);
// Roster data: any login holding at least one data page (volunteers only if the owner grants them one).
const DATA_PAGES = ['roster', 'oneoff', 'staff', 'fac', 'map', 'hours', 'reviews', 'settings'];
const needDataPage = async (c: any, next: any) => (DATA_PAGES.some((k) => c.get('pages').has(k)) ? next() : c.json({ error: 'You do not have access to this page.' }, 403));
app.use('/api/data/*', needUser, needReady, withPages, needDataPage);
app.use('/api/data', needUser, needReady, withPages, needDataPage);
app.use('/api/admin/*', needUser, needReady, needAdmin);
app.use('/api/admin/users', needPage('users'));
app.use('/api/admin/users/*', needPage('users'));
app.use('/api/admin/audit', needPage('users'));
// Owner-level powers are separate permissions that access roles can hold (super admins and the owner have them all).
for (const p of ['/api/admin/backup', '/api/admin/backups', '/api/admin/backups/*']) app.use(p, needPage('backups')); // backups hold everything
for (const p of ['/api/admin/access', '/api/admin/access/*']) app.use(p, needPage('roles'));
app.route('/api/me', me);
// Event check-in: public form (no login, temporary link), gate team ('gate' page, any login), admin console ('checkin' page).
app.route('/api/public/form', publicForm);
app.use('/api/gate/*', needUser, needReady, withPages, needPage('gate'), async (c, next) => {
  // Volunteers can only use the gate for an event they are tagged to, from 6 hours before it starts.
  const ev = await gateEvent(c, str(c.req.header('x-event-id'), 40));
  if (typeof ev === 'string') return c.json({ error: ev, code: 'EVENT_REQUIRED' }, 403);
  c.set('event', ev);
  await next();
});
app.route('/api/gate', gate);
app.use('/api/checkin/*', needUser, needReady, withPages, needPage('checkin'));
app.route('/api/checkin', checkinAdmin);
app.use('/api/events/*', needUser, needReady, withPages);
app.use('/api/events', needUser, needReady, withPages);
app.route('/api/events', events);
app.use('/api/clock/*', needUser, needReady, withPages);
app.use('/api/clock', needUser, needReady, withPages);
app.route('/api/clock', clock);
// Protectors: sweeps and minor incident reports ('protect' answers sweeps and reports; 'protect_admin' starts sweeps and sees all).
const needProtect = async (c: any, next: any) => (c.get('pages').has('protect') || c.get('pages').has('protect_admin') ? next() : c.json({ error: 'You do not have access to this page.' }, 403));
app.use('/api/protect/*', needUser, needReady, withPages, needProtect);
app.use('/api/protect', needUser, needReady, withPages, needProtect);
app.route('/api/protect', protect);
app.use('/api/branding/*', needUser, needReady, needAdmin, needPage('settings'));
app.route('/api/branding', branding);
app.use('/api/training/*', needUser, needReady, withPages, needPage('training'));
app.use('/api/training', needUser, needReady, withPages, needPage('training'));
app.route('/api/training', training);
app.use('/api/training-admin/*', needUser, needReady, needAdmin, needPage('training_admin'));
app.use('/api/training-admin', needUser, needReady, needAdmin, needPage('training_admin'));
app.route('/api/training-admin', trainingAdmin);
// Admin -> Reports: each report checks the page whose data it shows (see src/reports.ts).
app.use('/api/reports/*', needUser, needReady, withPages);
app.route('/api/reports', reports);

// "Sign in as": the owner (or a super admin) can use the portal as another login for up to an hour (Better Auth impersonation).
app.post('/api/impersonate', needUser, needReady, needAdmin, needPage('impersonate'), async (c) => {
  if (c.get('impersonatedBy')) return c.json({ error: 'Return to your own account first.' }, 400);
  const b: any = await c.req.json().catch(() => ({}));
  const t = await c.env.DB.prepare('SELECT id, email, banned, role, "superAdmin" FROM "user" WHERE id = ?').bind(str(b.userId, 64)).first<{ id: string; email: string; banned: number; role: string; superAdmin: number }>();
  if (!t || t.id === c.get('user').id || t.banned) return c.json({ error: 'Cannot sign in as that login.' }, 400);
  // A super admin cannot borrow the owner's or another super admin's login; only the owner can.
  if ((isOwnerEmail(c.env, t.email) || (t.role === 'admin' && t.superAdmin)) && !isOwner(c.env, c.get('user'))) return c.json({ error: 'Cannot sign in as that login.' }, 403);
  const r: any = await getAuth(c.env).api.impersonateUser({ headers: c.req.raw.headers, body: { userId: t.id }, returnHeaders: true });
  await audit(c.env, actor(c), 'impersonate.start', t.email, clientIp(c), c.get('user').id);
  const res = c.json({ ok: true });
  r.headers?.forEach?.((v: string, k: string) => { if (k.toLowerCase() === 'set-cookie') res.headers.append('set-cookie', v); });
  return res;
});
app.post('/api/impersonate/stop', needUser, async (c) => {
  if (!c.get('impersonatedBy')) return c.json({ ok: true });
  const r: any = await getAuth(c.env).api.stopImpersonating({ headers: c.req.raw.headers, returnHeaders: true });
  await audit(c.env, c.get('user').email, 'impersonate.stop', '', clientIp(c), c.get('impersonatedBy'));
  const res = c.json({ ok: true });
  r.headers?.forEach?.((v: string, k: string) => { if (k.toLowerCase() === 'set-cookie') res.headers.append('set-cookie', v); });
  return res;
});
app.route('/api/data', data);
app.route('/api/admin', admin);
app.all('/api/*', (c) => c.json({ error: 'Not found' }, 404));

/* ------------------------------ pages and static files ------------------------------ */
const PUBLIC_FILES = new Set(['/theme.js', '/login.js', '/auth.css', '/favicon.svg', '/checkin/form.js', '/checkin/checkin.css', '/checkin/lucide.min.js']);
// The portal shell is the same for every login; what each person sees is decided by their pages (server-enforced).
const PORTAL_FILES = (p: string) => p === '/app.js' || p.startsWith('/vendor/');
const PORTAL_PATHS = new Set(['/', '/gate', '/checkin', '/training', '/profile', '/me', '/events', '/people', '/roles', '/reports', '/hours', '/reviews', '/training/manage', '/settings', '/sweeps']);
// Volunteers and Logins became one People page (Admin menu); old links still land there.
const MOVED: Record<string, string> = { '/volunteers': '/people', '/logins': '/people', '/users': '/people', '/staff': '/people', '/training-admin': '/training/manage' };
// Scripts that belong to one page: served only to people allowed that page.
const PAGE_ASSETS: Record<string, string> = { '/checkin/admin.js': 'checkin', '/checkin/sheet-reader.js': 'checkin', '/checkin/gate.js': 'gate' };
// Pages behind a page permission (any role that holds it).

const serve = (c: any, file: string) => c.env.ASSETS.fetch(new Request(new URL(file, c.req.url)));

app.get('*', async (c) => {
  const path = new URL(c.req.url).pathname;
  if (PUBLIC_FILES.has(path)) return serve(c, path);
  if (path === '/brand/logo') return serveLogo(c.env, c.req.raw);
  if (path === '/login') return serve(c, '/login.html');
  if (path === '/setup') return (await userCount(c.env)) === 0 ? serve(c, '/setup.html') : c.notFound();
  const fm = path.match(/^\/f\/([A-Za-z0-9]{24})$/);
  if (fm) return (await isLiveLink(c.env, fm[1])) ? serve(c, '/checkin/form.html') : serve(c, '/checkin/expired.html'); // live or opening later
  if (path === '/setup.js') return (await userCount(c.env)) === 0 ? serve(c, path) : c.notFound();

  const moved = MOVED[path.replace(/\/+$/, '')];
  if (moved) return c.redirect(moved, 301);
  const u = await sessionUser(c);
  const unauth = () => (path === '/' ? c.redirect('/login') : PORTAL_PATHS.has(path) ? c.redirect(`/login?next=${path}`) : c.text('Not found', 404));
  if (!u || u.banned) return unauth();
  if (PORTAL_PATHS.has(path)) return serve(c, '/index.html'); // app.js opens the matching tab
  if (PAGE_ASSETS[path]) return !u.mustChangePassword && !mfaSetupPending(c.env, u) && (await pagesFor(c.env, u)).has(PAGE_ASSETS[path]) ? serve(c, path) : c.text('Not found', 404);
  if (path === '/app.css') return serve(c, path);
  if (PORTAL_FILES(path)) return serve(c, path);
  return c.text('Not found', 404);
});

app.all('*', (c) => c.text('Not found', 404));

export default {
  // Hardening runs outside Hono so it also overrides headers on static-asset responses (Hono would merge the old ones back).
  async fetch(req: Request, env: Env, ctx: ExecutionContext) {
    return harden(await app.fetch(req, env, ctx), new URL(req.url).pathname);
  },
  async scheduled(_evt: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(
      (async () => {
        await cleanupPending(env);
        const key = await runBackup(env);
        await audit(env, 'system', 'backup.nightly', key);
        // Housekeeping: old sign-in attempts and audit rows.
        await env.DB.batch([
          env.DB.prepare('DELETE FROM login_attempt WHERE ts < ?').bind(Date.now() - 7 * 86400_000),
          env.DB.prepare("DELETE FROM audit_log WHERE ts < datetime('now', '-400 days')"),
          env.DB.prepare('DELETE FROM session WHERE "expiresAt" < ?').bind(nowIso()),
        ]);
      })(),
    );
  },
} satisfies ExportedHandler<Env>;
