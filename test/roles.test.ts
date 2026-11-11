import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PAGE_KEYS, pagesFor } from '../src/pages';
import type { AuthUser, Env } from '../src/types';
import { HOUR, OWNER_EMAIL, addEvent, buildApp, grant, reset, startEnv } from './helpers';

let env: Env, dispose: () => Promise<void>, call: ReturnType<typeof buildApp>;
beforeAll(async () => {
  ({ env, dispose } = await startEnv());
  call = buildApp(env);
});
afterAll(() => dispose());
beforeEach(async () => {
  await reset(env);
  const now = Date.now();
  await addEvent(env, 'ev', new Date(now + HOUR), new Date(now + 5 * HOUR), [
    ['vol', 'duty_officer'],
    ['vol2', 'ra_head'],
    ['admin', 'team'],
  ]);
  await addEvent(env, 'ev2', new Date(now + HOUR), new Date(now + 5 * HOUR), [['vol2', 'team']]);
});

describe('page permissions (pagesFor)', () => {
  const user = (id: string, role: string, email = `${id}@example.com`): AuthUser => ({ id, name: id, email, role });

  it('gives the owner every page', async () => {
    expect(await pagesFor(env, user('owner', 'admin', OWNER_EMAIL.toUpperCase()))).toEqual(PAGE_KEYS);
  });
  it('does not treat a non-admin with the owner email as the owner', async () => {
    expect((await pagesFor(env, user('x', 'user', OWNER_EMAIL))).has('settings')).toBe(false);
  });
  it('combines role grants and per-login grants', async () => {
    const p = await pagesFor(env, user('manager', 'user'));
    expect([...p].sort()).toEqual(['events', 'events_edit', 'gate', 'training']);
  });
  it('never gives a volunteer an admin-only page, whatever page_access says', async () => {
    await grant(env, 'user:vol', 'users');
    await grant(env, 'user:vol', 'settings');
    await grant(env, 'user:vol', 'roster');
    const p = await pagesFor(env, user('vol', 'user'));
    expect(p.has('users')).toBe(false);
    expect(p.has('settings')).toBe(false);
    expect(p.has('roster')).toBe(true);
  });
  it('lets an admin hold admin-only pages when granted', async () => {
    await grant(env, 'role:admin', 'users');
    expect((await pagesFor(env, user('admin', 'admin'))).has('users')).toBe(true);
  });
  it('ignores unknown page keys', async () => {
    await grant(env, 'user:vol', 'not_a_page');
    expect((await pagesFor(env, user('vol', 'user'))).has('not_a_page')).toBe(false);
  });
});

describe('event management (events page only)', () => {
  const body = { name: 'Gala', starts_at: '2026-12-01T08:00:00Z', ends_at: '2026-12-01T12:00:00Z' };

  it('blocks people without the events page from creating, editing, deleting or assigning', async () => {
    for (const who of ['vol', 'admin']) {
      expect((await call('POST', '/api/events', who, { body })).status).toBe(403);
      expect((await call('PUT', '/api/events/ev', who, { body })).status).toBe(403);
      expect((await call('PUT', '/api/events/ev/roles', who, { body: { assignments: [] } })).status).toBe(403);
      expect((await call('DELETE', '/api/events/ev', who)).status).toBe(403);
    }
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM events WHERE id = 'ev'").first('n')).toBe(1);
  });

  it('lets a manager create an event', async () => {
    const r = await call('POST', '/api/events', 'manager', { body });
    expect(r.status).toBe(200);
    const ev = await env.DB.prepare('SELECT * FROM events WHERE id = ?').bind(r.json.id).first<any>();
    expect(ev).toMatchObject({ name: 'Gala', starts_at: '2026-12-01T08:00:00.000Z', created_by: 'manager' });
  });

  it('rejects an end that is not after the start, or a missing name', async () => {
    expect((await call('POST', '/api/events', 'manager', { body: { ...body, ends_at: body.starts_at } })).status).toBe(400);
    expect((await call('POST', '/api/events', 'manager', { body: { ...body, name: ' ' } })).status).toBe(400);
    expect((await call('PUT', '/api/events/ev', 'manager', { body: { ...body, ends_at: '2026-11-30T00:00:00Z' } })).status).toBe(400);
  });

  it('replaces role assignments, dropping unknown roles', async () => {
    const r = await call('PUT', '/api/events/ev/roles', 'manager', {
      body: { assignments: [{ user_id: 'vol', role: 'shift_supervisor' }, { user_id: 'vol2', role: 'soc_head' }, { user_id: 'vol2', role: 'boss' }] },
    });
    expect(r.status).toBe(200);
    const rows = (await env.DB.prepare("SELECT user_id, role FROM event_roles WHERE event_id = 'ev' ORDER BY user_id").all()).results;
    expect(rows).toEqual([{ user_id: 'vol', role: 'shift_supervisor' }, { user_id: 'vol2', role: 'soc_head' }]);
  });

  it('refuses to assign a disabled or unknown login, and keeps the old roster', async () => {
    for (const user_id of ['banned', 'ghost']) {
      const r = await call('PUT', '/api/events/ev/roles', 'manager', { body: { assignments: [{ user_id, role: 'team' }] } });
      expect(r.status).toBe(400);
    }
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM event_roles WHERE event_id = 'ev'").first('n')).toBe(3);
  });
});

