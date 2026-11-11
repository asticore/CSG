import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { checkinAdmin } from '../src/checkin';
import { isOwner, pagesFor } from '../src/pages';
import type { AppEnv, AuthUser, Env } from '../src/types';
import { grant, reset, startEnv } from './helpers';

function build(env: Env) {
  const app = new Hono<AppEnv>();
  app.use('/api/checkin/*', async (c, next) => {
    const u = await env.DB.prepare('SELECT id, name, email, role, banned, "superAdmin" FROM "user" WHERE id = ?').bind(c.req.header('x-test-user') || '').first<AuthUser>();
    if (!u) return c.json({ error: 'Not signed in' }, 401);
    c.set('user', u);
    c.set('pages', await pagesFor(env, u));
    c.set('owner', isOwner(env, u));
    if (!c.get('pages').has('checkin')) return c.json({ error: 'You do not have access to this page.' }, 403);
    await next();
  });
  app.route('/api/checkin', checkinAdmin);
  return async (method: string, path: string, user: string, body?: unknown) => {
    const headers: Record<string, string> = { 'x-test-user': user };
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }, env);
    return { status: res.status, json: (await res.json()) as any };
  };
}

describe('attendee tags', () => {
  let env: Env, dispose: () => Promise<void>, call: ReturnType<typeof build>;
  beforeAll(async () => { ({ env, dispose } = await startEnv()); call = build(env); });
  afterAll(() => dispose());
  beforeEach(async () => {
    await reset(env);
    await env.DB.batch(['guest_tags', 'guest_answers', 'guest_forms', 'guest_notes', 'gate_logs', 'guests'].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
    await env.DB.prepare('DELETE FROM tags').run();
    await env.DB.prepare(`INSERT INTO tags (id, name, category, color) VALUES ('t_qjbd', 'QJBD', 'Organisation', 'purple'), ('t_batar', 'BATAR', 'Organisation', 'purple'), ('t_aujs', 'AUJS', 'Organisation', 'purple')`).run();
    await grant(env, 'user:admin', 'checkin');
    await env.DB.batch(['Ada', 'Bob', 'Cy'].map((n, i) => env.DB.prepare(`INSERT INTO guests (id, first_name, last_name, token, status) VALUES (?, ?, 'Test', ?, 'approved')`).bind(n.toLowerCase(), n, 'TK' + i)));
  });

  it('starts with the QJBD, BATAR and AUJS tags, readable by anyone on the check-in console', async () => {
    const r = await call('GET', '/api/checkin/tags', 'admin');
    expect(r.status).toBe(200);
    expect(r.json.rows.map((t: any) => t.name).sort()).toEqual(['AUJS', 'BATAR', 'QJBD']);
    expect(r.json.can_edit).toBe(false);
    expect((await call('GET', '/api/checkin/tags', 'owner')).json.can_edit).toBe(true);
    expect((await call('GET', '/api/checkin/tags', 'vol')).status).toBe(403);
  });

  it('only super admins (the tags permission) create, edit and delete tags', async () => {
    expect((await call('POST', '/api/checkin/tags', 'admin', { name: 'Kehilat Bnei Israel', category: 'Shule' })).status).toBe(403);
    const c = await call('POST', '/api/checkin/tags', 'owner', { name: 'Kehilat Bnei Israel', category: 'Shule', color: 'green' });
    expect(c.status).toBe(200);
    expect((await call('POST', '/api/checkin/tags', 'owner', { name: 'kehilat bnei israel', category: 'shule' })).json.error).toMatch(/already/);
    expect((await call('POST', '/api/checkin/tags', 'owner', { name: '  ' })).status).toBe(400);
    expect((await call('PATCH', `/api/checkin/tags/${c.json.id}`, 'admin', { name: 'X' })).status).toBe(403);
    expect((await call('PATCH', `/api/checkin/tags/${c.json.id}`, 'owner', { name: 'Brisbane Hebrew Congregation', category: 'Shule', color: 'nope' })).status).toBe(200);
    expect(await env.DB.prepare('SELECT name, category, color FROM tags WHERE id = ?').bind(c.json.id).first()).toEqual({ name: 'Brisbane Hebrew Congregation', category: 'Shule', color: 'blue' });
    await grant(env, 'user:admin', 'tags'); // a super admin can hand the power to someone else through an access role
    expect((await call('DELETE', '/api/checkin/tags/t_batar', 'admin')).status).toBe(200);
  });

  it('anyone on the console tags attendees one at a time or in bulk, and it shows on the list and details', async () => {
    const add = await call('POST', '/api/checkin/guests/bulk-tag', 'admin', { ids: ['ada', 'bob'], tag_id: 't_aujs', action: 'add' });
    expect(add.json).toEqual({ ok: true, changed: 2, selected: 2 });
    expect((await call('POST', '/api/checkin/guests/bulk-tag', 'admin', { ids: ['ada', 'bob', 'cy', 'ghost'], tag_id: 't_aujs', action: 'add' })).json).toMatchObject({ changed: 1, selected: 4 });
    await call('POST', '/api/checkin/guests/bulk-tag', 'admin', { ids: ['ada'], tag_id: 't_qjbd', action: 'add' });
    const rows = (await call('GET', '/api/checkin/guests', 'admin')).json.rows;
    expect(rows.find((r: any) => r.id === 'ada').tags.split(',').sort()).toEqual(['t_aujs', 't_qjbd']);
    expect((await call('GET', '/api/checkin/guests/ada', 'admin')).json.tags.sort()).toEqual(['t_aujs', 't_qjbd']);
    expect((await call('POST', '/api/checkin/guests/bulk-tag', 'admin', { ids: ['ada', 'cy'], tag_id: 't_aujs', action: 'remove' })).json.changed).toBe(2);
    expect((await env.DB.prepare(`SELECT guest_id FROM guest_tags WHERE tag_id = 't_aujs'`).all()).results).toEqual([{ guest_id: 'bob' }]);
    // Tags never touch status or screening.
    expect((await env.DB.prepare(`SELECT DISTINCT status, screening FROM guests`).all()).results).toEqual([{ status: 'approved', screening: '' }]);
    expect((await env.DB.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE action LIKE 'checkin.tag-%'`).first<any>()).n).toBe(4);
  });

  it('checks bulk-tag input, and deleting a tag or a guest removes their links', async () => {
    expect((await call('POST', '/api/checkin/guests/bulk-tag', 'admin', { ids: ['ada'], tag_id: 't_aujs', action: 'toggle' })).status).toBe(400);
    expect((await call('POST', '/api/checkin/guests/bulk-tag', 'admin', { ids: ['ada'], tag_id: 'missing', action: 'add' })).status).toBe(400);
    expect((await call('POST', '/api/checkin/guests/bulk-tag', 'admin', { ids: [], tag_id: 't_aujs', action: 'add' })).status).toBe(400);
    expect((await call('POST', '/api/checkin/guests/bulk-tag', 'vol', { ids: ['ada'], tag_id: 't_aujs', action: 'add' })).status).toBe(403);
    await call('POST', '/api/checkin/guests/bulk-tag', 'admin', { ids: ['ada', 'bob'], tag_id: 't_aujs', action: 'add' });
    await call('POST', '/api/checkin/guests/bulk-tag', 'admin', { ids: ['ada'], tag_id: 't_qjbd', action: 'add' });
    expect((await call('GET', '/api/checkin/tags', 'admin')).json.rows.find((t: any) => t.id === 't_aujs').people).toBe(2);
    const d = await call('DELETE', '/api/checkin/tags/t_aujs', 'owner');
    expect(d.json).toEqual({ ok: true, removed: 2 });
    expect((await call('DELETE', '/api/checkin/guests/ada', 'admin')).status).toBe(200);
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM guest_tags').first<any>()).n).toBe(0);
  });
});
