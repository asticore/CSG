import { Hono } from 'hono';
import type { AppEnv } from './types';
import { actor, audit, bumpRev, clientIp, isEmail, nowIso, str } from './util';
import { hashPassword, tempPassword } from './password';
import { runBackup } from './backup';
import { PAGES, PAGE_KEYS, TEAM_PAGES, isOwner, isOwnerEmail } from './pages';

export const admin = new Hono<AppEnv>();

type Result = { id: string; email: string; tempPassword: string };

/** What an admin picks when issuing a login. 'super_admin' is stored as role 'admin' + superAdmin = 1. */
export type Level = 'super_admin' | 'admin' | 'user';
export const parseLevel = (v: unknown): Level => (v === 'super_admin' ? 'super_admin' : v === 'admin' ? 'admin' : 'user');
const levelOf = (u: { role: string; superAdmin?: unknown }): Level => (u.role !== 'admin' ? 'user' : u.superAdmin ? 'super_admin' : 'admin');
const LEVEL_TEXT: Record<Level, string> = { super_admin: 'super admin', admin: 'admin', user: 'volunteer' };

/** Cleans a list of page keys for one login: known pages only, and team pages only for volunteers. */
export function cleanPages(v: unknown, level: Level): string[] {
  if (!Array.isArray(v)) return [];
  return [...new Set(v.map((x) => str(x, 40)))].filter((k) => PAGE_KEYS.has(k) && (level !== 'user' || TEAM_PAGES.has(k)));
}
const pageStmts = (env: AppEnv['Bindings'], id: string, pages: string[]) => [
  env.DB.prepare('DELETE FROM page_access WHERE subject = ?').bind(`user:${id}`),
  ...pages.map((p) => env.DB.prepare('INSERT INTO page_access (page, subject) VALUES (?, ?)').bind(p, `user:${id}`)),
];

async function createLogin(env: AppEnv['Bindings'], o: { email: string; name: string; level: Level; staffId?: string; pages?: string[] }): Promise<Result> {
  const id = crypto.randomUUID().replace(/-/g, '');
  const pw = tempPassword();
  const hash = await hashPassword(pw);
  const t = nowIso();
  const stmts = [
    env.DB.prepare('INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt", role, "superAdmin", banned, "mustChangePassword") VALUES (?, ?, ?, 1, ?, ?, ?, ?, 0, 1)')
      .bind(id, o.name, o.email, t, t, o.level === 'user' ? 'user' : 'admin', o.level === 'super_admin' ? 1 : 0),
    env.DB.prepare("INSERT INTO account (id, \"accountId\", \"providerId\", \"userId\", password, \"createdAt\", \"updatedAt\") VALUES (?, ?, 'credential', ?, ?, ?, ?)").bind(crypto.randomUUID().replace(/-/g, ''), id, id, hash, t, t),
  ];
  if (o.staffId) stmts.push(env.DB.prepare('UPDATE staff SET user_id = ? WHERE id = ? AND user_id IS NULL').bind(id, o.staffId));
  if (o.pages?.length) stmts.push(...pageStmts(env, id, o.pages));
  await env.DB.batch(stmts);
  return { id, email: o.email, tempPassword: pw };
}