describe('seeing events', () => {
  it('shows volunteers only the events they are tagged to, with their roles', async () => {
    const r = await call('GET', '/api/events', 'vol2');
    expect(r.json.manager).toBe(false);
    expect(r.json.events.map((e: any) => [e.id, e.my_roles])).toEqual([['ev', ['ra_head']], ['ev2', ['team']]]);
    expect((await call('GET', '/api/events', 'vol')).json.events.map((e: any) => e.id)).toEqual(['ev']);
  });
  it('shows managers every event', async () => {
    const r = await call('GET', '/api/events', 'manager');
    expect(r.json.manager).toBe(true);
    expect(r.json.events.map((e: any) => e.id).sort()).toEqual(['ev', 'ev2']);
  });
  it('blocks the event detail for someone not tagged', async () => {
    expect((await call('GET', '/api/events/ev2', 'vol')).status).toBe(403);
    expect((await call('GET', '/api/events/ev2', 'manager')).status).toBe(200);
    const r = await call('GET', '/api/events/ev', 'vol');
    expect(r.status).toBe(200);
    expect(r.json.my_roles).toEqual(['duty_officer']);
  });
});

describe('Events view only (Protectors)', () => {
  const body = { name: 'Gala', starts_at: '2026-12-01T08:00:00Z', ends_at: '2026-12-01T12:00:00Z' };
  beforeEach(async () => { await grant(env, 'user:vol', 'events'); });

  it('shows a viewer every event and its details, without manager powers', async () => {
    const r = await call('GET', '/api/events', 'vol');
    expect(r.json.manager).toBe(false);
    expect(r.json.events.map((e: any) => e.id).sort()).toEqual(['ev', 'ev2']);
    const d = await call('GET', '/api/events/ev2', 'vol'); // not tagged to ev2
    expect(d.status).toBe(200);
    expect(d.json.manager).toBe(false);
    expect(d.json.event.name).toBe('Event ev2');
  });

  it('does not let a viewer add, edit, delete, assign or write documents on events they hold no role in', async () => {
    expect((await call('POST', '/api/events', 'vol', { body })).status).toBe(403);
    expect((await call('PUT', '/api/events/ev2', 'vol', { body })).status).toBe(403);
    expect((await call('PUT', '/api/events/ev2/roles', 'vol', { body: { assignments: [] } })).status).toBe(403);
    expect((await call('DELETE', '/api/events/ev2', 'vol')).status).toBe(403);
    for (const kind of ['runsheet', 'list', 'sitrep']) expect((await call('POST', '/api/events/ev2/items', 'vol', { body: { kind, title: 'T', body: 'B' } })).status).toBe(403);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM events WHERE id = 'ev2'").first('n')).toBe(1);
  });

  it('does not open the gate outside the window just because they can view', async () => {
    await addEvent(env, 'later', new Date(Date.now() + 48 * HOUR), new Date(Date.now() + 50 * HOUR), [['vol', 'team']]);
    const r = await call('GET', '/api/events', 'vol');
    expect(r.json.events.find((e: any) => e.id === 'later').gate_open).toBe(false);
    // ev2 is running inside its window, but vol is not rostered on it: viewing does not open its gate.
    expect(r.json.events.find((e: any) => e.id === 'ev2').gate_open).toBe(false);
    expect((await call('GET', '/api/events/ev2', 'vol')).json.gate_open).toBe(false);
    expect((await call('GET', '/api/gate/stats', 'vol', { eventId: 'ev2' })).status).toBe(403);
  });

  it('keeps the events report for managers only', async () => {
    expect((await call('GET', '/api/reports/events', 'vol')).status).toBe(403);
  });
});

