import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../src/types';
import { HOUR, addEvent, buildApp, grant, reset, startEnv } from './helpers';

let env: Env, dispose: () => Promise<void>, call: ReturnType<typeof buildApp>;
beforeAll(async () => {
  ({ env, dispose } = await startEnv());
  call = buildApp(env);
});
afterAll(() => dispose());
beforeEach(async () => {
  await reset(env);
  // vol and vol2 are protectors rostered on 'ev'; 'banned' is not a protector. 'manager' is the sweep admin.
  await grant(env, 'role:user', 'protect');
  await grant(env, 'user:manager', 'protect_admin');
  await addEvent(env, 'ev', new Date(Date.now() - HOUR), new Date(Date.now() + 4 * HOUR), [['vol', 'team'], ['vol2', 'shift_supervisor']]);
  await addEvent(env, 'other', new Date(Date.now() - HOUR), new Date(Date.now() + HOUR), [['vol2', 'team']]);
});

const start = (body: any, who = 'manager') => call('POST', '/api/protect/sweeps', who, { body });

describe('access', () => {
  it('needs the protect or protect_admin page', async () => {
    await env.DB.prepare(`UPDATE access_roles SET pages = '["gate"]' WHERE id = 'volunteer'`).run();
    expect((await call('GET', '/api/protect', 'vol')).status).toBe(403);
    expect((await call('GET', '/api/protect', 'manager')).status).toBe(200);
  });

  it('keeps admin routes for protect_admin', async () => {
    expect((await call('GET', '/api/protect/admin', 'vol')).status).toBe(403);
    expect((await start({ event_id: 'ev', area: 'Car park' }, 'vol')).status).toBe(403);
    expect((await call('GET', '/api/protect/admin', 'manager')).status).toBe(200);
  });

});

describe('sweeps', () => {
  it('lists the protectors rostered on the event', async () => {
    const r = await call('GET', '/api/protect/admin/protectors?event_id=ev', 'manager');
    expect(r.json.protectors.map((p: any) => p.id).sort()).toEqual(['vol', 'vol2']);
  });

  it('sends a sweep to every protector on the event by default', async () => {
    const r = await start({ event_id: 'ev', area: 'Main hall', instructions: 'Check under seats' });
    expect(r.status).toBe(200);
    expect(r.json.sent_to).toBe(2);
    const mine = (await call('GET', '/api/protect', 'vol')).json.sweeps;
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ area: 'Main hall', instructions: 'Check under seats', status: 'pending', event_name: 'Event ev' });
  });

  it('sends only to chosen protectors, who must be on the event', async () => {
    expect((await start({ event_id: 'ev', area: 'Gate', user_ids: ['vol2'] })).json.sent_to).toBe(1);
    expect((await call('GET', '/api/protect', 'vol')).json.sweeps).toHaveLength(0);
    expect((await call('GET', '/api/protect', 'vol2')).json.sweeps).toHaveLength(1);
    const bad = await start({ event_id: 'other', area: 'Gate', user_ids: ['vol'] });
    expect(bad.status).toBe(400);
  });

  it('refuses a sweep with no area or no protectors', async () => {
    expect((await start({ event_id: 'ev', area: '' })).status).toBe(400);
    await addEvent(env, 'empty', new Date(), new Date(Date.now() + HOUR));
    const r = await start({ event_id: 'empty', area: 'Foyer' });
    expect(r.status).toBe(400);
    expect(r.json.error).toMatch(/No protectors/);
  });

  it('takes reports back and shows them to the admin', async () => {
    const id = (await start({ event_id: 'ev', area: 'Main hall' })).json.id;
    expect((await call('POST', `/api/protect/sweeps/${id}/report`, 'vol', { body: { found: false } })).status).toBe(200);
    expect((await call('POST', `/api/protect/sweeps/${id}/report`, 'vol2', { body: { found: true } })).status).toBe(400); // needs notes
    expect((await call('POST', `/api/protect/sweeps/${id}/report`, 'vol2', { body: { found: true, notes: 'Unattended bag, row C' } })).status).toBe(200);
    const s = (await call('GET', '/api/protect/admin', 'manager')).json.sweeps[0];
    expect(s.targets.map((t: any) => [t.user_id, t.status, t.found, t.notes])).toEqual([['vol', 'done', 0, ''], ['vol2', 'done', 1, 'Unattended bag, row C']]);
  });

  it('only lets the people a sweep was sent to answer it, until it is closed', async () => {
    const id = (await start({ event_id: 'ev', area: 'Gate', user_ids: ['vol2'] })).json.id;
    expect((await call('POST', `/api/protect/sweeps/${id}/report`, 'vol', { body: { found: false } })).status).toBe(404);
    expect((await call('POST', `/api/protect/sweeps/${id}/close`, 'manager', { body: {} })).status).toBe(200);
    expect((await call('POST', `/api/protect/sweeps/${id}/report`, 'vol2', { body: { found: false } })).status).toBe(400);
    await call('POST', `/api/protect/sweeps/${id}/close`, 'manager', { body: { reopen: true } });
    expect((await call('POST', `/api/protect/sweeps/${id}/report`, 'vol2', { body: { found: false } })).status).toBe(200);
  });
});

describe('incident reports', () => {
  it('files a report on an event the protector is rostered on', async () => {
    const r = await call('POST', '/api/protect/incidents', 'vol', { body: { event_id: 'ev', location: 'Entry', description: 'Guest slipped, no injury', follow_up: true } });
    expect(r.status).toBe(200);
    const mine = (await call('GET', '/api/protect', 'vol')).json.incidents;
    expect(mine[0]).toMatchObject({ event_name: 'Event ev', description: 'Guest slipped, no injury', follow_up: 1, reviewed_at: null });
  });

  it('refuses another event, an empty description and a future time', async () => {
    expect((await call('POST', '/api/protect/incidents', 'vol', { body: { event_id: 'other', description: 'x' } })).status).toBe(400);
    expect((await call('POST', '/api/protect/incidents', 'vol', { body: { description: '' } })).status).toBe(400);
    expect((await call('POST', '/api/protect/incidents', 'vol', { body: { description: 'x', occurred_at: new Date(Date.now() + 2 * HOUR).toISOString() } })).status).toBe(400);
  });

  it('shows every report to admins, who mark them reviewed', async () => {
    await call('POST', '/api/protect/incidents', 'vol', { body: { description: 'Noise complaint' } });
    await call('POST', '/api/protect/incidents', 'vol2', { body: { event_id: 'other', description: 'Lost child found' } });
    expect((await call('GET', '/api/protect', 'vol')).json.incidents).toHaveLength(1); // own reports only
    const all = (await call('GET', '/api/protect/admin', 'manager')).json.incidents;
    expect(all).toHaveLength(2);
    expect((await call('POST', `/api/protect/incidents/${all[0].id}/review`, 'manager', { body: {} })).status).toBe(200);
    const after = (await call('GET', '/api/protect/admin', 'manager')).json.incidents.find((i: any) => i.id === all[0].id);
    expect(after).toMatchObject({ reviewed_by: 'manager' });
    expect(after.reviewed_at).toBeTruthy();
  });
});
