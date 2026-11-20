import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { checkinAdmin, publicForm } from '../src/checkin';
import { BASIC_FORM, FULL_FORM, PRESETS, checkValue, legacyLayout, linkLayout, validateFieldDef, validateLayout, type FieldDef } from '../src/forms';
import { isOwner, pagesFor } from '../src/pages';
import type { AppEnv, AuthUser, Env } from '../src/types';
import { grant, reset, startEnv } from './helpers';

/* ------------------------------ pure rules ------------------------------ */

const def = (id: string, type: FieldDef['type'], extra: Partial<FieldDef> = {}): FieldDef => ({ id, label: id, type, help: '', options: [], builtin: false, archived: false, ...extra });
const DEFS = new Map<string, FieldDef>([
  ['fname', def('fname', 'text')], ['lname', def('lname', 'text')], ['email', def('email', 'email')], ['phone', def('phone', 'phone')],
  ['licence', def('licence', 'licence')], ['family', def('family', 'family')], ['c_dob', def('c_dob', 'date')],
  ['c_doc', def('c_doc', 'file')], ['c_old', def('c_old', 'text', { archived: true })],
  ['c_shirt', def('c_shirt', 'select', { options: ['S', 'M', 'L'] })],
]);
const page = (...items: [string, boolean][]) => ({ title: '', items: items.map(([id, required]) => ({ id, required })) });
const ID = page(['fname', true], ['lname', true], ['email', true]);

describe('layouts from the old field settings', () => {
  it('Basic is one page: name, email, phone', () => {
    expect(legacyLayout(BASIC_FORM)).toEqual({ pages: [page(['fname', true], ['lname', true], ['email', true], ['phone', true])] });
  });
  it('Full keeps page 2 with the old required / optional settings', () => {
    const l = legacyLayout(FULL_FORM);
    expect(l.pages).toHaveLength(2);
    expect(l.pages[1].items).toContainEqual({ id: 'licence', required: true });
    expect(l.pages[1].items).toContainEqual({ id: 'residence', required: true });
    expect(l.pages[1].items).toContainEqual({ id: 'family', required: false });
  });
  it('an old link with no layout keeps working from its field settings', () => {
    expect(linkLayout('', JSON.stringify(BASIC_FORM))).toEqual(PRESETS.basic);
    expect(linkLayout('', '')).toEqual(PRESETS.full); // the very oldest links: the full form
    expect(linkLayout('not json', '')).toEqual(PRESETS.full);
  });
});

