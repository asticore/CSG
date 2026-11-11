import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pagesFor } from '../src/pages';
import { CSG_ROLES, mergeStaffData } from '../src/people';
import type { AuthUser, Env } from '../src/types';
import { addEvent, buildApp, HOUR, reset, startEnv } from './helpers';

let env: Env, dispose: () => Promise<void>, call: ReturnType<typeof buildApp>;
beforeAll(async () => {
  ({ env, dispose } = await startEnv());
  call = buildApp(env);
});
afterAll(() => dispose());
beforeEach(async () => {
  await reset(env);
  await env.DB.batch([env.DB.prepare('DELETE FROM shifts'), env.DB.prepare("DELETE FROM settings WHERE key = 'main'")]);
  // 'sup' is a super admin (not the owner).
  const now = new Date().toISOString();
  await env.DB.prepare(`INSERT INTO "user" (id, name, email, role, "superAdmin", banned, createdAt, updatedAt) VALUES ('sup', 'sup', 'sup@example.com', 'admin', 1, 0, ?, ?)`).bind(now, now).run();
});
const asUser = async (id: string) => (await env.DB.prepare('SELECT id, name, email, role, "superAdmin" FROM "user" WHERE id = ?').bind(id).first<AuthUser>())!;
const staff = (id: string, name: string, user: string | null, data: Record<string, unknown>) =>
  env.DB.prepare('INSERT INTO staff (id, name, user_id, data) VALUES (?, ?, ?, ?)').bind(id, name, user, JSON.stringify({ id, name, ...data }));
const dataOf = async (id: string) => JSON.parse((await env.DB.prepare('SELECT data FROM staff WHERE id = ?').bind(id).first<{ data: string }>())!.data);

describe('training: everyone completes, only super admins create', () => {
  it('gives every login Training and keeps Training (manage) for super admins and the owner', async () => {
    expect((await pagesFor(env, await asUser('vol'))).has('training')).toBe(true);
    expect((await pagesFor(env, await asUser('admin'))).has('training_admin')).toBe(false);
    expect((await pagesFor(env, await asUser('sup'))).has('training_admin')).toBe(true);
    expect((await call('GET', '/api/training-admin', 'admin')).status).toBe(403);
    expect((await call('POST', '/api/training-admin', 'admin', { body: { title: 'X', quiz: [] } })).status).toBe(403);
    expect((await call('GET', '/api/training-admin', 'sup')).status).toBe(200);
  });

  it('a role cannot hand out Training (manage)', async () => {
    const r = await call('POST', '/api/admin/roles/save', 'owner', { body: { name: 'Trainers', admin: true, pages: ['training_admin', 'roster'] } });
    expect(r.status).toBe(200);
    const row = await env.DB.prepare('SELECT pages FROM access_roles WHERE id = ?').bind(r.json.id).first<{ pages: string }>();
    expect(JSON.parse(row!.pages)).toEqual(['roster']);
  });
});

describe('CSG role types', () => {
  beforeEach(async () => {
    await env.DB.batch([
      staff('s1', 'Vol', 'vol', { csgRoles: ['Duty officer', 'Protectors'] }),
      staff('s2', 'Vol2', 'vol2', { csgRoles: ['R&A officers'] }),
    ]);
  });
  const titles = async (who: string) => (await call('GET', '/api/training', who)).json.modules.map((m: any) => m.title).sort();

  it('aims training at the CSG roles people hold (several each)', async () => {
    const save = (body: Record<string, unknown>) => call('POST', '/api/training-admin', 'sup', { body: { quiz: [], ...body } });
    expect((await save({ id: 'do', title: 'Duty officers', audience: ['org:Duty officer'] })).status).toBe(200);
    await save({ id: 'pr', title: 'Protectors', audience: ['org:Protectors'] });
    await save({ id: 'ra', title: 'R&A', audience: ['org:R&A officers', 'org:R&A head'] });
    await save({ id: 'all', title: 'Everyone' });
    expect(await titles('vol')).toEqual(['Duty officers', 'Everyone', 'Protectors']);
    expect(await titles('vol2')).toEqual(['Everyone', 'R&A']);
    expect(await titles('admin')).toEqual(['Everyone']); // no person record, no CSG role
  });

  it('offers the standard list, or the list from Settings', async () => {
    let g = (await call('GET', '/api/training-admin', 'sup')).json.groups;
    expect(g.csg_roles).toEqual(CSG_ROLES);
    expect(g.csg_roles).toHaveLength(21);
    await env.DB.prepare(`INSERT INTO settings (key, value) VALUES ('main', '{"csgRoles":["Duty officer","Medic"]}')`).run();
    g = (await call('GET', '/api/training-admin', 'sup')).json.groups;
    expect(g.csg_roles).toEqual(['Duty officer', 'Medic']);
  });
});

