import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pagesFor } from '../src/pages';
import type { AuthUser, Env } from '../src/types';
import { addEvent, buildApp, grant, HOUR, reset, startEnv } from './helpers';

let env: Env, dispose: () => Promise<void>, call: ReturnType<typeof buildApp>;
beforeAll(async () => {
  ({ env, dispose } = await startEnv());
  call = buildApp(env);
});
afterAll(() => dispose());
beforeEach(async () => {
  await reset(env);
  await grant(env, 'role:admin', 'users');
  await grant(env, 'role:admin', 'roster');
  await grant(env, 'role:admin', 'training_admin');
  await grant(env, 'role:user', 'training');
});

const asUser = async (id: string) => (await env.DB.prepare('SELECT id, name, email, role, "superAdmin" FROM "user" WHERE id = ?').bind(id).first<AuthUser>())!;
const pages = async (id: string) => [...(await pagesFor(env, await asUser(id)))].sort();
const rolesOf = async (id: string) => (await env.DB.prepare('SELECT role_id FROM user_roles WHERE user_id = ? ORDER BY role_id').bind(id).all<{ role_id: string }>()).results.map((r) => r.role_id);
async function makeRole(by: string, body: Record<string, unknown>) {
  const r = await call('POST', '/api/admin/roles/save', by, { body });
  return r;
}

