import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../src/types';
import { addEvent, buildApp, grant, HOUR, reset, startEnv } from './helpers';

let env: Env, dispose: () => Promise<void>, call: ReturnType<typeof buildApp>;
beforeAll(async () => {
  ({ env, dispose } = await startEnv());
  call = buildApp(env);
});
afterAll(() => dispose());

describe('logins holding powerful roles', () => {
  let keeper = '';
  beforeEach(async () => {
    await reset(env);
    await grant(env, 'role:admin', 'users');
    // The owner makes an admin role holding the backups permission and gives it to a second admin login.
    const r = await call('POST', '/api/admin/roles/save', 'owner', { body: { name: 'Backup keeper', admin: true, pages: ['backups', 'users'] } });
    expect(r.status).toBe(200);
    keeper = (await call('POST', '/api/admin/users', 'owner', { body: { name: 'Kim', email: 'kim@example.com', roles: [r.json.id] } })).json.id;
  });

  it('an admin with only the logins page cannot reset, disable, re-role or delete them', async () => {
    expect((await call('POST', `/api/admin/users/${keeper}/reset`, 'admin')).status).toBe(403);
    expect((await call('POST', `/api/admin/users/${keeper}/ban`, 'admin', { body: { banned: true } })).status).toBe(403);
    expect((await call('POST', `/api/admin/users/${keeper}/role`, 'admin', { body: { role: 'user' } })).status).toBe(403);
    expect((await call('DELETE', `/api/admin/users/${keeper}`, 'admin')).status).toBe(403);
  });

  it('the owner still can', async () => {
    const r = await call('POST', `/api/admin/users/${keeper}/reset`, 'owner');
    expect(r.status).toBe(200);
    expect(r.json.tempPassword).toBeTruthy();
  });

  it('an admin can still reset an ordinary volunteer', async () => {
    expect((await call('POST', '/api/admin/users/vol/reset', 'admin')).status).toBe(200);
  });
});

describe('gate lookups', () => {
  beforeEach(async () => {
    await reset(env);
    await env.DB.prepare(`DELETE FROM login_attempt WHERE email LIKE 'gatelook:%'`).run();
    const now = Date.now();
    await addEvent(env, 'soon', new Date(now + HOUR), new Date(now + 5 * HOUR), [['vol', 'team']]);
  });

  it('are rate limited per login so the guest list cannot be paged through', async () => {
    let last = 0;
    for (let i = 0; i < 125; i++) last = (await call('GET', `/api/gate/guest/Z${String(i).padStart(3, '0')}`, 'vol', { eventId: 'soon' })).status;
    expect(last).toBe(429);
    expect((await call('GET', '/api/gate/search?q=al', 'vol', { eventId: 'soon' })).status).toBe(429);
  });
});
