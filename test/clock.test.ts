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
  await addEvent(env, 'ev', new Date(Date.now() - HOUR), new Date(Date.now() + HOUR), [['vol', 'team']]);
});

const entries = (user: string) =>
  env.DB.prepare('SELECT event_id, clock_in, clock_out FROM time_clock WHERE user_id = ? ORDER BY id').bind(user).all<any>().then((r) => r.results);
const addShift = (user: string, inAt: string, outAt: string | null) =>
  env.DB.prepare('INSERT INTO time_clock (user_id, clock_in, clock_out) VALUES (?, ?, ?)').bind(user, inAt, outAt).run();

describe('clock in / out', () => {
  it('clocks in and out once', async () => {
    expect((await call('POST', '/api/clock/in', 'vol')).status).toBe(200);
    const open = (await call('GET', '/api/clock', 'vol')).json.open;
    expect(open).toMatchObject({ event_id: null, clock_in: expect.any(String) });

    expect((await call('POST', '/api/clock/out', 'vol')).status).toBe(200);
    expect((await call('GET', '/api/clock', 'vol')).json.open).toBeNull();
    const [row] = await entries('vol');
    expect(Date.parse(row.clock_out)).toBeGreaterThanOrEqual(Date.parse(row.clock_in));
  });

  it('refuses a second clock-in while one is open', async () => {
    await call('POST', '/api/clock/in', 'vol');
    const r = await call('POST', '/api/clock/in', 'vol', { body: { event_id: 'ev' } });
    expect(r.status).toBe(400);
    expect(r.json.error).toMatch(/already clocked in/);
    expect(await entries('vol')).toHaveLength(1);
  });

  it('refuses a clock-out when not clocked in', async () => {
    const r = await call('POST', '/api/clock/out', 'vol');
    expect(r.status).toBe(400);
    expect(r.json.error).toMatch(/not clocked in/);
  });

  it('allows clocking in again after clocking out', async () => {
    await call('POST', '/api/clock/in', 'vol');
    await call('POST', '/api/clock/out', 'vol');
    expect((await call('POST', '/api/clock/in', 'vol')).status).toBe(200);
    expect(await entries('vol')).toHaveLength(2);
  });

  it('records the event when one is given, and rejects an unknown event', async () => {
    expect((await call('POST', '/api/clock/in', 'vol', { body: { event_id: 'nope' } })).status).toBe(400);
    expect(await entries('vol')).toHaveLength(0);
    expect((await call('POST', '/api/clock/in', 'vol', { body: { event_id: 'ev' } })).status).toBe(200);
    expect((await entries('vol'))[0].event_id).toBe('ev');
    const recent = (await call('GET', '/api/clock', 'vol')).json.recent;
    expect(recent[0]).toMatchObject({ event_id: 'ev', event_name: 'Event ev' });
  });

  it('keeps each login on its own clock', async () => {
    await call('POST', '/api/clock/in', 'vol');
    expect((await call('GET', '/api/clock', 'vol2')).json.open).toBeNull();
    expect((await call('POST', '/api/clock/in', 'vol2')).status).toBe(200);
    expect((await call('POST', '/api/clock/out', 'vol2')).status).toBe(200);
    expect((await call('GET', '/api/clock', 'vol')).json.open).not.toBeNull(); // vol's shift is untouched
  });

  it('audits clock in and out', async () => {
    await call('POST', '/api/clock/in', 'vol', { body: { event_id: 'ev' } });
    await call('POST', '/api/clock/out', 'vol');
    const rows = (await env.DB.prepare("SELECT action, detail FROM audit_log WHERE user_id = 'vol' ORDER BY id").all()).results;
    expect(rows).toEqual([{ action: 'clock.in', detail: 'ev' }, { action: 'clock.out', detail: '' }]);
  });
});

describe('hours', () => {
  const y = new Date().getUTCFullYear();

  it("totals this year's finished shifts and ignores last year", async () => {
    await addShift('vol', `${y}-01-02T00:00:00.000Z`, `${y}-01-02T03:30:00.000Z`); // 3.5h
    await addShift('vol', `${y}-01-03T00:00:00.000Z`, `${y}-01-03T02:00:00.000Z`); // 2h
    await addShift('vol', `${y - 1}-12-31T10:00:00.000Z`, `${y - 1}-12-31T20:00:00.000Z`); // last year
    expect((await call('GET', '/api/clock', 'vol')).json.year_hours).toBe(5.5);
  });

  it('counts an open shift up to now', async () => {
    await addShift('vol', new Date(Date.now() - 2 * HOUR).toISOString(), null);
    const h = (await call('GET', '/api/clock', 'vol')).json.year_hours;
    expect(h).toBeGreaterThanOrEqual(1.99);
    expect(h).toBeLessThanOrEqual(2.01);
  });

  it('is zero with no shifts', async () => {
    expect((await call('GET', '/api/clock', 'vol')).json.year_hours).toBe(0);
  });
});

describe('hours summary (roster or hours page)', () => {
  it('is forbidden without the roster or hours page', async () => {
    expect((await call('GET', '/api/clock/summary', 'vol')).status).toBe(403);
    expect((await call('GET', '/api/clock/summary', 'manager')).status).toBe(403);
  });

  it('lists everyone with hours, entries and open shifts', async () => {
    const y = new Date().getUTCFullYear();
    await grant(env, 'user:manager', 'hours');
    await addShift('vol', `${y}-01-02T00:00:00.000Z`, `${y}-01-02T04:00:00.000Z`);
    await addShift('vol', new Date(Date.now() - HOUR).toISOString(), null);
    await addShift('vol2', `${y}-01-02T00:00:00.000Z`, `${y}-01-02T01:00:00.000Z`);
    const r = await call('GET', '/api/clock/summary', 'manager');
    expect(r.status).toBe(200);
    expect(r.json.year).toBe(y);
    expect(r.json.rows.map((x: any) => [x.user_id, x.entries, x.open])).toEqual([['vol', 2, 1], ['vol2', 1, 0]]);
    expect(r.json.rows[0].hours).toBeCloseTo(5, 1);
  });

  it('is open to the roster page too', async () => {
    await grant(env, 'user:vol', 'roster');
    expect((await call('GET', '/api/clock/summary', 'vol')).status).toBe(200);
  });
});
