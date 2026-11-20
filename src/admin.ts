import { Hono } from 'hono';
import type { AppEnv } from './types';
import { actor, audit, bumpRev, clientIp, isEmail, nowIso, str } from './util';
import { hashPassword, tempPassword } from './password';
import { runBackup } from './backup';
import { mergePeople } from './people';
import { FIXED_PAGES, PAGES, PAGE_KEYS, TEAM_PAGES, fallbackRole, isOwner, isOwnerEmail, parseKeys } from './pages';

export const admin = new Hono<AppEnv>();

type Result = { id: string; email: string; tempPassword: string };

/** What an admin picks when issuing a login. 'super_admin' is stored as role 'admin' + superAdmin = 1. */
export type Level = 'super_admin' | 'admin' | 'user';
export const parseLevel = (v: unknown): Level => (v === 'super_admin' ? 'super_admin' : v === 'admin' ? 'admin' : 'user');
const levelOf = (u: { role: string; superAdmin?: unknown }): Level => (u.role !== 'admin' ? 'user' : u.superAdmin ? 'super_admin' : 'admin');
const LEVEL_TEXT: Record<Level, string> = { super_admin: 'super admin', admin: 'admin', user: 'volunteer' };
const LEVEL_ROLE: Record<Level, string> = { super_admin: 'super_admin', admin: 'administrator', user: 'volunteer' };

/* ------------------------------ access roles ------------------------------ */
type Role = { id: string; name: string; description: string; admin: number; pages: string; builtin: number; sort: number };
/** Permissions that hand out power over other people; only someone with the 'roles' permission can give or take a role holding one. */
const POWER = new Set(['roles', 'fields', 'tags', 'backups', 'impersonate']);
const roleKeys = (r: Role) => parseKeys(r.pages);
const isPowerRole = (r: Role) => r.id === 'super_admin' || roleKeys(r).some((k) => k === '*' || POWER.has(k));
async function allRoles(env: AppEnv['Bindings']) {
  return (await env.DB.prepare('SELECT * FROM access_roles ORDER BY sort, name').all<Role>()).results;
}
/** Roles someone holds (their login type's built-in role if none are assigned). */
async function rolesOf(env: AppEnv['Bindings'], u: { id: string; role: string; superAdmin?: unknown }) {
  const ids = (await env.DB.prepare('SELECT role_id FROM user_roles WHERE user_id = ?').bind(u.id).all<{ role_id: string }>()).results.map((r) => r.role_id);
  return ids.length ? ids : [fallbackRole(u)];
}
/** Login type that follows from a set of roles: administrator if any role is an admin role; super admin if Super admin is one. */
const levelFor = (ids: string[], roles: Role[]): Level => (ids.includes('super_admin') ? 'super_admin' : ids.some((id) => roles.find((r) => r.id === id)?.admin) ? 'admin' : 'user');
/**
 * Checks a change of roles for one person. Returns an error message, or null when allowed.
 * Super admin can only be given or taken by the owner or a super admin; other powerful roles need the 'roles' permission.
 */
function checkRoleChange(c: any, before: string[], after: string[], roles: Role[]): string | null {
  if (after.some((id) => !roles.some((r) => r.id === id))) return 'Unknown role.';
  const changed = [...before.filter((x) => !after.includes(x)), ...after.filter((x) => !before.includes(x))];
  if (changed.includes('super_admin') && !c.get('owner')) return 'Only the owner or a super admin can give or remove Super admin.';
  if (changed.some((id) => isPowerRole(roles.find((r) => r.id === id)!)) && !c.get('pages').has('roles')) return 'Only someone who can manage access roles can give or remove that role.';
  return null;
}
const cleanRoleIds = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.map((x) => str(x, 64)).filter(Boolean))].slice(0, 20) : []);
const roleStmts = (env: AppEnv['Bindings'], userId: string, ids: string[]) => [
  env.DB.prepare('DELETE FROM user_roles WHERE user_id = ?').bind(userId),
  ...ids.map((r) => env.DB.prepare('INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)').bind(userId, r)),
];