describe('operational documents by event role', () => {
  const post = (who: string, kind: string, extra: object = {}) =>
    call('POST', '/api/events/ev/items', who, { body: { kind, title: 'T', body: 'B', ...extra } });

  it('lets only the duty officer (or a manager) write the run sheet', async () => {
    expect((await post('vol', 'runsheet')).status).toBe(200); // duty_officer
    expect((await post('manager', 'runsheet')).status).toBe(200);
    expect((await post('vol2', 'runsheet')).status).toBe(403); // ra_head
    expect((await post('admin', 'runsheet')).status).toBe(403); // team role, no events page
  });

  it('lets only the R&A head (or a manager) write lists and the situational analysis', async () => {
    for (const kind of ['list', 'sitrep']) {
      expect((await post('vol2', kind)).status).toBe(200);
      expect((await post('manager', kind)).status).toBe(200);
      expect((await post('vol', kind)).status).toBe(403);
      expect((await post('admin', kind)).status).toBe(403);
    }
  });

  it('does not carry a role on one event over to another', async () => {
    const r = await call('POST', '/api/events/ev2/items', 'vol2', { body: { kind: 'sitrep', body: 'B' } });
    expect(r.status).toBe(403); // vol2 is R&A head on ev, only team on ev2
  });

  it('keeps one run sheet per event (second save updates it)', async () => {
    const a = await post('vol', 'runsheet', { body: 'v1' });
    const b = await post('vol', 'runsheet', { body: 'v2' });
    expect(b.json.id).toBe(a.json.id);
    const rows = (await env.DB.prepare("SELECT body FROM event_items WHERE event_id = 'ev' AND kind = 'runsheet'").all()).results;
    expect(rows).toEqual([{ body: 'v2' }]);
  });

  it('allows many lists', async () => {
    await post('vol2', 'list', { title: 'A' });
    await post('vol2', 'list', { title: 'B' });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM event_items WHERE kind = 'list'").first('n')).toBe(2);
  });

  it('validates kind and content', async () => {
    expect((await post('manager', 'memo')).status).toBe(400);
    expect((await post('vol', 'runsheet', { body: '' })).status).toBe(400);
    expect((await post('vol2', 'list', { title: '' })).status).toBe(400);
  });

  it('applies the same role rule to editing and deleting', async () => {
    const { json } = await post('vol', 'runsheet');
    const path = `/api/events/ev/items/${json.id}`;
    expect((await call('PUT', path, 'vol2', { body: { body: 'x' } })).status).toBe(403);
    expect((await call('DELETE', path, 'vol2')).status).toBe(403);
    expect((await call('PUT', path, 'vol', { body: { body: 'edited' } })).status).toBe(200);
    expect((await call('DELETE', path, 'vol')).status).toBe(200);
    expect((await call('DELETE', path, 'vol')).status).toBe(404);
  });

  it('does not let an item be reached through another event', async () => {
    const { json } = await post('vol', 'runsheet');
    expect((await call('PUT', `/api/events/ev2/items/${json.id}`, 'manager', { body: { body: 'x' } })).status).toBe(404);
  });
});