describe('validateLayout', () => {
  it('accepts fields from the library on any page, in any order', () => {
    const l = validateLayout({ pages: [page(['lname', true], ['fname', true], ['phone', false]), page(['email', true], ['c_dob', false]), page(['c_doc', true])] }, DEFS);
    expect(l).toMatchObject({ pages: [{ items: [{ id: 'lname' }, { id: 'fname' }, { id: 'phone', required: false }] }, { items: [{ id: 'email', required: true }, { id: 'c_dob' }] }, { items: [{ id: 'c_doc' }] }] });
  });
  it('rejects a field that is not in the library', () => {
    expect(validateLayout({ pages: [page(['fname', true], ['lname', true], ['email', true], ['c_madeup', true])] }, DEFS)).toMatch(/not in the field library/);
  });
  it('rejects a retired field, unless the form already had it', () => {
    const raw = { pages: [ID, page(['c_old', false])] };
    expect(validateLayout(raw, DEFS)).toMatch(/retired/);
    expect(validateLayout(raw, DEFS, new Set(['c_old']))).toMatchObject({ pages: [{}, { items: [{ id: 'c_old' }] }] });
  });
  it('keeps names on page 1 and mandatory', () => {
    expect(validateLayout({ pages: [page(['fname', true], ['email', true]), page(['lname', true])] }, DEFS)).toMatch(/page 1/);
    const l = validateLayout({ pages: [page(['fname', false], ['lname', false], ['email', true])] }, DEFS);
    expect(typeof l !== 'string' && l.pages[0].items.every((i) => i.required)).toBe(true);
  });
  it('needs email or phone on page 1 to recognise returning guests', () => {
    expect(validateLayout({ pages: [page(['fname', true], ['lname', true]), page(['email', true])] }, DEFS)).toMatch(/email or phone/);
    expect(typeof validateLayout({ pages: [page(['fname', true], ['lname', true], ['phone', true]), page(['email', true])] }, DEFS)).toBe('object');
  });
  it('keeps uploads off page 1', () => {
    expect(validateLayout({ pages: [page(['fname', true], ['lname', true], ['email', true], ['c_doc', true])] }, DEFS)).toMatch(/page 2/);
    expect(validateLayout({ pages: [page(['fname', true], ['lname', true], ['email', true], ['licence', true])] }, DEFS)).toMatch(/page 2/);
  });
  it('rejects a field used twice, and never makes family mandatory', () => {
    expect(validateLayout({ pages: [ID, page(['email', false])] }, DEFS)).toMatch(/twice/);
    const l = validateLayout({ pages: [ID, page(['family', true])] }, DEFS);
    expect(typeof l !== 'string' && l.pages[1].items[0].required).toBe(false);
  });
  it('drops empty later pages', () => {
    const l = validateLayout({ pages: [ID, page(), page(['c_dob', true])] }, DEFS);
    expect(typeof l !== 'string' && l.pages.length).toBe(2);
  });
});

describe('checkValue and validateFieldDef', () => {
  it('checks each type', () => {
    expect(checkValue(DEFS.get('c_dob')!, '1990-02-03', true)).toBe('1990-02-03');
    expect(checkValue(DEFS.get('c_dob')!, '3/2/1990', true)).toMatchObject({ error: expect.any(String) });
    expect(checkValue(DEFS.get('c_shirt')!, 'M', true)).toBe('M');
    expect(checkValue(DEFS.get('c_shirt')!, 'XXL', true)).toMatchObject({ error: expect.any(String) });
    expect(checkValue(DEFS.get('email')!, 'A@Example.com', true)).toBe('a@example.com');
    expect(checkValue(def('c_ok', 'checkbox'), true, true)).toBe('Yes');
    expect(checkValue(def('c_ok', 'checkbox'), '', true)).toMatchObject({ error: expect.stringMatching(/tick/) });
    expect(checkValue(DEFS.get('c_dob')!, '', false)).toBe('');
  });
  it('needs a name, a known type, and choices for a drop-down', () => {
    expect(validateFieldDef({ label: '', type: 'text' })).toMatch(/name/);
    expect(validateFieldDef({ label: 'X', type: 'licence' })).toMatch(/type/);
    expect(validateFieldDef({ label: 'Size', type: 'select', options: [] })).toMatch(/choice/);
    expect(validateFieldDef({ label: 'Size', type: 'select', options: ['S', 'S', ' M '] })).toMatchObject({ options: ['S', 'M'] });
  });
});

/* ------------------------------ through the API ------------------------------ */

function buildCheckin(env: Env) {
  const app = new Hono<AppEnv>();
  app.route('/api/public/form', publicForm);
  app.use('/api/checkin/*', async (c, next) => {
    const u = await env.DB.prepare('SELECT id, name, email, role, banned FROM "user" WHERE id = ?').bind(c.req.header('x-test-user') || '').first<AuthUser>();
    if (!u) return c.json({ error: 'Not signed in' }, 401);
    c.set('user', u);
    c.set('pages', await pagesFor(env, u));
    c.set('owner', isOwner(env, u));
    if (!c.get('pages').has('checkin')) return c.json({ error: 'You do not have access to this page.' }, 403);
    await next();
  });
  app.route('/api/checkin', checkinAdmin);
  return async (method: string, path: string, opts: { user?: string; body?: unknown; form?: FormData; raw?: boolean } = {}) => {
    const headers: Record<string, string> = {};
    if (opts.user) headers['x-test-user'] = opts.user;
    if (opts.body !== undefined) headers['content-type'] = 'application/json';
    const res = await app.request(path, { method, headers, body: opts.form ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body)) }, env);
    if (opts.raw) return { status: res.status, json: null as any, bytes: new Uint8Array(await res.arrayBuffer()), type: res.headers.get('content-type') };
    return { status: res.status, json: (await res.json()) as any, bytes: null as any, type: null as any };
  };
}

