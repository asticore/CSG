import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PAGE_KEYS, pagesFor } from '../src/pages';
import type { AuthUser, Env } from '../src/types';
import { buildApp, grant, reset, startEnv } from './helpers';

let env: Env, dispose: () => Promise<void>, call: ReturnType<typeof buildApp>;
beforeAll(async () => {
  ({ env, dispose } = await startEnv());
  call = buildApp(env);
});
afterAll(() => dispose());
beforeEach(async () => {
  await reset(env);
  await grant(env, 'role:admin', 'users'); // ordinary admins can issue logins
  await grant(env, 'role:admin', 'roster');
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO staff (id, name, email, data) VALUES ('s1', 'Sam Volunteer', 'sam@example.com', '{}')`),
    env.DB.prepare(`INSERT INTO staff (id, name, email, data) VALUES ('s2', 'Kim Volunteer', 'kim@example.com', '{}')`),
  ]);
});

const loginRow = (email: string) =>
  env.DB.prepare('SELECT id, role, "superAdmin", "mustChangePassword" FROM "user" WHERE email = ?').bind(email).first<{ id: string; role: string; superAdmin: number; mustChangePassword: number }>();
const staffLogin = async (id: string) => (await env.DB.prepare('SELECT user_id FROM staff WHERE id = ?').bind(id).first<{ user_id: string | null }>())?.user_id ?? null;
const directPages = async (id: string) =>
  (await env.DB.prepare('SELECT page FROM page_access WHERE subject = ? ORDER BY page').bind(`user:${id}`).all<{ page: string }>()).results.map((r) => r.page);
const asUser = async (id: string) => (await env.DB.prepare('SELECT id, name, email, role, "superAdmin" FROM "user" WHERE id = ?').bind(id).first<AuthUser>())!;

describe('issuing logins', () => {
  it('issues a volunteer login linked to their profile, with a temporary password and chosen team pages', async () => {
    const r = await call('POST', '/api/admin/users', 'owner', { body: { name: 'Sam', email: 'sam@example.com', role: 'user', staffId: 's1', pages: ['events', 'users', 'roster'] } });
    expect(r.status).toBe(200);
    expect(r.json.tempPassword).toMatch(/^[A-Za-z2-9]{16}$/);
    const u = (await loginRow('sam@example.com'))!;
    expect(u).toMatchObject({ role: 'user', superAdmin: 0, mustChangePassword: 1 });
    expect(await staffLogin('s1')).toBe(u.id);
    // 'users' is admin-only, so a volunteer cannot be given it
    expect(await directPages(u.id)).toEqual(['events', 'roster']);
    expect([...(await pagesFor(env, await asUser(u.id)))].sort()).toEqual(['events', 'gate', 'roster', 'training']);
  });

  it('refuses to link a profile that already has a login', async () => {
    await call('POST', '/api/admin/users', 'owner', { body: { name: 'Sam', email: 'sam@example.com', role: 'user', staffId: 's1' } });
    const r = await call('POST', '/api/admin/users', 'owner', { body: { name: 'Sam 2', email: 'sam2@example.com', role: 'user', staffId: 's1' } });
    expect(r.status).toBe(409);
  });

  it('lets the owner issue a super admin, who then has every page', async () => {
    const r = await call('POST', '/api/admin/users', 'owner', { body: { name: 'Sue', email: 'sue@example.com', role: 'super_admin' } });
    expect(r.status).toBe(200);
    const u = (await loginRow('sue@example.com'))!;
    expect(u).toMatchObject({ role: 'admin', superAdmin: 1 });
    expect(await pagesFor(env, await asUser(u.id))).toEqual(PAGE_KEYS);
  });

  it('lets a super admin issue another super admin', async () => {
    await env.DB.prepare(`UPDATE "user" SET "superAdmin" = 1 WHERE id = 'admin'`).run();
    const r = await call('POST', '/api/admin/users', 'admin', { body: { name: 'Sue', email: 'sue@example.com', role: 'super_admin' } });
    expect(r.status).toBe(200);
  });

  it('stops an ordinary admin issuing a super admin or choosing pages', async () => {
    expect((await call('POST', '/api/admin/users', 'admin', { body: { name: 'Sue', email: 'sue@example.com', role: 'super_admin' } })).status).toBe(403);
    expect((await call('POST', '/api/admin/users', 'admin', { body: { name: 'Sue', email: 'sue@example.com', role: 'admin', pages: ['settings'] } })).status).toBe(403);
    expect(await loginRow('sue@example.com')).toBeNull();
    // but can still issue a plain admin or volunteer login
    expect((await call('POST', '/api/admin/users', 'admin', { body: { name: 'Al', email: 'al@example.com', role: 'admin' } })).status).toBe(200);
  });

  it('keeps volunteers out of the logins API', async () => {
    expect((await call('POST', '/api/admin/users', 'vol', { body: { name: 'X', email: 'x@example.com', role: 'super_admin' } })).status).toBe(403);
  });
});

describe('changing roles', () => {
  it('only the owner or a super admin can grant or remove super admin', async () => {
    expect((await call('POST', '/api/admin/users/vol/role', 'admin', { body: { role: 'super_admin' } })).status).toBe(403);
    expect((await call('POST', '/api/admin/users/vol/role', 'owner', { body: { role: 'super_admin' } })).status).toBe(200);
    expect(await asUser('vol')).toMatchObject({ role: 'admin', superAdmin: 1 });
    // an ordinary admin cannot touch a super admin's login at all
    for (const [m, p, body] of [['POST', '/api/admin/users/vol/role', { role: 'user' }], ['POST', '/api/admin/users/vol/reset', {}], ['POST', '/api/admin/users/vol/ban', {}], ['DELETE', '/api/admin/users/vol', undefined]] as const) {
      expect((await call(m, p, 'admin', { body })).status).toBe(403);
    }
    expect((await call('POST', '/api/admin/users/vol/role', 'owner', { body: { role: 'user' } })).status).toBe(200);
    expect(await asUser('vol')).toMatchObject({ role: 'user', superAdmin: 0 });
  });

  it('nobody but the owner can change the owner login, and it stays an administrator', async () => {
    await env.DB.prepare(`UPDATE "user" SET "superAdmin" = 1 WHERE id = 'admin'`).run();
    expect((await call('POST', '/api/admin/users/owner/role', 'admin', { body: { role: 'user' } })).status).toBe(403);
    expect((await call('PUT', '/api/admin/access/owner', 'admin', { body: { pages: [] } })).status).toBe(403);
  });
});

describe('per-login page access', () => {
  it('owner sets exactly which extra pages a login gets', async () => {
    // training_admin cannot be handed out: only super admins create training
    let r = await call('PUT', '/api/admin/access/admin', 'owner', { body: { pages: ['settings', 'users', 'training_admin', 'nope'] } });
    expect(r.status).toBe(200);
    expect(await directPages('admin')).toEqual(['settings', 'users']);
    r = await call('GET', '/api/admin/access?user=admin', 'owner');
    expect(r.json.direct.sort()).toEqual(['settings', 'users']);
    expect(r.json.pages.some((p: any) => p.key === 'roles' && p.perm)).toBe(true);
    // replacing the list removes pages that are no longer ticked
    await call('PUT', '/api/admin/access/admin', 'owner', { body: { pages: ['settings'] } });
    expect(await directPages('admin')).toEqual(['settings']);
  });

  it('is off limits to ordinary admins', async () => {
    expect((await call('GET', '/api/admin/access?user=vol', 'admin')).status).toBe(403);
    expect((await call('PUT', '/api/admin/access/vol', 'admin', { body: { pages: ['roster'] } })).status).toBe(403);
  });

  it('a super admin can set page access too', async () => {
    await env.DB.prepare(`UPDATE "user" SET "superAdmin" = 1 WHERE id = 'admin'`).run();
    expect((await call('PUT', '/api/admin/access/vol', 'admin', { body: { pages: ['roster', 'settings'] } })).status).toBe(200);
    expect(await directPages('vol')).toEqual(['roster']); // settings is admin-only
  });
});

describe('linking a login to a volunteer profile', () => {
  it('links, moves and unlinks', async () => {
    expect((await call('POST', '/api/admin/users/vol/link', 'admin', { body: { staffId: 's1' } })).status).toBe(200);
    expect(await staffLogin('s1')).toBe('vol');
    expect((await call('POST', '/api/admin/users/vol/link', 'admin', { body: { staffId: 's2' } })).status).toBe(200);
    expect(await staffLogin('s1')).toBeNull();
    expect(await staffLogin('s2')).toBe('vol');
    expect((await call('POST', '/api/admin/users/vol/link', 'admin', { body: { staffId: '' } })).status).toBe(200);
    expect(await staffLogin('s2')).toBeNull();
  });

  it('refuses a profile that belongs to another login', async () => {
    await call('POST', '/api/admin/users/vol/link', 'admin', { body: { staffId: 's1' } });
    expect((await call('POST', '/api/admin/users/vol2/link', 'admin', { body: { staffId: 's1' } })).status).toBe(409);
    expect(await staffLogin('s1')).toBe('vol');
  });
});