admin.get('/roles', async (c) => {
  const P = c.get('pages');
  if (!P.has('users') && !P.has('roles')) return c.json({ error: 'You do not have access to this page.' }, 403);
  const roles = await allRoles(c.env);
  const counts = (await c.env.DB.prepare('SELECT role_id, COUNT(*) AS n FROM user_roles GROUP BY role_id').all<{ role_id: string; n: number }>()).results;
  return c.json({
    pages: PAGES,
    can_edit: P.has('roles'),
    roles: roles.map((r) => ({ ...r, pages: roleKeys(r), admin: !!r.admin, builtin: !!r.builtin, power: isPowerRole(r), members: counts.find((x) => x.role_id === r.id)?.n || 0 })),
  });
});
admin.use('/roles/*', async (c, next) => (c.get('pages').has('roles') ? next() : c.json({ error: 'Only someone who can manage access roles can do this.' }, 403)));
admin.post('/roles/save', async (c) => {
  const b: any = await c.req.json().catch(() => ({}));
  const name = str(b.name, 60);
  if (!name) return c.json({ error: 'Enter a role name.' }, 400);
  const id = str(b.id, 64);
  const ex = id ? await c.env.DB.prepare('SELECT * FROM access_roles WHERE id = ?').bind(id).first<Role>() : null;
  if (id && !ex) return c.json({ error: 'Role not found.' }, 404);
  if (ex?.id === 'super_admin') return c.json({ error: 'Super admin always has everything and cannot be changed.' }, 400);
  // Built-in roles keep their login type; the Volunteer role stays a volunteer role.
  const isAdmin = ex?.builtin ? !!ex.admin : !!b.admin;
  const pages = (Array.isArray(b.pages) ? [...new Set(b.pages.map((x: unknown) => str(x, 40)))] as string[] : []).filter((k) => PAGE_KEYS.has(k) && !FIXED_PAGES.has(k) && (isAdmin || TEAM_PAGES.has(k)));
  // Adding a power to a role (or editing a role that has one) needs the owner or a super admin, so the 'roles' permission cannot be self-escalated into more.
  if ((pages.some((k) => POWER.has(k)) || (ex && roleKeys(ex).some((k) => POWER.has(k)))) && !c.get('owner')) return c.json({ error: 'Only the owner or a super admin can give a role the access roles, Field Library, backups or Sign in as permissions.' }, 403);
  const rid = ex ? ex.id : 'r_' + crypto.randomUUID().replace(/-/g, '').slice(0, 12);
  const sort = Number.isFinite(Number(b.sort)) ? Math.round(Number(b.sort)) : 10;
  await c.env.DB.prepare(
    `INSERT INTO access_roles (id, name, description, admin, pages, builtin, sort, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, datetime('now'))
     ON CONFLICT(id) DO UPDATE SET name = excluded.name, description = excluded.description, admin = excluded.admin, pages = excluded.pages, sort = excluded.sort, updated_at = excluded.updated_at`,
  ).bind(rid, name, str(b.description, 300), isAdmin ? 1 : 0, JSON.stringify(pages), sort).run();
  // A role switching between admin and volunteer changes its holders' login type.
  if (ex && !!ex.admin !== isAdmin) await syncHolders(c.env, rid);
  await audit(c.env, actor(c), ex ? 'role.update' : 'role.create', `${name}: ${pages.join(',') || '(no pages)'}${isAdmin ? ' [admin]' : ''}`, clientIp(c), c.get('user').id);
  return c.json({ id: rid });
});
admin.delete('/roles/:rid', async (c) => {
  const r = await c.env.DB.prepare('SELECT * FROM access_roles WHERE id = ?').bind(c.req.param('rid')).first<Role>();
  if (!r) return c.json({ error: 'Role not found.' }, 404);
  if (r.builtin) return c.json({ error: 'Built-in roles cannot be deleted.' }, 400);
  if (roleKeys(r).some((k) => POWER.has(k)) && !c.get('owner')) return c.json({ error: 'Only the owner or a super admin can delete that role.' }, 403);
  const holders = (await c.env.DB.prepare('SELECT user_id FROM user_roles WHERE role_id = ?').bind(r.id).all<{ user_id: string }>()).results.map((x) => x.user_id);
  await c.env.DB.prepare('DELETE FROM access_roles WHERE id = ?').bind(r.id).run(); // user_roles cascade
  for (const u of holders) await syncLogin(c.env, u);
  await audit(c.env, actor(c), 'role.delete', r.name, clientIp(c), c.get('user').id);
  return c.json({ ok: true });
});
/** Brings a login's role/superAdmin columns in line with the roles they hold; signs them out if that changed. */
async function syncLogin(env: AppEnv['Bindings'], userId: string) {
  const u = await env.DB.prepare('SELECT id, email, role, "superAdmin" FROM "user" WHERE id = ?').bind(userId).first<{ id: string; email: string; role: string; superAdmin: number }>();
  if (!u || isOwnerEmail(env, u.email)) return;
  const ids = (await env.DB.prepare('SELECT role_id FROM user_roles WHERE user_id = ?').bind(userId).all<{ role_id: string }>()).results.map((r) => r.role_id);
  if (!ids.length) { await env.DB.prepare("INSERT INTO user_roles (user_id, role_id) VALUES (?, 'volunteer')").bind(userId).run(); ids.push('volunteer'); }
  const lv = levelFor(ids, await allRoles(env));
  const role = lv === 'user' ? 'user' : 'admin', sup = lv === 'super_admin' ? 1 : 0;
  if (role === u.role && sup === (u.superAdmin ? 1 : 0)) return;
  await env.DB.batch([
    env.DB.prepare('UPDATE "user" SET role = ?, "superAdmin" = ?, "updatedAt" = ? WHERE id = ?').bind(role, sup, nowIso(), userId),
    env.DB.prepare('DELETE FROM session WHERE "userId" = ?').bind(userId),
  ]);
}
async function syncHolders(env: AppEnv['Bindings'], roleId: string) {
  for (const r of (await env.DB.prepare('SELECT user_id FROM user_roles WHERE role_id = ?').bind(roleId).all<{ user_id: string }>()).results) await syncLogin(env, r.user_id);
}