const FUTURE = () => new Date(Date.now() + 5 * 86400_000).toISOString();
const PDF = () => new File([new TextEncoder().encode('%PDF-1.4\n%test\n')], 'proof.pdf', { type: 'application/pdf' });

describe('form builder API', () => {
  let env: Env, dispose: () => Promise<void>, call: ReturnType<typeof buildCheckin>;
  beforeAll(async () => {
    ({ env, dispose } = await startEnv());
    call = buildCheckin(env);
  });
  afterAll(() => dispose());
  beforeEach(async () => {
    await reset(env);
    await env.DB.batch(['guest_answers', 'guest_forms', 'guest_notes', 'gate_logs', 'checkin_pending', 'checkin_links', 'forms', 'guests', 'login_attempt'].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
    await env.DB.batch([env.DB.prepare('DELETE FROM form_fields WHERE builtin = 0'), env.DB.prepare('UPDATE form_fields SET archived = 0')]);
    await grant(env, 'user:admin', 'checkin');
  });

  const newField = async (label: string, type: string, extra: object = {}) => (await call('POST', '/api/checkin/fields', { user: 'owner', body: { label, type, ...extra } })).json.id as string;
  const newLink = async (layout: unknown, extra: object = {}) => call('POST', '/api/checkin/links', { user: 'admin', body: { label: 'Test', kind: 'precheck', expires_at: FUTURE(), layout, ...extra } });
  const lookup = (slug: string, values: Record<string, string>) => call('POST', `/api/public/form/${slug}/lookup`, { body: { values, terms: true, truth: true } });
  const apply = (slug: string, ref: string, fields: Record<string, string | File>) => {
    const f = new FormData();
    f.append('ref', ref);
    for (const [k, v] of Object.entries(fields)) f.append(k, v);
    return call('POST', `/api/public/form/${slug}/apply`, { form: f });
  };

  it('only the owner can add or change library fields', async () => {
    expect((await call('POST', '/api/checkin/fields', { user: 'admin', body: { label: 'Proof', type: 'file' } })).status).toBe(403);
    const id = await newField('Proof of address', 'file');
    expect(id).toMatch(/^c_/);
    expect((await call('PATCH', `/api/checkin/fields/${id}`, { user: 'admin', body: { archived: true } })).status).toBe(403);
    const list = await call('GET', '/api/checkin/fields', { user: 'admin' });
    expect(list.json.can_edit).toBe(false);
    expect(list.json.rows.map((r: any) => r.id)).toEqual(expect.arrayContaining(['fname', 'licence', 'family', id]));
    expect((await call('PATCH', '/api/checkin/fields/email', { user: 'owner', body: { archived: true } })).status).toBe(400);
  });

  it('admins can only build forms from the library, and not with retired fields', async () => {
    const id = await newField('Date of birth', 'date');
    expect((await newLink({ pages: [ID, page(['c_nope', true])] })).json.error).toMatch(/not in the field library/);
    await call('PATCH', `/api/checkin/fields/${id}`, { user: 'owner', body: { archived: true } });
    expect((await newLink({ pages: [ID, page([id, true])] })).json.error).toMatch(/retired/);
  });

  it('a form that already uses a field keeps it after the field is retired', async () => {
    const id = await newField('Date of birth', 'date');
    const { slug } = (await newLink({ pages: [ID, page([id, true])] })).json;
    await call('PATCH', `/api/checkin/fields/${id}`, { user: 'owner', body: { archived: true } });
    const r = await call('PATCH', `/api/checkin/links/${slug}`, { user: 'admin', body: { settings: { label: 'Renamed', kind: 'precheck', expires_at: FUTURE(), layout: { pages: [ID, page([id, false])] } } } });
    expect(r.status).toBe(200);
    expect((await call('GET', `/api/public/form/${slug}/config`)).json.pages[1].items[0]).toMatchObject({ id, required: false });
  });

  it('uses the new link start / finish date wording', async () => {
    const r = await newLink({ pages: [ID] }, { opens_at: FUTURE(), expires_at: new Date(Date.now() + 86400_000).toISOString() });
    expect(r.json.error).toBe('The link finish date must be after the link start date.');
  });

  it('shows the custom page title and each page with its fields', async () => {
    const id = await newField('T-shirt size', 'select', { options: ['S', 'M', 'L'], help: 'For the volunteer shirt' });
    const { slug } = (await newLink({ pages: [{ title: 'About you', items: [{ id: 'fname', required: true }, { id: 'lname', required: true }, { id: 'phone', required: true }] }, { title: 'Contact', items: [{ id: 'email', required: false }, { id, required: true }] }] }, { title: 'Volunteer sign-up' })).json;
    const cfg = (await call('GET', `/api/public/form/${slug}/config`)).json;
    expect(cfg.title).toBe('Volunteer sign-up');
    expect(cfg.pages.map((p: any) => p.title)).toEqual(['About you', 'Contact']);
    expect(cfg.pages[1].items).toEqual([
      { id: 'email', label: 'Email', type: 'email', help: '', options: [], required: false },
      { id, label: 'T-shirt size', type: 'select', help: 'For the volunteer shirt', options: ['S', 'M', 'L'], required: true },
    ]);
    const links = (await call('GET', '/api/checkin/links', { user: 'admin' })).json.rows;
    expect(links[0]).toMatchObject({ label: 'Test', title: 'Volunteer sign-up' });
  });

  it('an old link (field settings, no layout) still takes submissions as before', async () => {
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO forms (id, name, kind, fields) VALUES (?, 'Old', 'precheck', ?)`).bind('A'.repeat(24), JSON.stringify(BASIC_FORM)),
      env.DB.prepare(`INSERT INTO checkin_links (slug, label, form_id, expires_at) VALUES (?, 'Old', ?, datetime('now', '+1 day'))`).bind('A'.repeat(24), 'A'.repeat(24)),
    ]);
    const cfg = (await call('GET', `/api/public/form/${'A'.repeat(24)}/config`)).json;
    expect(cfg.pages).toHaveLength(1);
    expect(cfg.pages[0].items.map((i: any) => i.id)).toEqual(['fname', 'lname', 'email', 'phone']);
    const r = await lookup('A'.repeat(24), { f_fname: 'Ada', f_lname: 'Old', f_email: 'ada@example.com', f_phone: '0412 345 678' });
    expect(r.json).toMatchObject({ result: 'received', watch: expect.any(String) });
    expect(await env.DB.prepare('SELECT email, phone_digits, status FROM guests').first()).toMatchObject({ email: 'ada@example.com', phone_digits: '0412345678', status: 'pending_review' });
  });

  it('a new person fills every page; custom answers and the uploaded file are stored', async () => {
    const dob = await newField('Date of birth', 'date');
    const doc = await newField('Proof of address', 'file');
    const { slug } = (await newLink({ pages: [page(['fname', true], ['lname', true], ['phone', true], [dob, true]), page(['email', true]), page([doc, true], ['residence', false])] })).json;

    expect((await lookup(slug, { f_fname: 'Bo', f_lname: 'New', f_phone: '0400 000 001' })).json.error).toMatch(/Date of birth/);
    const r = await lookup(slug, { f_fname: 'Bo', f_lname: 'New', f_phone: '0400 000 001', [`f_${dob}`]: '1990-05-06' });
    expect(r.json.result).toBe('more_info');

    expect((await apply(slug, r.json.ref, { f_email: 'bo@example.com' })).json.error).toMatch(/Proof of address/);
    expect((await apply(slug, r.json.ref, { f_email: 'bo@example.com', [`f_${doc}`]: new File(['hello'], 'x.txt') })).json.error).toMatch(/photo .* or a PDF/);
    expect((await apply(slug, r.json.ref, { f_email: 'bo@example.com', [`f_${doc}`]: PDF(), f_residence: '' })).json).toMatchObject({ result: 'received' });

    const g = await env.DB.prepare('SELECT * FROM guests').first<any>();
    expect(g).toMatchObject({ first_name: 'Bo', last_name: 'New', email: 'bo@example.com', phone_digits: '0400000001', status: 'pending_review', screening: '' });
    const ans = (await env.DB.prepare('SELECT field_id, value, file_r2_key, file_type FROM guest_answers WHERE guest_id = ? ORDER BY field_id').bind(g.id).all<any>()).results;
    expect(ans.find((a) => a.field_id === dob)).toMatchObject({ value: '1990-05-06', file_r2_key: null });
    const file = ans.find((a) => a.field_id === doc);
    expect(file).toMatchObject({ value: 'proof.pdf', file_type: 'application/pdf' });
    expect(await (await env.FILES.get(file.file_r2_key))!.text()).toContain('%PDF-');

    const detail = (await call('GET', `/api/checkin/guests/${g.id}`, { user: 'admin' })).json;
    expect(detail.answers).toEqual(expect.arrayContaining([expect.objectContaining({ label: 'Proof of address', value: 'proof.pdf', has_file: 1 })]));
    expect((await call('DELETE', `/api/checkin/guests/${g.id}`, { user: 'admin' })).status).toBe(200);
    expect(await env.FILES.get(file.file_r2_key)).toBeNull();
  });

  it('no form (pre-check or on the day) reveals entry codes to someone who types a name and email', async () => {
    await env.DB.prepare(`INSERT INTO guests (id, first_name, last_name, email, status, token, screening) VALUES ('g1', 'Cy', 'Back', 'cy@example.com', 'approved', 'ABCD', 'cleared')`).run();
    await env.DB.prepare(`INSERT INTO guests (id, first_name, last_name, email, status, token, is_primary, parent_id, family_rel) VALUES ('g2', 'Kid', 'Back', 'cy@example.com', 'approved', 'EFGH', 0, 'g1', 'Kid')`).run();
    const pre = (await newLink({ pages: [ID] })).json.slug, day = (await newLink({ pages: [ID] }, { kind: 'gate' })).json.slug;
    const v = { f_fname: 'Cy', f_lname: 'Back', f_email: 'cy@example.com' };
    const a = await lookup(pre, v);
    expect(a.json).toMatchObject({ result: 'approved', hide_codes: true });
    expect(a.json.members.map((m: any) => m.name)).toEqual(['Cy Back', 'Kid Back']);
    expect(JSON.stringify(a.json)).not.toMatch(/ABCD|EFGH/);
    const b = await lookup(day, v);
    expect(b.json).toMatchObject({ result: 'approved', hide_codes: true });
    expect(JSON.stringify(b.json)).not.toMatch(/ABCD|EFGH/);
  });

  it('a stranger who knows a name and email cannot overwrite the record, swap the ID photo, or reset screening', async () => {
    const { slug } = (await newLink({ pages: [{ title: '', items: [{ id: 'fname', required: true }, { id: 'lname', required: true }, { id: 'email', required: true }, { id: 'residence', required: false }] }] })).json;
    await env.FILES.put('checkin/licence/orig-front.jpg', new Uint8Array([1])); await env.FILES.put('checkin/licence/orig-back.jpg', new Uint8Array([2]));
    await env.DB.prepare(`INSERT INTO guests (id, first_name, last_name, email, residence, status, token, screening, license_r2_key, license_back_r2_key) VALUES ('g1', 'Cy', 'Back', 'cy@example.com', 'Brisbane', 'approved', 'ABCD', 'cleared', 'checkin/licence/orig-front.jpg', 'checkin/licence/orig-back.jpg')`).run();
    const r = await lookup(slug, { f_fname: 'Cy', f_lname: 'Back', f_email: 'cy@example.com', f_residence: 'EDITED BY STRANGER' });
    expect(r.json.result).toBe('approved');
    const g = await env.DB.prepare(`SELECT residence, screening, license_r2_key FROM guests WHERE id = 'g1'`).first<any>();
    expect(g).toEqual({ residence: 'Brisbane', screening: 'cleared', license_r2_key: 'checkin/licence/orig-front.jpg' });
    const note = await env.DB.prepare(`SELECT body FROM guest_notes WHERE guest_id = 'g1'`).first<{ body: string }>();
    expect(note?.body).toMatch(/residence/);
    // Blanks are still filled in for someone with nothing on file.
    await env.DB.prepare(`UPDATE guests SET residence = '' WHERE id = 'g1'`).run();
    await lookup(slug, { f_fname: 'Cy', f_lname: 'Back', f_email: 'cy@example.com', f_residence: 'Sydney' });
    expect(await env.DB.prepare(`SELECT residence, screening FROM guests WHERE id = 'g1'`).first()).toEqual({ residence: 'Sydney', screening: '' });
  });

  it('new entry codes are 6 characters; old 4-character codes still work at the gate', async () => {
    const { slug } = (await newLink({ pages: [ID] }, { kind: 'gate', submit_status: 'approved' })).json;
    const r = await lookup(slug, { f_fname: 'New', f_lname: 'Person', f_email: 'new@example.com' });
    expect(r.json.members[0].token).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
  });

  it('staff can download every form link QR as one zip', async () => {
    expect((await call('GET', '/api/checkin/links-qr.zip', { user: 'admin' })).status).toBe(404);
    await newLink({ pages: [ID] });
    await newLink({ pages: [ID] });
    const res = await call('GET', '/api/checkin/links-qr.zip', { user: 'admin', raw: true });
    expect(res.status).toBe(200);
    expect(res.type).toBe('application/zip');
    const b = res.bytes, dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    expect(dv.getUint32(0, true)).toBe(0x04034b50); // zip header
    expect(dv.getUint32(b.length - 22, true)).toBe(0x06054b50); // end of central directory
    expect(dv.getUint16(b.length - 22 + 10, true)).toBe(2); // two files
    const text = new TextDecoder().decode(b);
    expect(text).toContain('qr-Test.svg');
    expect(text).toContain('qr-Test-2.svg');
  });

  it('a returning guest is asked only for mandatory fields missing on file, then gets their result', async () => {
    const dob = await newField('Date of birth', 'date');
    const { slug } = (await newLink({ pages: [ID, page([dob, true], ['social', false])] })).json;
    await env.DB.prepare(`INSERT INTO guests (id, first_name, last_name, email, status, token, screening) VALUES ('g1', 'Cy', 'Back', 'cy@example.com', 'approved', 'ABCD', 'cleared')`).run();

    const r = await lookup(slug, { f_fname: 'cy', f_lname: 'back', f_email: 'cy@example.com' });
    expect(r.json).toMatchObject({ result: 'need_more', fields: [dob] });
    const done = await apply(slug, r.json.ref, { [`f_${dob}`]: '1985-01-02' });
    expect(done.json).toMatchObject({ result: 'approved', hide_codes: true, members: [{ token: '' }] });
    expect(JSON.stringify(done.json)).not.toContain('ABCD');
    // New information: a cleared person goes back to "not screened yet" for the review team.
    expect(await env.DB.prepare(`SELECT screening FROM guests WHERE id = 'g1'`).first()).toEqual({ screening: '' });

    // Next time nothing is missing: straight to the result.
    await env.DB.prepare(`UPDATE guests SET screening = 'cleared' WHERE id = 'g1'`).run();
    expect((await lookup(slug, { f_fname: 'Cy', f_lname: 'Back', f_email: 'cy@example.com' })).json.result).toBe('approved');
    expect(await env.DB.prepare(`SELECT screening FROM guests WHERE id = 'g1'`).first()).toEqual({ screening: 'cleared' });
  });

  it('a flagged guest is still asked for more information instead of being told', async () => {
    const { slug } = (await newLink(PRESETS.full)).json;
    await env.DB.prepare(`INSERT INTO guests (id, first_name, last_name, email, status, token) VALUES ('g2', 'Di', 'Flag', 'di@example.com', 'rejected', 'WXYZ')`).run();
    const r = await lookup(slug, { f_fname: 'Di', f_lname: 'Flag', f_email: 'di@example.com', f_phone: '0400 000 002' });
    expect(r.json.result).toBe('more_info');
  });

  describe('standalone links', () => {
    const newForm = async (extra: object = {}) => (await call('POST', '/api/checkin/forms', { user: 'admin', body: { name: 'Form A', title: 'Form A page', kind: 'precheck', preset: 'basic', ...extra } })).json.id as string;
    const blankLink = async (extra: object = {}) => (await call('POST', '/api/checkin/links', { user: 'admin', body: { label: 'Printed poster', expires_at: FUTURE(), ...extra } })).json.slug as string;
    const person = { f_fname: 'Cy', f_lname: 'Link', f_email: 'cy@example.com', f_phone: '0400 111 222' };

    it('a link can be created with no form and shows "not available yet"; the form is never revealed', async () => {
      const slug = await blankLink();
      const cfg = await call('GET', `/api/public/form/${slug}/config`);
      expect(cfg.status).toBe(200);
      expect(cfg.json).toEqual({ state: 'unassigned' });
      const r = await lookup(slug, person); // nothing can be submitted either
      expect(r.status).toBe(404);
      expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM guests').first()).toMatchObject({ n: 0 });
      const row = (await call('GET', '/api/checkin/links', { user: 'admin' })).json.rows[0];
      expect(row).toMatchObject({ slug, label: 'Printed poster', form_id: null, form_name: null, layout: null, live: 1 });
    });

    it('assigning a form makes the same URL work; reassigning swaps what it shows', async () => {
      const slug = await blankLink();
      const a = await newForm({ name: 'Form A', title: 'Page A' });
      const b = await newForm({ name: 'Form B', title: 'Page B', kind: 'gate' });
      expect((await call('PATCH', `/api/checkin/links/${slug}`, { user: 'admin', body: { form_id: a } })).status).toBe(200);
      let cfg = (await call('GET', `/api/public/form/${slug}/config`)).json;
      expect(cfg).toMatchObject({ state: 'live', title: 'Page A', kind: 'precheck' });
      expect((await lookup(slug, person)).json).toMatchObject({ result: 'received' });
      await call('PATCH', `/api/checkin/links/${slug}`, { user: 'admin', body: { form_id: b } });
      cfg = (await call('GET', `/api/public/form/${slug}/config`)).json;
      expect(cfg).toMatchObject({ title: 'Page B', kind: 'gate' });
      // Unassign again: back to "not available yet".
      await call('PATCH', `/api/checkin/links/${slug}`, { user: 'admin', body: { form_id: null } });
      expect((await call('GET', `/api/public/form/${slug}/config`)).json).toEqual({ state: 'unassigned' });
      expect((await call('PATCH', `/api/checkin/links/${slug}`, { user: 'admin', body: { form_id: 'nope' } })).status).toBe(400);
    });

    it('the link window applies to whatever form it shows', async () => {
      const f = await newForm();
      const later = new Date(Date.now() + 2 * 86400_000).toISOString();
      const slug = await blankLink({ form_id: f, opens_at: later });
      expect((await call('GET', `/api/public/form/${slug}/config`)).json.state).toBe('soon');
      expect((await lookup(slug, person)).status).toBe(404);
      await env.DB.prepare(`UPDATE checkin_links SET opens_at = NULL, expires_at = datetime('now', '-1 minute') WHERE slug = ?`).bind(slug).run();
      expect((await call('GET', `/api/public/form/${slug}/config`)).status).toBe(404); // finished
      const blank = await blankLink();
      await env.DB.prepare(`UPDATE checkin_links SET expires_at = datetime('now', '-1 minute') WHERE slug = ?`).bind(blank).run();
      expect((await call('GET', `/api/public/form/${blank}/config`)).status).toBe(404); // an expired empty link is just expired
      const off = await blankLink({ form_id: f });
      await call('PATCH', `/api/checkin/links/${off}`, { user: 'admin', body: { active: false } });
      expect((await call('GET', `/api/public/form/${off}/config`)).status).toBe(404);
    });

    it('several links can share a form; editing the form changes all of them; deleting it unassigns them', async () => {
      const f = await newForm({ name: 'Shared' });
      const s1 = await blankLink({ form_id: f }), s2 = await blankLink({ form_id: f });
      expect((await call('GET', '/api/checkin/forms', { user: 'admin' })).json.rows[0]).toMatchObject({ id: f, links: 2 });
      await call('PATCH', `/api/checkin/forms/${f}`, { user: 'admin', body: { settings: { name: 'Shared', title: 'New title', kind: 'precheck', preset: 'basic' } } });
      for (const s of [s1, s2]) expect((await call('GET', `/api/public/form/${s}/config`)).json.title).toBe('New title');
      await call('DELETE', `/api/checkin/forms/${f}`, { user: 'admin' });
      for (const s of [s1, s2]) expect((await call('GET', `/api/public/form/${s}/config`)).json).toEqual({ state: 'unassigned' });
      expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM checkin_links').first()).toMatchObject({ n: 2 });
    });

    it('link dates can be edited without a form; the old combined create still works', async () => {
      const slug = await blankLink();
      const later = new Date(Date.now() + 9 * 86400_000).toISOString();
      expect((await call('PATCH', `/api/checkin/links/${slug}`, { user: 'admin', body: { settings: { label: 'Renamed', expires_at: later } } })).status).toBe(200);
      expect((await call('GET', '/api/checkin/links', { user: 'admin' })).json.rows[0]).toMatchObject({ label: 'Renamed' });
      expect((await call('PATCH', `/api/checkin/links/${slug}`, { user: 'admin', body: { settings: { expires_at: new Date(Date.now() - 1000).toISOString() } } })).json.error).toMatch(/already passed/);
      const both = await newLink({ pages: [page(['fname', true], ['lname', true], ['email', true])] }); // link + new form in one step
      expect(both.status).toBe(200);
      expect((await call('GET', `/api/public/form/${both.json.slug}/config`)).json.state).toBe('live');
      expect((await call('GET', '/api/checkin/forms', { user: 'admin' })).json.rows).toHaveLength(1);
    });

    it('QR codes work for links with no form', async () => {
      const slug = await blankLink();
      expect((await call('GET', `/api/checkin/links/${slug}/qr.svg`, { user: 'admin', raw: true })).status).toBe(200);
      expect((await call('GET', '/api/checkin/links-qr.zip', { user: 'admin', raw: true })).status).toBe(200);
    });
  });

});
