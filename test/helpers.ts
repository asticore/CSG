import { Hono } from 'hono';
import { getPlatformProxy } from 'wrangler';
import { clock, events, gateEvent } from '../src/events';
import { isSuper, pagesFor } from '../src/pages';
import { admin } from '../src/admin';
import { training, trainingAdmin } from '../src/training';
import { reports } from '../src/reports';
import { protect } from '../src/protect';
import { gate } from '../src/checkin';
import type { AppEnv, AuthUser, Env } from '../src/types';
import { str } from '../src/util';

export const OWNER_EMAIL = 'owner@example.com';

export async function startEnv() {
  const proxy = await getPlatformProxy<Env>({ persist: { path: '.wrangler-test/v3' } });
  const env = { ...proxy.env, ADMIN_EMAIL: OWNER_EMAIL } as Env;
  return { env, dispose: () => proxy.dispose() };
}

/**
 * The app wired the same way as src/worker.ts for /api/events, /api/clock and /api/gate,
 * except that the signed-in user comes from an `x-test-user` header instead of a session cookie.
 * Page permissions are the real pagesFor() reading page_access.
 */
export function buildApp(env: Env) {
  const app = new Hono<AppEnv>();
  app.use('/api/*', async (c, next) => {
    const id = c.req.header('x-test-user');
    if (!id) return c.json({ error: 'Not signed in' }, 401);
    const u = await env.DB.prepare('SELECT id, name, email, role, banned, "superAdmin" FROM "user" WHERE id = ?').bind(id).first<AuthUser>();
    if (!u) return c.json({ error: 'Not signed in' }, 401);
    c.set('user', u);
    c.set('pages', await pagesFor(env, u));
    c.set('owner', isSuper(env, u));
    await next();
  });
  app.use('/api/gate/*', async (c, next) => {
    if (!c.get('pages').has('gate')) return c.json({ error: 'You do not have access to this page.' }, 403);
    const ev = await gateEvent(c, str(c.req.header('x-event-id'), 40));
    if (typeof ev === 'string') return c.json({ error: ev, code: 'EVENT_REQUIRED' }, 403);
    c.set('event', ev);
    await next();
  });
  app.get('/api/gate/ping', (c) => c.json({ event: c.get('event') }));
  app.route('/api/gate', gate);
  app.route('/api/events', events);
  app.route('/api/clock', clock);
  // /api/admin guarded the same way as src/worker.ts: admins only, 'users' page for logins, owner-level for access.
  app.use('/api/admin/*', async (c, next) => (c.get('user').role === 'admin' ? next() : c.json({ error: 'Forbidden' }, 403)));
  for (const p of ['/api/admin/users', '/api/admin/users/*']) app.use(p, async (c, next) => (c.get('pages').has('users') ? next() : c.json({ error: 'You do not have access to this page.' }, 403)));
  // Same as src/worker.ts: per-person extra pages need the 'roles' permission (owner and super admins hold every permission).
  for (const p of ['/api/admin/access', '/api/admin/access/*']) app.use(p, async (c, next) => (c.get('pages').has('roles') ? next() : c.json({ error: 'You do not have access to this page.' }, 403)));
  app.route('/api/admin', admin);
  const page = (k: string) => async (c: any, next: any) => (c.get('pages').has(k) ? next() : c.json({ error: 'You do not have access to this page.' }, 403));
  for (const p of ['/api/training', '/api/training/*']) app.use(p, page('training'));
  app.route('/api/training', training);
  for (const p of ['/api/training-admin', '/api/training-admin/*']) app.use(p, async (c, next) => (c.get('user').role === 'admin' ? next() : c.json({ error: 'Forbidden' }, 403)), page('training_admin'));
  app.route('/api/training-admin', trainingAdmin);
  app.route('/api/reports', reports);
  for (const p of ['/api/protect', '/api/protect/*']) app.use(p, async (c, next) => (c.get('pages').has('protect') || c.get('pages').has('protect_admin') ? next() : c.json({ error: 'You do not have access to this page.' }, 403)));
  app.route('/api/protect', protect);

  return async (method: string, path: string, user: string | null, opts: { body?: unknown; eventId?: string; form?: FormData } = {}) => {
    const headers: Record<string, string> = opts.form ? {} : { 'content-type': 'application/json' };
    if (user) headers['x-test-user'] = user;
    if (opts.eventId !== undefined) headers['x-event-id'] = opts.eventId;
    const res = await app.request(path, { method, headers, body: opts.form ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body)) }, env);
    const text = await res.text();
    let json: any = null; try { json = JSON.parse(text); } catch { json = { text }; }
    return { status: res.status, json, type: res.headers.get('content-type') };
  };
}

const TABLES = ['"twoFactor"', 'session', 'verification', 'sweep_targets', 'sweeps', 'incidents', 'training_completions', 'training_modules', 'gate_logs', 'user_roles', 'time_clock', 'event_items', 'event_roles', 'events', 'audit_log', 'page_access', 'staff', 'account', '"user"'];

/** Wipe the tables these tests touch and seed a small cast of logins. */
export async function reset(env: Env) {
  await env.DB.batch(TABLES.map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
  await env.DB.prepare(`DELETE FROM access_roles WHERE builtin = 0`).run();
  await env.DB.prepare(`UPDATE access_roles SET pages = '[]' WHERE id IN ('administrator', 'volunteer')`).run();
  const now = new Date().toISOString();
  const users: [string, string, string, number][] = [
    ['owner', OWNER_EMAIL, 'admin', 0],
    ['admin', 'admin@example.com', 'admin', 0],
    ['manager', 'manager@example.com', 'user', 0], // volunteer given the events page and events_edit
    ['vol', 'vol@example.com', 'user', 0],
    ['vol2', 'vol2@example.com', 'user', 0],
    ['banned', 'banned@example.com', 'user', 1],
  ];
  await env.DB.batch(users.map(([id, email, role, banned]) =>
    env.DB.prepare('INSERT INTO "user" (id, name, email, role, banned, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(id, id, email, role, banned, now, now)));
  await grant(env, 'role:user', 'gate');
  await grant(env, 'user:manager', 'events');
  await grant(env, 'user:manager', 'events_edit');
}

/** 'role:admin' / 'role:user' add the page to the built-in Administrator / Volunteer access role; 'user:<id>' gives one person an extra page. */
export const grant = (env: Env, subject: string, page: string) =>
  subject.startsWith('role:')
    ? env.DB.prepare(`UPDATE access_roles SET pages = (SELECT json_group_array(value) FROM (SELECT value FROM json_each(pages) UNION SELECT ?)) WHERE id = ?`).bind(page, subject === 'role:admin' ? 'administrator' : 'volunteer').run()
    : env.DB.prepare('INSERT OR IGNORE INTO page_access (page, subject) VALUES (?, ?)').bind(page, subject).run();

export async function addEvent(env: Env, id: string, startsAt: Date, endsAt: Date, roles: [string, string][] = []) {
  await env.DB.prepare('INSERT INTO events (id, name, starts_at, ends_at) VALUES (?, ?, ?, ?)').bind(id, `Event ${id}`, startsAt.toISOString(), endsAt.toISOString()).run();
  for (const [user, role] of roles) await env.DB.prepare('INSERT INTO event_roles (event_id, user_id, role) VALUES (?, ?, ?)').bind(id, user, role).run();
}

export const HOUR = 3600_000;