describe('training pictures and videos', () => {
  const png = () => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const upload = (who: string, bytes: Uint8Array) => { const f = new FormData(); f.append('image', new File([bytes], 'a.png')); return call('POST', '/api/training-admin/image', who, { form: f }); };

  it('stores pictures in R2 and shows them with video links to the people the module is for', async () => {
    expect((await upload('admin', png())).status).toBe(403);
    expect((await upload('sup', new Uint8Array([1, 2, 3, 4]))).status).toBe(400); // not an image
    const up = await upload('sup', png());
    expect(up.status).toBe(200);
    expect(up.json.key).toMatch(/^training\/[a-f0-9]{24}\.png$/);
    const media = [{ kind: 'image', key: up.json.key, caption: 'The gate' }, { kind: 'video', url: 'https://youtu.be/abc', caption: 'Briefing' }];
    expect((await call('POST', '/api/training-admin', 'sup', { body: { id: 'm1', title: 'Gate', quiz: [], media } })).status).toBe(200);
    const mod = (await call('GET', '/api/training', 'vol')).json.modules[0];
    expect(mod.media).toEqual(media);
    const img = await call('GET', `/api/training/image/${up.json.key.split('/')[1]}`, 'vol');
    expect(img.status).toBe(200);
    expect(img.type).toBe('image/png');
    // taking the picture out deletes it from storage
    await call('POST', '/api/training-admin', 'sup', { body: { id: 'm1', title: 'Gate', quiz: [], media: [media[1]] } });
    expect(await env.FILES.get(up.json.key)).toBeNull();
  });

  it('rejects bad media and keeps old single video links', async () => {
    const save = (media: unknown) => call('POST', '/api/training-admin', 'sup', { body: { title: 'X', quiz: [], media } });
    expect((await save([{ kind: 'image', key: 'backups/secret.json' }])).status).toBe(400);
    expect((await save([{ kind: 'video', url: 'javascript:alert(1)' }])).status).toBe(400);
    await env.DB.prepare(`INSERT INTO training_modules (id, title, body, video_url, quiz, sort, active) VALUES ('old', 'Old', '', 'https://vimeo.com/1', '[]', 0, 1)`).run();
    const mod = (await call('GET', '/api/training', 'vol')).json.modules.find((m: any) => m.id === 'old');
    expect(mod.media).toEqual([{ kind: 'video', url: 'https://vimeo.com/1', caption: '' }]);
  });
});