describe('access roles', () => {
  it('falls back to the built-in role for people with no roles (as after the migration)', async () => {
    // training_admin is for super admins only now, and everyone always has training
    expect(await pages('admin')).toEqual(['roster', 'training', 'users']);
    expect(await pages('vol')).toEqual(['gate', 'training']);
  });

  it('only people with the access roles permission can create roles; the owner can', async () => {
    expect((await makeRole('admin', { name: 'R&A team', pages: ['checkin'] })).status).toBe(403);
    const r = await makeRole('owner', { name: 'R&A team', pages: ['checkin', 'settings'] });
    expect(r.status).toBe(200);
    // a volunteer role cannot hold admin-only pages
    const row = await env.DB.prepare('SELECT admin, pages FROM access_roles WHERE id = ?').bind(r.json.id).first<{ admin: number; pages: string }>();
    expect(row).toEqual({ admin: 0, pages: '["checkin"]' });
  });

  it('gives the union of several roles', async () => {
    const ra = (await makeRole('owner', { name: 'R&A', pages: ['checkin'] })).json.id;
    const prot = (await makeRole('owner', { name: 'Protectors', pages: ['events', 'gate'] })).json.id;
    expect((await call('PUT', '/api/admin/users/vol/roles', 'admin', { body: { roles: [ra, prot] } })).status).toBe(200);
    expect(await rolesOf('vol')).toEqual([ra, prot].sort());
    expect(await pages('vol')).toEqual(['checkin', 'events', 'gate', 'training']);
    expect((await asUser('vol')).role).toBe('user');
  });

  it('issues a login with the roles picked when adding a person', async () => {
    const ra = (await makeRole('owner', { name: 'R&A', pages: ['checkin'] })).json.id;
    const r = await call('POST', '/api/admin/users', 'admin', { body: { name: 'Pat', email: 'pat@example.com', roles: ['volunteer', ra] } });
    expect(r.status).toBe(200);
    expect(await rolesOf(r.json.id)).toEqual([ra, 'volunteer'].sort());
    expect(await pages(r.json.id)).toEqual(['checkin', 'gate', 'training']);
    expect((await call('POST', '/api/admin/users', 'admin', { body: { name: 'Q', email: 'q@example.com', roles: [] } })).status).toBe(400);
    expect((await call('POST', '/api/admin/users', 'admin', { body: { name: 'Q', email: 'q@example.com', roles: ['nope'] } })).status).toBe(403);
  });

  it('an admin role makes the login an administrator, and taking it away makes them a volunteer again', async () => {
    expect((await call('PUT', '/api/admin/users/vol/roles', 'admin', { body: { roles: ['administrator'] } })).status).toBe(200);
    expect((await asUser('vol')).role).toBe('admin');
    expect(await pages('vol')).toContain('users');
    expect((await call('PUT', '/api/admin/users/vol/roles', 'admin', { body: { roles: ['volunteer'] } })).status).toBe(200);
    expect((await asUser('vol')).role).toBe('user');
  });

  it('keeps powers granular: only the owner or a super admin can put powers in a role or give Super admin', async () => {
    // owner makes a role that may manage roles but nothing else powerful
    const mgr = (await makeRole('owner', { name: 'Role manager', admin: true, pages: ['roles', 'users'] })).json.id;
    await call('PUT', '/api/admin/users/admin/roles', 'owner', { body: { roles: [mgr] } });
    expect(await pages('admin')).toEqual(['roles', 'training', 'users']);
    // the role manager can create ordinary roles but not hand out backups, and cannot give Super admin
    expect((await makeRole('admin', { name: 'Team', pages: ['gate'] })).status).toBe(200);
    expect((await makeRole('admin', { name: 'Sneaky', admin: true, pages: ['backups'] })).status).toBe(403);
    expect((await call('PUT', '/api/admin/users/vol/roles', 'admin', { body: { roles: ['super_admin'] } })).status).toBe(403);
    // an ordinary admin (users page only) cannot give a role that holds a power
    await call('PUT', '/api/admin/users/vol2/roles', 'owner', { body: { roles: ['administrator'] } });
    expect((await call('PUT', '/api/admin/users/vol/roles', 'vol2', { body: { roles: [mgr] } })).status).toBe(403);
    // the owner can give Super admin, which gives everything
    expect((await call('PUT', '/api/admin/users/vol/roles', 'owner', { body: { roles: ['super_admin'] } })).status).toBe(200);
    expect(await asUser('vol')).toMatchObject({ role: 'admin', superAdmin: 1 });
    expect(await pages('vol')).toContain('backups');
  });

  it('protects built-in roles and moves people off a deleted role', async () => {
    expect((await makeRole('owner', { id: 'super_admin', name: 'X', pages: [] })).status).toBe(400);
    expect((await call('DELETE', '/api/admin/roles/volunteer', 'owner')).status).toBe(400);
    const tmp = (await makeRole('owner', { name: 'Temp', pages: ['roster'] })).json.id;
    await call('PUT', '/api/admin/users/vol/roles', 'owner', { body: { roles: [tmp] } });
    expect((await call('DELETE', `/api/admin/roles/${tmp}`, 'owner')).status).toBe(200);
    expect(await rolesOf('vol')).toEqual(['volunteer']);
  });

  it('lists roles for people who can issue logins, with who holds them', async () => {
    await call('PUT', '/api/admin/users/vol/roles', 'owner', { body: { roles: ['volunteer'] } });
    const r = await call('GET', '/api/admin/roles', 'admin');
    expect(r.status).toBe(200);
    expect(r.json.can_edit).toBe(false);
    expect(r.json.roles.find((x: any) => x.id === 'volunteer').members).toBe(1);
    expect((await call('GET', '/api/admin/users', 'admin')).json.users.find((u: any) => u.id === 'vol2').roles).toEqual(['volunteer']);
    expect((await call('GET', '/api/admin/roles', 'vol')).status).toBe(403);
  });
});