/** Cleans a list of page keys for one login: known pages only, and team pages only for volunteers. */
export function cleanPages(v: unknown, level: Level): string[] {
  if (!Array.isArray(v)) return [];
  return [...new Set(v.map((x) => str(x, 40)))].filter((k) => PAGE_KEYS.has(k) && !FIXED_PAGES.has(k) && (level !== 'user' || TEAM_PAGES.has(k)));
}
const pageStmts = (env: AppEnv['Bindings'], id: string, pages: string[]) => [
  env.DB.prepare('DELETE FROM page_access WHERE subject = ?').bind(`user:${id}`),
  ...pages.map((p) => env.DB.prepare('INSERT INTO page_access (page, subject) VALUES (?, ?)').bind(p, `user:${id}`)),
];

async function createLogin(env: AppEnv['Bindings'], o: { email: string; name: string; level: Level; staffId?: string; pages?: string[]; roles?: string[] }): Promise<Result> {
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
  stmts.push(...roleStmts(env, id, o.roles?.length ? o.roles : [LEVEL_ROLE[o.level]]));
  await env.DB.batch(stmts);
  return { id, email: o.email, tempPassword: pw };
}

admin.get('/users', async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT u.id, u.name, u.email, u.role, u."superAdmin" AS superAdmin, u.banned, u."mustChangePassword" AS mustChange, u."twoFactorEnabled" AS twoFactor, u."mfaRequired" AS mfaReq, u."createdAt" AS createdAt,
            s.id AS staffId, s.name AS staffName,
            (SELECT MAX("createdAt") FROM session WHERE "userId" = u.id) AS lastSignIn
       FROM "user" u LEFT JOIN staff s ON s.user_id = u.id ORDER BY u.role, u.name`,
  ).all();
  const ur = (await c.env.DB.prepare('SELECT user_id, role_id FROM user_roles').all<{ user_id: string; role_id: string }>()).results;
  return c.json({ users: rows.results.map((u: any) => {
    const mine = ur.filter((x) => x.user_id === u.id).map((x) => x.role_id);
    const owner = isOwnerEmail(c.env, u.email), superAdmin = u.role === 'admin' && !!u.superAdmin;
    return { ...u, twoFactor: !!u.twoFactor, mfaRequired: owner || superAdmin || !!u.mfaReq, mfaReq: undefined, superAdmin, owner: isOwnerEmail(c.env, u.email), roles: mine.length ? mine : [fallbackRole(u)] };
  }) });
});

admin.post('/users', async (c) => {
  const b: any = await c.req.json().catch(() => null);
  const email = str(b?.email, 254).toLowerCase();
  const name = str(b?.name, 100);
  const roles = await allRoles(c.env);
  // Either a list of access roles (People -> Add person) or a single login type (older callers).
  const roleIds = Array.isArray(b?.roles) ? cleanRoleIds(b.roles) : [LEVEL_ROLE[parseLevel(b?.role)]];
  if (!roleIds.length) return c.json({ error: 'Choose at least one role.' }, 400);
  const level = levelFor(roleIds, roles);
  const staffId = str(b?.staffId, 64);
  if (level === 'super_admin' && !c.get('owner')) return c.json({ error: 'Only the owner or a super admin can issue a super admin login.' }, 403);
  const why = checkRoleChange(c, [], roleIds, roles);
  if (why) return c.json({ error: why }, 403);
  // Extra pages on top of their roles need the access roles permission.
  if (Array.isArray(b?.pages) && b.pages.length && !c.get('pages').has('roles')) return c.json({ error: 'Only someone who can manage access roles can choose extra pages.' }, 403);
  const pages = level === 'super_admin' ? [] : cleanPages(b?.pages, level);
  if (!isEmail(email)) return c.json({ error: 'Enter a valid email address.' }, 400);
  if (!name) return c.json({ error: 'Enter a name.' }, 400);
  if (await c.env.DB.prepare('SELECT 1 FROM "user" WHERE email = ?').bind(email).first()) return c.json({ error: 'A login with that email already exists.' }, 409);
  if (staffId) {
    const s = await c.env.DB.prepare('SELECT user_id FROM staff WHERE id = ?').bind(staffId).first<{ user_id: string | null }>();
    if (!s) return c.json({ error: 'Volunteer not found - save the volunteer first.' }, 404);
    if (s.user_id) return c.json({ error: 'That volunteer already has a login.' }, 409);
  }
  const r = await createLogin(c.env, { email, name, level, staffId: staffId || undefined, pages, roles: roleIds });
  if (staffId) await bumpRev(c.env);
  await audit(c.env, actor(c), 'user.create', `${email} (${roleIds.map((id) => roles.find((x) => x.id === id)?.name || id).join(', ')})${staffId ? ' linked to volunteer' : ''}${pages.length ? ' pages: ' + pages.join(',') : ''}`, clientIp(c), c.get('user').id);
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
  // Someone holding a powerful role (access roles, backups, Sign in as...) can only be reset, disabled, re-roled or deleted
  // by someone who can manage access roles; otherwise a 'users' admin could reset their password and sign in as them.
  if (!c.get('owner') && !c.get('pages').has('roles')) {
    const roles = await allRoles(c.env);
    if ((await rolesOf(c.env, u)).some((id) => { const r = roles.find((x) => x.id === id); return r && isPowerRole(r); })) {
      return c.json({ error: 'Only someone who can manage access roles can change this login.' }, 403);
    }
  }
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

// Lost phone: switch two-step sign-in off for a login and sign it out everywhere. If it is required they must set it up again
// straight after their next sign-in. Their password is untouched (reset that separately if it may be known to someone else).
admin.post('/users/:id/mfa-reset', async (c) => {
  const u = await target(c); if (u instanceof Response) return u;
  if (isSelf(c, u.id)) return c.json({ error: 'Use Account > Two-step sign-in to change your own.' }, 400);
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM "twoFactor" WHERE "userId" = ?').bind(u.id),
    c.env.DB.prepare('UPDATE "user" SET "twoFactorEnabled" = 0, "updatedAt" = ? WHERE id = ?').bind(nowIso(), u.id),
    c.env.DB.prepare('DELETE FROM session WHERE "userId" = ?').bind(u.id),
    c.env.DB.prepare('DELETE FROM verification WHERE value = ?').bind(u.id), // any half-finished sign-in challenge
  ]);
  await audit(c.env, actor(c), 'user.mfa-reset', u.email, clientIp(c), c.get('user').id);
  return c.json({ ok: true });
});

// Make two-step sign-in compulsory (or optional again) for one login. The owner and super admins are always required.
admin.post('/users/:id/mfa-require', async (c) => {
  const u = await target(c); if (u instanceof Response) return u;
  const b: any = await c.req.json().catch(() => ({}));
  const on = b?.required !== false;
  await c.env.DB.prepare('UPDATE "user" SET "mfaRequired" = ?, "updatedAt" = ? WHERE id = ?').bind(on ? 1 : 0, nowIso(), u.id).run();
  await audit(c.env, actor(c), on ? 'user.mfa-require' : 'user.mfa-optional', u.email, clientIp(c), c.get('user').id);
  return c.json({ ok: true });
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
  const why = checkRoleChange(c, await rolesOf(c.env, u), [LEVEL_ROLE[level]], await allRoles(c.env));
  if (why) return c.json({ error: why }, 403);
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE "user" SET role = ?, "superAdmin" = ?, "updatedAt" = ? WHERE id = ?').bind(level === 'user' ? 'user' : 'admin', level === 'super_admin' ? 1 : 0, nowIso(), u.id),
    c.env.DB.prepare('DELETE FROM session WHERE "userId" = ?').bind(u.id),
    ...roleStmts(c.env, u.id, [LEVEL_ROLE[level]]),
  ]);
  await audit(c.env, actor(c), 'user.role', `${u.email} -> ${LEVEL_TEXT[level]}`, clientIp(c), c.get('user').id);
  return c.json({ ok: true });
});

// PUT /users/:id/roles { roles: string[] } -> the access roles this person holds (one or more).
admin.put('/users/:id/roles', async (c) => {
  const u = await target(c); if (u instanceof Response) return u;
  if (isSelf(c, u.id)) return c.json({ error: 'You cannot change your own roles.' }, 400);
  if (isOwnerEmail(c.env, u.email)) return c.json({ error: 'The owner always has everything.' }, 400);
  const b: any = await c.req.json().catch(() => ({}));
  const ids = cleanRoleIds(b?.roles);
  if (!ids.length) return c.json({ error: 'Choose at least one role.' }, 400);
  const roles = await allRoles(c.env);
  const why = checkRoleChange(c, await rolesOf(c.env, u), ids, roles);
  if (why) return c.json({ error: why }, 403);
  await c.env.DB.batch(roleStmts(c.env, u.id, ids));
  await syncLogin(c.env, u.id);
  await audit(c.env, actor(c), 'user.roles', `${u.email} -> ${ids.map((id) => roles.find((x) => x.id === id)?.name || id).join(', ')}`, clientIp(c), c.get('user').id);
  return c.json({ ok: true, level: levelFor(ids, roles) });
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
  const id = str(c.req.query('user'), 64);
  const direct = id ? (await c.env.DB.prepare('SELECT page FROM page_access WHERE subject = ?').bind(`user:${id}`).all<{ page: string }>()).results.map((x) => x.page).filter((k) => PAGE_KEYS.has(k)) : [];
  return c.json({ pages: PAGES, direct });
});

// PUT /access/:id { pages: string[] } -> replaces the pages given to that login directly (on top of what their role gets).
admin.put('/access/:id', async (c) => {
  const u = await target(c); if (u instanceof Response) return u;
  const b: any = await c.req.json().catch(() => ({}));
  const level = levelOf(u);
  const pages = level === 'super_admin' || isOwnerEmail(c.env, u.email) ? [] : cleanPages(b?.pages, level);
  // Power pages (access roles, Field/Tag library, backups, Sign in as) can only be handed out or taken back by the owner or a super admin,
  // and nobody edits their own access. Without this, anyone holding 'roles' could give themselves backups or Sign in as.
  const cur = (await c.env.DB.prepare('SELECT page FROM page_access WHERE subject = ?').bind(`user:${u.id}`).all<{ page: string }>()).results.map((x) => x.page);
  const changedPowers = [...cur.filter((k) => !pages.includes(k)), ...pages.filter((k) => !cur.includes(k))].filter((k) => POWER.has(k));
  if (changedPowers.length && !c.get('owner')) return c.json({ error: 'Only the owner or a super admin can give or remove the access roles, Field Library, Tag Library, backups or Sign in as permissions.' }, 403);
  if (isSelf(c, u.id) && !c.get('owner')) return c.json({ error: 'You cannot change your own access.' }, 400);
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

// Merge a duplicate into another person (super admins and the owner only). { keep: staffId, drop: staffId } or { keep, dropUser: loginId }.
admin.post('/people/merge', async (c) => {
  const b: any = await c.req.json().catch(() => ({}));
  const u = c.get('user');
  const r = await mergePeople(c.env, { id: u.id, owner: c.get('owner'), primaryOwner: isOwner(c.env, u) }, str(b.keep, 64), { staffId: str(b.drop, 64) || undefined, userId: str(b.dropUser, 64) || undefined });
  if ('error' in r) return c.json({ error: r.error }, r.status as 400);
  await audit(c.env, actor(c), 'people.merge', `${r.removed} -> ${r.kept} (${r.shifts} shift(s))`, clientIp(c), u.id);
  return c.json({ ok: true, ...r });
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