describe('merging duplicate people', () => {
  beforeEach(async () => {
    await env.DB.batch([
      staff('keep', 'Sam Smith', 'vol', { email: 'sam@example.com', phone: '', tags: ['Driver'], csgRoles: ['Protectors'], skills: ['First Aid'], expiry: { 'First Aid': '2026-01-01' }, joined: '2025-03-01', notes: 'A' }),
      staff('dup', 'Samuel Smith', 'vol2', { email: 'sam2@example.com', phone: '0400 000 000', tags: ['driver', 'Medic'], csgRoles: ['First aid'], skills: ['First Aid'], expiry: { 'First Aid': '2027-01-01' }, joined: '2024-01-01', notes: 'B', reportsTo: ['boss'] }),
      staff('boss', 'Boss', null, {}),
      staff('team', 'Team', null, { reportsTo: ['dup', 'boss'] }),
      env.DB.prepare(`INSERT INTO shifts (id, staff_id, date, data) VALUES ('sh1', 'dup', '2026-01-01', '{"id":"sh1","staffId":"dup"}')`),
      env.DB.prepare(`INSERT INTO time_clock (user_id, clock_in, clock_out) VALUES ('vol2', '2026-01-01T00:00:00Z', '2026-01-01T02:00:00Z')`),
      env.DB.prepare(`INSERT INTO training_modules (id, title, body, quiz, sort, active) VALUES ('t1', 'T', '', '[]', 0, 1)`),
      env.DB.prepare(`INSERT INTO training_completions (user_id, module_id) VALUES ('vol2', 't1')`),
    ]);
    await addEvent(env, 'e1', new Date(Date.now() + HOUR), new Date(Date.now() + 2 * HOUR), [['vol2', 'team']]);
  });
  const merge = (who: string, body: Record<string, unknown>) => call('POST', '/api/admin/people/merge', who, { body });

  it('is for super admins only', async () => {
    expect((await merge('admin', { keep: 'keep', drop: 'dup' })).status).toBe(403);
    expect((await merge('sup', { keep: 'keep', drop: 'keep' })).status).toBe(400);
  });

  it('combines records, history and logins', async () => {
    const r = await merge('sup', { keep: 'keep', drop: 'dup' });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ kept: 'keep', login: 'vol', shifts: 1 });
    expect(await env.DB.prepare(`SELECT id FROM staff WHERE id = 'dup'`).first()).toBeNull();
    const d = await dataOf('keep');
    expect(d.name).toBe('Sam Smith');
    expect(d.phone).toBe('0400 000 000'); // gap filled from the duplicate
    expect(d.tags).toEqual(['Driver', 'Medic']);
    expect(d.csgRoles).toEqual(['Protectors', 'First aid']);
    expect(d.reportsTo).toEqual(['boss']);
    expect(d.expiry['First Aid']).toBe('2027-01-01');
    expect(d.joined).toBe('2024-01-01');
    expect(d.notes).toBe('A\n\nB');
    // shifts, reporting lines and the second login's history move across
    expect(await env.DB.prepare(`SELECT staff_id, json_extract(data, '$.staffId') AS s FROM shifts WHERE id = 'sh1'`).first()).toEqual({ staff_id: 'keep', s: 'keep' });
    expect((await dataOf('team')).reportsTo).toEqual(['keep', 'boss']);
    expect(await env.DB.prepare(`SELECT user_id FROM time_clock`).all().then((x) => x.results)).toEqual([{ user_id: 'vol' }]);
    expect(await env.DB.prepare(`SELECT user_id FROM event_roles`).all().then((x) => x.results)).toEqual([{ user_id: 'vol' }]);
    expect(await env.DB.prepare(`SELECT user_id FROM training_completions`).all().then((x) => x.results)).toEqual([{ user_id: 'vol' }]);
    expect(await env.DB.prepare(`SELECT id FROM "user" WHERE id = 'vol2'`).first()).toBeNull();
    expect(await env.DB.prepare(`SELECT user_id FROM staff WHERE id = 'keep'`).first()).toEqual({ user_id: 'vol' });
  });

  it('gives the kept record the duplicate login when it had none', async () => {
    const r = await merge('sup', { keep: 'boss', drop: 'dup' });
    expect(r.json.login).toBe('vol2');
    expect(await env.DB.prepare(`SELECT user_id FROM staff WHERE id = 'boss'`).first()).toEqual({ user_id: 'vol2' });
    expect((await dataOf('team')).reportsTo).toEqual(['boss']); // was dup + boss
  });

  it('merges a login that has no person record into a person', async () => {
    const r = await merge('sup', { keep: 'boss', dropUser: 'manager' });
    expect(r.status).toBe(200);
    expect(await env.DB.prepare(`SELECT user_id FROM staff WHERE id = 'boss'`).first()).toEqual({ user_id: 'manager' });
    expect((await merge('sup', { keep: 'keep', dropUser: 'vol2' })).status).toBe(400); // vol2 belongs to a person record
  });

  it('never deletes the owner, your own or (unless you are the owner) another super admin login', async () => {
    await env.DB.batch([staff('o', 'Owner', 'owner', {}), staff('me', 'Me', 'sup', {})]);
    expect((await merge('sup', { keep: 'keep', drop: 'o' })).status).toBe(400);
    expect((await merge('sup', { keep: 'keep', drop: 'me' })).status).toBe(400);
    const now = new Date().toISOString();
    await env.DB.prepare(`INSERT INTO "user" (id, name, email, role, "superAdmin", banned, createdAt, updatedAt) VALUES ('sup2', 'sup2', 'sup2@example.com', 'admin', 1, 0, ?, ?)`).bind(now, now).run();
    await env.DB.batch([staff('s2x', 'Sup two', 'sup2', {})]);
    expect((await merge('sup', { keep: 'keep', drop: 's2x' })).status).toBe(403);
    expect((await merge('owner', { keep: 'keep', drop: 's2x' })).status).toBe(200);
  });
});

describe('mergeStaffData', () => {
  it('keeps the kept values and fills the gaps', () => {
    const d = mergeStaffData({ name: 'A', email: '', custom: { x: '1' } }, { name: 'B', email: 'b@x', custom: { x: '2', y: '3' } }, 'k', 'd');
    expect(d).toMatchObject({ id: 'k', name: 'A', email: 'b@x', custom: { x: '1', y: '3' } });
  });
});