describe('training for groups of people', () => {
  const save = (body: Record<string, unknown>) => call('POST', '/api/training-admin', 'owner', { body: { quiz: [], ...body } });
  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO staff (id, name, user_id, data) VALUES ('s1', 'Vol', 'vol', '{"type":"Casual","tags":["Driver"]}')`),
      env.DB.prepare(`INSERT INTO staff (id, name, user_id, data) VALUES ('s2', 'Vol2', 'vol2', '{}')`),
    ]);
  });
  const titles = async (who: string) => (await call('GET', '/api/training', who)).json.modules.map((m: any) => m.title).sort();

  it('shows each module only to the groups it is for', async () => {
    await save({ id: 'all', title: 'Everyone' });
    await save({ id: 'drv', title: 'Drivers', audience: ['tag:driver'] });
    await save({ id: 'cas', title: 'Casuals', audience: ['type:Casual'] });
    await save({ id: 'ra', title: 'R&A heads', audience: ['event:ra_head'] });
    await save({ id: 'vols', title: 'Volunteer role', audience: ['arole:volunteer'] });
    expect(await titles('vol')).toEqual(['Casuals', 'Drivers', 'Everyone', 'Volunteer role']);
    expect(await titles('vol2')).toEqual(['Everyone', 'Volunteer role']);
    await addEvent(env, 'e1', new Date(Date.now() + HOUR), new Date(Date.now() + 2 * HOUR), [['vol2', 'ra_head']]);
    expect(await titles('vol2')).toEqual(['Everyone', 'R&A heads', 'Volunteer role']);
    // a module not meant for you cannot be completed
    expect((await call('POST', '/api/training/drv/complete', 'vol2', { body: { answers: [] } })).status).toBe(404);
    expect((await call('POST', '/api/training/drv/complete', 'vol', { body: { answers: [] } })).json.ok).toBe(true);
  });

  it('rejects unknown groups and gives the admin page the groups to choose from', async () => {
    expect((await save({ title: 'Bad', audience: ['nonsense'] })).status).toBe(400);
    const r = await call('GET', '/api/training-admin', 'owner');
    expect(r.json.groups.tags).toEqual(['Driver']);
    expect(r.json.groups.types).toEqual(expect.arrayContaining(['Volunteer', 'Casual']));
    expect(r.json.people.find((p: any) => p.id === 'vol').targets).toEqual(expect.arrayContaining(['tag:driver', 'type:casual', 'role:user', 'arole:volunteer']));
  });
});

describe('reports', () => {
  it('needs the page whose data each report shows', async () => {
    expect((await call('GET', '/api/reports/events', 'vol')).status).toBe(403);
    expect((await call('GET', '/api/reports/checkin', 'admin')).status).toBe(403);
    expect((await call('GET', '/api/reports/clock', 'admin')).status).toBe(200); // roster page
    expect((await call('GET', '/api/reports/events?from=2026-05-01&to=2026-01-01', 'owner')).status).toBe(400);
  });

  it('summarises events: roles, clocked hours and gate check-ins', async () => {
    const start = new Date(Date.now() - 2 * HOUR), end = new Date(Date.now() + HOUR);
    await addEvent(env, 'e1', start, end, [['vol', 'team'], ['vol2', 'team'], ['admin', 'duty_officer']]);
    await env.DB.batch([
      env.DB.prepare('INSERT INTO time_clock (user_id, event_id, clock_in, clock_out) VALUES (?, ?, ?, ?)').bind('vol', 'e1', new Date(Date.now() - 2 * HOUR).toISOString(), new Date(Date.now() - HOUR).toISOString()),
      env.DB.prepare(`INSERT INTO gate_logs (guest_id, token, guest_name, action, status_at_time, event_id) VALUES ('g1', 'AAAA', 'G', 'CHECK IN', 'approved', 'e1'), ('g1', 'AAAA', 'G', 'CHECK OUT', 'approved', 'e1'), ('g2', 'BBBB', 'H', 'DENIED', 'rejected', 'e1')`),
    ]);
    const r = await call('GET', '/api/reports/events', 'manager');
    expect(r.status).toBe(200);
    expect(r.json.events).toHaveLength(1);
    expect(r.json.events[0]).toMatchObject({ id: 'e1', rostered: 3, roles: { team: 2, duty_officer: 1 }, clocked_people: 1, clocked_hours: 1, check_ins: 1, check_outs: 1, denied: 1, guests_in: 1 });
    const cl = await call('GET', '/api/reports/clock', 'owner');
    expect(cl.json.rows).toEqual([expect.objectContaining({ user_id: 'vol', hours: 1, entries: 1, events: 1 })]);
  });
});
