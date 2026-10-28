import { Hono } from 'hono';
import type { AppEnv, Env, AuthUser } from './types';
import { createAuth, type Auth } from './auth';
import { admin } from './admin';
import { data } from './data';
import { meRoutes, passwordRoute } from './me';
import { runBackup } from './backup';
import { audit, clearThrottle, clientIp, isEmail, nowIso, str, throttled } from './util';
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
  h.set('Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload');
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

app.use('*', async (c, next) => {
  await next();
  c.res = harden(c.res, new URL(c.req.url).pathname);
});

/* ------------------------------ CSRF: same-origin only for writes ------------------------------ */
app.use('/api/*', async (c, next) => {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
    const origin = c.req.header('origin');
    const ok = origin ? origin === new URL(c.env.BASE_URL).origin : ['same-origin', 'none'].includes(c.req.header('sec-fetch-site') || '');
    if (!ok) return c.json({ error: 'Cross-origin request blocked' }, 403);
  }
  await next();
});

app.get('/robots.txt', (c) => c.text('User-agent: *\nDisallow: /\n'));

/* ------------------------------ first-admin bootstrap ------------------------------ */
const userCount = async (env: Env) => (await env.DB.prepare('SELECT COUNT(*) AS n FROM "user"').first<{ n: number }>())?.n ?? 0;

app.post('/api/setup', async (c) => {
  const ip = clientIp(c);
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
  '/api/auth/get-session': ['GET'],
  '/api/auth/list-sessions': ['GET'],
  '/api/auth/revoke-session': ['POST'],
  '/api/auth/revoke-other-sessions': ['POST'],
};

app.all('/api/auth/*', async (c) => {
  const path = new URL(c.req.url).pathname;
  if (!AUTH_ALLOW[path]?.includes(c.req.method)) return c.json({ error: 'Not found' }, 404);
  const ip = clientIp(c);
  let key = '';
  if (path.endsWith('/sign-in/email')) {
    const b: any = await c.req.raw.clone().json().catch(() => null);
    const email = str(b?.email, 254).toLowerCase();
    key = `in:${email}`;
    // Lock an account for 15 minutes after 8 failed attempts; and an IP after 40.
    if (await throttled(c.env, key, 8, 900, false) || await throttled(c.env, `ip:${ip}`, 40, 900, false)) {
      return c.json({ message: 'Too many failed attempts. Try again in 15 minutes.' }, 429);
    }
  }
  const res = await getAuth(c.env).handler(c.req.raw);
  if (key) {
    if (res.status === 200) {
      await clearThrottle(c.env, key);
      await audit(c.env, key.slice(3), 'login.ok', '', ip);
    } else if (res.status === 401) {
      await c.env.DB.batch([
        c.env.DB.prepare('INSERT INTO login_attempt (email, ok, ts) VALUES (?, 0, ?)').bind(key, Date.now()),
        c.env.DB.prepare('INSERT INTO login_attempt (email, ok, ts) VALUES (?, 0, ?)').bind(`ip:${ip}`, Date.now()),
      ]);
      await audit(c.env, key.slice(3), 'login.fail', String(res.status), ip);
    }
  }
  return res;
});

/* ------------------------------ session ------------------------------ */
async function sessionUser(c: any): Promise<AuthUser | null> {
  const s = await getAuth(c.env).api.getSession({ headers: c.req.raw.headers });
  return (s?.user as AuthUser | undefined) ?? null;
}

app.get('/api/session', async (c) => {
  const u = await sessionUser(c);
  if (!u) return c.json({ error: 'Not signed in' }, 401);
  return c.json({ user: { id: u.id, name: u.name, email: u.email, role: u.role, mustChangePassword: !!u.mustChangePassword } });
});

const needUser = async (c: any, next: any) => {
  const u = await sessionUser(c);
  if (!u) return c.json({ error: 'Not signed in' }, 401);
  if (u.banned) return c.json({ error: 'Login disabled' }, 403);
  c.set('user', u);
  await next();
};
const needReady = async (c: any, next: any) => {
  if (c.get('user').mustChangePassword) return c.json({ error: 'Change your password first.', code: 'MUST_CHANGE_PASSWORD' }, 403);
  await next();
};
const needAdmin = async (c: any, next: any) => {
  if (c.get('user').role !== 'admin') return c.json({ error: 'Forbidden' }, 403);
  await next();
};

const me = new Hono<AppEnv>();
me.route('/password', passwordRoute(getAuth)); // allowed while a password change is pending
me.use('*', needReady);
me.route('/', meRoutes(getAuth));
app.use('/api/me/*', needUser);
app.use('/api/me', needUser);
app.use('/api/data/*', needUser, needReady, needAdmin);
app.use('/api/data', needUser, needReady, needAdmin);
app.use('/api/admin/*', needUser, needReady, needAdmin);
app.route('/api/me', me);
app.route('/api/data', data);
app.route('/api/admin', admin);
app.all('/api/*', (c) => c.json({ error: 'Not found' }, 404));

/* ------------------------------ pages and static files ------------------------------ */
const PUBLIC_FILES = new Set(['/login.js', '/auth.css', '/favicon.svg']);
const ADMIN_FILES = (p: string) => p === '/app.js' || p.startsWith('/vendor/');
const serve = (c: any, file: string) => c.env.ASSETS.fetch(new Request(new URL(file, c.req.url)));

app.get('*', async (c) => {
  const path = new URL(c.req.url).pathname;
  if (PUBLIC_FILES.has(path)) return serve(c, path);
  if (path === '/login') return serve(c, '/login.html');
  if (path === '/setup') return (await userCount(c.env)) === 0 ? serve(c, '/setup.html') : c.notFound();
  if (path === '/setup.js') return (await userCount(c.env)) === 0 ? serve(c, path) : c.notFound();

  const u = await sessionUser(c);
  const unauth = () => (path === '/' ? c.redirect('/login') : c.text('Not found', 404));
  if (!u || u.banned) return unauth();
  if (path === '/') return serve(c, u.role === 'admin' ? '/index.html' : '/me.html');
  if (path === '/me') return serve(c, '/me.html');
  if (['/me.js', '/me.css', '/app.css'].includes(path)) return serve(c, path);
  if (u.role === 'admin' && ADMIN_FILES(path)) return serve(c, path);
  return c.text('Not found', 404);
});

app.all('*', (c) => c.text('Not found', 404));

export default {
  fetch: app.fetch,
  async scheduled(_evt: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(
      (async () => {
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