admin.get('/users', async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT u.id, u.name, u.email, u.role, u."superAdmin" AS superAdmin, u.banned, u."mustChangePassword" AS mustChange, u."createdAt" AS createdAt,
            s.id AS staffId, s.name AS staffName,
            (SELECT MAX("createdAt") FROM session WHERE "userId" = u.id) AS lastSignIn
       FROM "user" u LEFT JOIN staff s ON s.user_id = u.id ORDER BY u.role, u.name`,
  ).all();
  return c.json({ users: rows.results.map((u: any) => ({ ...u, superAdmin: u.role === 'admin' && !!u.superAdmin, owner: isOwnerEmail(c.env, u.email) })) });
});

admin.post('/users', async (c) => {
  const b: any = await c.req.json().catch(() => null);
  const email = str(b?.email, 254).toLowerCase();
  const name = str(b?.name, 100);
  const level = parseLevel(b?.role);
  const staffId = str(b?.staffId, 64);
  // Only the owner or a super admin can issue a super admin, or choose someone's individual pages.
  if (level === 'super_admin' && !c.get('owner')) return c.json({ error: 'Only the owner or a super admin can issue a super admin login.' }, 403);
  if (Array.isArray(b?.pages) && b.pages.length && !c.get('owner')) return c.json({ error: 'Only the owner or a super admin can choose page access.' }, 403);
  const pages = level === 'super_admin' ? [] : cleanPages(b?.pages, level);
  if (!isEmail(email)) return c.json({ error: 'Enter a valid email address.' }, 400);
  if (!name) return c.json({ error: 'Enter a name.' }, 400);
  if (await c.env.DB.prepare('SELECT 1 FROM "user" WHERE email = ?').bind(email).first()) return c.json({ error: 'A login with that email already exists.' }, 409);
  if (staffId) {
    const s = await c.env.DB.prepare('SELECT user_id FROM staff WHERE id = ?').bind(staffId).first<{ user_id: string | null }>();
    if (!s) return c.json({ error: 'Volunteer not found - save the volunteer first.' }, 404);
    if (s.user_id) return c.json({ error: 'That volunteer already has a login.' }, 409);
  }
  const r = await createLogin(c.env, { email, name, level, staffId: staffId || undefined, pages });
  if (staffId) await bumpRev(c.env);
  await audit(c.env, actor(c), 'user.create', `${email} (${LEVEL_TEXT[level]})${staffId ? ' linked to volunteer' : ''}${pages.length ? ' pages: ' + pages.join(',') : ''}`, clientIp(c), c.get('user').id);
  return c.json(r);
});

// Create logins for every volunteer who has an email but no login yet.
admin.post('/users/bulk', async (c) => {
  const rows = await c.env.DB.prepare(`SELECT id, name, email FROM staff WHERE user_id IS NULL AND email != '' ORDER BY name LIMIT 41`).all<{ id: string; name: string; email: string }>();
  const more = rows.results.length > 40; // password hashing is CPU heavy: do 40 per request
  rows.results.length = Math.min(rows.results.length, 40);
  const created: (Result & { name: string })[] = [];
  const skipped: { name: string; email: string; reason: string }[] = [];
  const seen = new Set<string>();
  for (const s of rows.results) {
    const email = s.email.toLowerCase();
    if (!isEmail(email)) { skipped.push({ name: s.name, email: s.email, reason: 'Invalid email' }); continue; }
    if (seen.has(email)) { skipped.push({ name: s.name, email, reason: 'Duplicate email in list' }); continue; }
    seen.add(email);
    if (await c.env.DB.prepare('SELECT 1 FROM "user" WHERE email = ?').bind(email).first()) { skipped.push({ name: s.name, email, reason: 'Email already has a login' }); continue; }
    created.push({ ...(await createLogin(c.env, { email, name: s.name, level: 'user', staffId: s.id })), name: s.name });
  }
  await bumpRev(c.env);
  await audit(c.env, actor(c), 'user.bulk-create', `${created.length} created, ${skipped.length} skipped`, clientIp(c), c.get('user').id);
  return c.json({ created, skipped, more });
});

type Target = { id: string; name: string; email: string; role: string; superAdmin: number };
async function target(c: any): Promise<Target | Response> {
  const id = c.req.param('id');
  const u = await c.env.DB.prepare('SELECT id, name, email, role, "superAdmin" FROM "user" WHERE id = ?').bind(id).first();
  if (!u) return c.json({ error: 'Login not found.' }, 404);
  // Only the owner may reset, disable, demote or delete the owner's own login.
  if (isOwnerEmail(c.env, u.email) && !isOwner(c.env, c.get('user'))) return c.json({ error: 'Only the portal owner can change the owner login.' }, 403);
  // Only the owner or a super admin may change a super admin's login.
  if (u.role === 'admin' && u.superAdmin && !c.get('owner')) return c.json({ error: 'Only the owner or a super admin can change a super admin login.' }, 403);
  return u;
}
const isSelf = (c: any, id: string) => c.get('user').id === id;

admin.post('/users/:id/reset', async (c) => {
  const u = await target(c); if (u instanceof Response) return u;
  const pw = tempPassword();
  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE account SET password = ?, "updatedAt" = ? WHERE "userId" = ? AND "providerId" = 'credential'`).bind(await hashPassword(pw), nowIso(), u.id),
    c.env.DB.prepare('UPDATE "user" SET "mustChangePassword" = 1, "updatedAt" = ? WHERE id = ?').bind(nowIso(), u.id),
    c.env.DB.prepare('DELETE FROM session WHERE "userId" = ?').bind(u.id),
  ]);
  await audit(c.env, actor(c), 'user.reset-password', u.email, clientIp(c), c.get('user').id);
  return c.json({ email: u.email, tempPassword: pw });
});

admin.post('/users/:id/ban', async (c) => {
  const u = await target(c); if (u instanceof Response) return u;
  if (isSelf(c, u.id)) return c.json({ error: 'You cannot disable your own login.' }, 400);
  const b = await c.req.json().catch(() => ({}));
  const banned = b?.banned !== false;
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE "user" SET banned = ?, "banReason" = ?, "updatedAt" = ? WHERE id = ?').bind(banned ? 1 : 0, banned ? 'Disabled by admin' : null, nowIso(), u.id),
    c.env.DB.prepare('DELETE FROM session WHERE "userId" = ?').bind(u.id),
  ]);
  await audit(c.env, actor(c), banned ? 'user.disable' : 'user.enable', u.email, clientIp(c), c.get('user').id);
  return c.json({ ok: true });
});

