import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { gateWindowOpen } from '../src/events';
import type { Env } from '../src/types';
import { HOUR, addEvent, buildApp, grant, reset, startEnv } from './helpers';

describe('gateWindowOpen', () => {
  const ev = { starts_at: '2026-12-01T10:00:00.000Z', ends_at: '2026-12-01T18:00:00.000Z' };
  const at = (s: string) => Date.parse(s);

  it('is closed more than 6 hours before the start', () => {
    expect(gateWindowOpen(ev, at('2026-12-01T03:59:59.999Z'))).toBe(false);
  });
  it('opens exactly 6 hours before the start', () => {
    expect(gateWindowOpen(ev, at('2026-12-01T04:00:00.000Z'))).toBe(true);
  });
  it('is open during the event', () => {
    expect(gateWindowOpen(ev, at('2026-12-01T12:00:00.000Z'))).toBe(true);
  });
  it('is still open at the exact end time', () => {
    expect(gateWindowOpen(ev, at('2026-12-01T18:00:00.000Z'))).toBe(true);
  });
  it('closes after the end', () => {
    expect(gateWindowOpen(ev, at('2026-12-01T18:00:00.001Z'))).toBe(false);
  });
});

describe('gate access per event', () => {
  let env: Env, dispose: () => Promise<void>, call: ReturnType<typeof buildApp>;
  beforeAll(async () => {
    ({ env, dispose } = await startEnv());
    call = buildApp(env);
  });
  afterAll(() => dispose());

  beforeEach(async () => {
    await reset(env);
    const now = Date.now();
    await addEvent(env, 'soon', new Date(now + 5 * HOUR), new Date(now + 9 * HOUR), [['vol', 'team']]); // window open
    await addEvent(env, 'later', new Date(now + 7 * HOUR), new Date(now + 11 * HOUR), [['vol', 'team']]); // window not yet open
    await addEvent(env, 'past', new Date(now - 9 * HOUR), new Date(now - 1 * HOUR), [['vol', 'team']]); // finished
    await addEvent(env, 'other', new Date(now - HOUR), new Date(now + HOUR), [['vol2', 'duty_officer']]); // vol not tagged
  });

  const gate = (user: string, eventId?: string) => call('GET', '/api/gate/ping', user, { eventId });

  it('lets a tagged volunteer in once the window is open', async () => {
    const r = await gate('vol', 'soon');
    expect(r.status).toBe(200);
    expect(r.json.event).toMatchObject({ id: 'soon', name: 'Event soon' });
  });

  it('turns a tagged volunteer away more than 6 hours before the start', async () => {
    const r = await gate('vol', 'later');
    expect(r.status).toBe(403);
    expect(r.json).toMatchObject({ code: 'EVENT_REQUIRED', error: expect.stringMatching(/opens .+ before/) });
  });

  it('turns a tagged volunteer away after the event has ended', async () => {
    expect((await gate('vol', 'past')).status).toBe(403);
  });

  it('turns away a volunteer who is not tagged to the event, even while it runs', async () => {
    const r = await gate('vol', 'other');
    expect(r.status).toBe(403);
    expect(r.json.error).toMatch(/not rostered/);
  });

  it('requires a volunteer to choose an event', async () => {
    const r = await gate('vol');
    expect(r.status).toBe(403);
    expect(r.json.error).toMatch(/Choose your event/);
  });

  it('rejects an unknown event', async () => {
    const r = await gate('vol', 'nope');
    expect(r.status).toBe(403);
    expect(r.json.error).toBe('Event not found.');
  });

  it('needs the gate page even for a tagged volunteer', async () => {
    await env.DB.prepare("UPDATE access_roles SET pages = '[]' WHERE id = 'volunteer'").run();
    const r = await gate('vol', 'soon');
    expect(r.status).toBe(403);
    expect(r.json.error).toMatch(/do not have access/);
  });

  it('lets event managers in to any event at any time, and with no event chosen', async () => {
    await grant(env, 'user:manager', 'gate');
    for (const id of ['later', 'past', 'other']) expect((await gate('manager', id)).status).toBe(200);
    expect((await gate('manager')).status).toBe(200);
    expect((await gate('owner', 'later')).status).toBe(200); // the owner holds every page
  });

  it('reports gate_open per event in the events list', async () => {
    const r = await call('GET', '/api/events', 'vol');
    const open = Object.fromEntries(r.json.events.map((e: any) => [e.id, e.gate_open]));
    expect(open).toEqual({ past: false, soon: true, later: false }); // 'other' is hidden: vol is not tagged
    const m = await call('GET', '/api/events', 'manager');
    expect(m.json.events.every((e: any) => e.gate_open)).toBe(true);
  });
});