admin.post('/users/:id/role', async (c) => {
  const u = await target(c); if (u instanceof Response) return u;
  if (isSelf(c, u.id)) return c.json({ error: 'You cannot change your own role.' }, 400);
  const b = await c.req.json().catch(() => ({}));
  const level = parseLevel(b?.role);
  if (isOwnerEmail(c.env, u.email) && level !== 'admin') return c.json({ error: 'The owner login is always an administrator.' }, 400);
  if ((level === 'super_admin' || levelOf(u) === 'super_admin') && !c.get('owner')) return c.json({ error: 'Only the owner or a super admin can grant or remove super admin.' }, 403);
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE "user" SET role = ?, "superAdmin" = ?, "updatedAt" = ? WHERE id = ?').bind(level === 'user' ? 'user' : 'admin', level === 'super_admin' ? 1 : 0, nowIso(), u.id),
    c.env.DB.prepare('DELETE FROM session WHERE "userId" = ?').bind(u.id),
  ]);
  await audit(c.env, actor(c), 'user.role', `${u.email} -> ${LEVEL_TEXT[level]}`, clientIp(c), c.get('user').id);
  return c.json({ ok: true });
});

// Link a login to a volunteer profile (or unlink it with staffId ''). A profile holds at most one login.
admin.post('/users/:id/link', async (c) => {
  const u = await target(c); if (u instanceof Response) return u;
  const b: any = await c.req.json().catch(() => ({}));
  const staffId = str(b?.staffId, 64);
  let staffName = '';
  if (staffId) {
    const s = await c.env.DB.prepare('SELECT name, user_id FROM staff WHERE id = ?').bind(staffId).first<{ name: string; user_id: string | null }>();
    if (!s) return c.json({ error: 'Volunteer not found.' }, 404);
    if (s.user_id && s.user_id !== u.id) return c.json({ error: 'That volunteer already has a different login.' }, 409);
    staffName = s.name;
  }
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE staff SET user_id = NULL WHERE user_id = ?').bind(u.id),
    ...(staffId ? [c.env.DB.prepare('UPDATE staff SET user_id = ? WHERE id = ?').bind(u.id, staffId)] : []),
  ]);
  await bumpRev(c.env);
  await audit(c.env, actor(c), staffId ? 'user.link' : 'user.unlink', `${u.email}${staffId ? ' -> ' + staffName : ''}`, clientIp(c), c.get('user').id);
  return c.json({ ok: true });
});

// Page access for one login (owner and super admins only, enforced in worker.ts).
// GET /access?user=<id> -> every page, which pages each role already gets, and the pages given to that login directly.
admin.get('/access', async (c) => {
  const rows = (await c.env.DB.prepare(`SELECT page, subject FROM page_access WHERE subject IN ('role:admin', 'role:user')`).all<{ page: string; subject: string }>()).results;
  const byRole = (r: string) => rows.filter((x) => x.subject === `role:${r}` && PAGE_KEYS.has(x.page)).map((x) => x.page);
  const id = str(c.req.query('user'), 64);
  const direct = id ? (await c.env.DB.prepare('SELECT page FROM page_access WHERE subject = ?').bind(`user:${id}`).all<{ page: string }>()).results.map((x) => x.page).filter((k) => PAGE_KEYS.has(k)) : [];
  return c.json({ pages: PAGES, role: { admin: byRole('admin'), user: byRole('user').filter((k) => TEAM_PAGES.has(k)) }, direct });
});

// PUT /access/:id { pages: string[] } -> replaces the pages given to that login directly (on top of what their role gets).
admin.put('/access/:id', async (c) => {
  const u = await target(c); if (u instanceof Response) return u;
  const b: any = await c.req.json().catch(() => ({}));
  const level = levelOf(u);
  const pages = level === 'super_admin' || isOwnerEmail(c.env, u.email) ? [] : cleanPages(b?.pages, level);
  await c.env.DB.batch(pageStmts(c.env, u.id, pages));
  await audit(c.env, actor(c), 'user.pages', `${u.email}: ${pages.join(',') || '(role defaults only)'}`, clientIp(c), c.get('user').id);
  return c.json({ ok: true, pages });
});

admin.delete('/users/:id', async (c) => {
  const u = await target(c); if (u instanceof Response) return u;
  if (isSelf(c, u.id)) return c.json({ error: 'You cannot delete your own login.' }, 400);
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM "user" WHERE id = ?').bind(u.id), // sessions + accounts cascade, staff.user_id -> NULL
    c.env.DB.prepare('DELETE FROM page_access WHERE subject = ?').bind(`user:${u.id}`),
  ]);
  await bumpRev(c.env);
  await audit(c.env, actor(c), 'user.delete', u.email, clientIp(c), c.get('user').id);
  return c.json({ ok: true });
});

admin.get('/pages', async (c) => {
  const rows = (await c.env.DB.prepare('SELECT page, subject FROM page_access').all<{ page: string; subject: string }>()).results;
  const people = (await c.env.DB.prepare(`SELECT id, name, email, role, "superAdmin" FROM "user" WHERE banned = 0 ORDER BY role, name`).all<{ id: string; name: string; email: string; role: string; superAdmin: number }>()).results
    .map((a) => ({ ...a, superAdmin: a.role === 'admin' && !!a.superAdmin, owner: isOwnerEmail(c.env, a.email) || (a.role === 'admin' && !!a.superAdmin) }));
  const admins = people.filter((p) => p.role === 'admin');
  const access = Object.fromEntries(PAGES.map((p) => {
    const subs = rows.filter((r) => r.page === p.key).map((r) => r.subject);
    const users = subs.filter((s) => s.startsWith('user:')).map((s) => s.slice(5));
    const mode = subs.includes('role:user') && subs.includes('role:admin') ? 'all' : subs.includes('role:admin') ? 'admins' : subs.length ? 'selected' : 'owner';
    return [p.key, { mode, users: mode === 'admins' || mode === 'all' ? [] : users }];
  }));
  return c.json({ pages: PAGES, access, admins, people });
});

// Body: { page, mode: 'owner' | 'admins' | 'all' | 'selected', users?: string[] }  ('all' = every login, team pages only)
admin.put('/pages', async (c) => {
  const b: any = await c.req.json().catch(() => null);
  const page = str(b?.page, 40), mode = b?.mode;
  const team = TEAM_PAGES.has(page);
  if (!PAGE_KEYS.has(page) || !['owner', 'admins', 'selected', ...(team ? ['all'] : [])].includes(mode)) return c.json({ error: 'Bad request' }, 400);
  const ids: string[] = mode === 'selected' && Array.isArray(b.users) ? [...new Set<string>(b.users.map((x: unknown) => str(x, 64)).filter(Boolean))].slice(0, 100) : [];
  if (ids.length) {
    const ok = await c.env.DB.prepare(`SELECT id FROM "user" WHERE ${team ? '1 = 1' : "role = 'admin'"} AND id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all<{ id: string }>();
    if (ok.results.length !== ids.length) return c.json({ error: team ? 'Unknown login.' : 'Pick administrators only.' }, 400);
  }
  const subjects = mode === 'all' ? ['role:admin', 'role:user'] : mode === 'admins' ? ['role:admin'] : mode === 'selected' ? ids.map((i) => `user:${i}`) : [];
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM page_access WHERE page = ?').bind(page),
    ...subjects.map((sj) => c.env.DB.prepare('INSERT INTO page_access (page, subject) VALUES (?, ?)').bind(page, sj)),
  ]);
  await audit(c.env, actor(c), 'pages.update', `${page} -> ${mode}${ids.length ? ' (' + ids.length + ')' : ''}`, clientIp(c), c.get('user').id);
  return c.json({ ok: true });
});

admin.get('/audit', async (c) => {
  const rows = await c.env.DB.prepare('SELECT ts, actor, action, detail, ip FROM audit_log ORDER BY id DESC LIMIT 150').all();
  return c.json({ rows: rows.results });
});

admin.post('/backup', async (c) => {
  const key = await runBackup(c.env);
  await audit(c.env, actor(c), 'backup.manual', key, clientIp(c), c.get('user').id);
  return c.json({ key });
});

admin.get('/backups', async (c) => {
  const l = await c.env.FILES.list({ prefix: 'backups/', limit: 100 });
  return c.json({ backups: l.objects.map((o) => ({ key: o.key, size: o.size, uploaded: o.uploaded })).reverse() });
});

admin.get('/backups/download', async (c) => {
  const key = c.req.query('key') || '';
  if (!/^backups\/[0-9T-]{10,30}\.json$/.test(key)) return c.json({ error: 'Bad key' }, 400);
  const o = await c.env.FILES.get(key);
  if (!o) return c.json({ error: 'Not found' }, 404);
  await audit(c.env, actor(c), 'backup.download', key, clientIp(c), c.get('user').id);
  return new Response(o.body, { headers: { 'content-type': 'application/json', 'content-disposition': `attachment; filename="${key.slice(8)}"` } });
});
