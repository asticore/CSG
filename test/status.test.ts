import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { checkinAdmin, publicForm } from '../src/checkin';
import { isOwner, pagesFor } from '../src/pages';
import type { AppEnv, AuthUser, Env } from '../src/types';
import { grant, reset, startEnv } from './helpers';

function build(env: Env) {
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
  return async (method: string, path: string, opts: { user?: string; body?: unknown; form?: FormData } = {}) => {
    const headers: Record<string, string> = {};
    if (opts.user) headers['x-test-user'] = opts.user;
    if (opts.body !== undefined) headers['content-type'] = 'application/json';
    const res = await app.request(path, { method, headers, body: opts.form ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body)) }, env);
    return { status: res.status, json: (await res.json()) as any };
  };
}

const FUTURE = () => new Date(Date.now() + 5 * 86400_000).toISOString();
const item = (id: string) => ({ id, required: true });
const ONE_PAGE = { pages: [{ title: '', items: ['fname', 'lname', 'email'].map(item) }] };
const TWO_PAGES = { pages: [{ title: '', items: ['fname', 'lname', 'email'].map(item) }, { title: '', items: [{ id: 'residence', required: true }] }] };

describe('status on submit, waiting page and bulk status', () => {
  let env: Env, dispose: () => Promise<void>, call: ReturnType<typeof build>;
  beforeAll(async () => { ({ env, dispose } = await startEnv()); call = build(env); });
  afterAll(() => dispose());
  beforeEach(async () => {
    await reset(env);
    await env.DB.batch(['guest_answers', 'guest_forms', 'guest_notes', 'gate_logs', 'checkin_pending', 'checkin_links', 'guests', 'login_attempt'].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
    await grant(env, 'user:admin', 'checkin');
  });

  const newLink = async (layout: unknown, submit_status?: string) =>
    call('POST', '/api/checkin/links', { user: 'admin', body: { label: 'Test', kind: 'precheck', expires_at: FUTURE(), layout, submit_status } });
  const lookup = (slug: string, who = 'Ada') => call('POST', `/api/public/form/${slug}/lookup`, { body: { values: { f_fname: who, f_lname: 'Test', f_email: `${who.toLowerCase()}@example.com` }, terms: true, truth: true } });
  const status = (slug: string, ref: string) => call('GET', `/api/public/form/${slug}/status?ref=${ref}`);
  const guest = (first = 'Ada') => env.DB.prepare('SELECT * FROM guests WHERE first_name = ?').bind(first).first<any>();
  const setStatus = (first: string, st: string) => env.DB.prepare('UPDATE guests SET status = ? WHERE first_name = ?').bind(st, first).run();

  it('defaults to pending review, and rejects an unknown setting', async () => {
    const { slug } = (await newLink(ONE_PAGE)).json;
    expect((await call('GET', '/api/checkin/links', { user: 'admin' })).json.rows[0].submit_status).toBe('pending_review');
    expect((await lookup(slug)).json.result).toBe('received');
    expect((await guest()).status).toBe('pending_review');
    expect((await newLink(ONE_PAGE, 'rejected')).json.error).toMatch(/status/);
  });

  it('a one-page auto-approve form approves a new person and shows their entry code', async () => {
    const { slug } = (await newLink(ONE_PAGE, 'approved')).json;
    const r = await lookup(slug);
    const g = await guest();
    expect(g).toMatchObject({ status: 'approved', screening: '' }); // approved, but nobody has screened them yet
    expect(r.json).toMatchObject({ result: 'approved', members: [{ token: g.token, rel: 'Primary' }] });
  });

  it('a multi-page auto-conditional form makes the new person conditional after the last page', async () => {
    const { slug } = (await newLink(TWO_PAGES, 'conditional')).json;
    const r = await lookup(slug);
    expect(r.json.result).toBe('more_info');
    const f = new FormData();
    f.append('ref', r.json.ref); f.append('f_residence', 'Brisbane');
    expect((await call('POST', `/api/public/form/${slug}/apply`, { form: f })).json).toMatchObject({ result: 'conditional', name: 'Ada Test' });
    expect((await guest()).status).toBe('conditional');
  });

  it('a returning person moves up only from pending review; nobody moves down and rejected stays rejected', async () => {
    const { slug: pend } = (await newLink(ONE_PAGE)).json;
    await lookup(pend, 'Ada'); await lookup(pend, 'Bob'); await lookup(pend, 'Cy');
    await setStatus('Bob', 'rejected'); await setStatus('Cy', 'approved');
    const { slug: cond } = (await newLink(ONE_PAGE, 'conditional')).json;
    expect((await lookup(cond, 'Ada')).json.result).toBe('conditional');
    expect((await lookup(cond, 'Bob')).json.result).toBe('pending');
    expect((await lookup(cond, 'Cy')).json.result).toBe('approved');
    expect([(await guest('Ada')).status, (await guest('Bob')).status, (await guest('Cy')).status]).toEqual(['conditional', 'rejected', 'approved']);
    const log = await env.DB.prepare(`SELECT guest_name, status_at_time FROM gate_logs WHERE action = 'STATUS SET BY FORM'`).all();
    expect(log.results).toEqual([{ guest_name: 'Ada Test', status_at_time: 'conditional' }]);
  });

  it('the waiting page sees pending, never a rejection, then the result once approved', async () => {
    const { slug } = (await newLink(ONE_PAGE)).json;
    const { watch } = (await lookup(slug)).json;
    expect(watch).toMatch(/^[A-Za-z0-9]{32}$/);
    expect((await status(slug, watch)).json).toEqual({ result: 'pending', watch });
    await setStatus('Ada', 'rejected');
    expect((await status(slug, watch)).json.result).toBe('pending');
    await setStatus('Ada', 'approved');
    const r = await status(slug, watch);
    expect(r.json).toMatchObject({ result: 'approved', members: [{ token: (await guest()).token }] });
    expect((await status(slug, watch)).json.result).toBe('stopped'); // one result per wait
  });

  it('keeps answering after the link closes, and refuses a wrong ref or another link', async () => {
    const { slug } = (await newLink(ONE_PAGE)).json;
    const { slug: other } = (await newLink(ONE_PAGE)).json;
    const { watch } = (await lookup(slug)).json;
    expect((await status(other, watch)).json.result).toBe('stopped');
    expect((await status(slug, 'x'.repeat(32))).json.result).toBe('stopped');
    await env.DB.prepare('UPDATE checkin_links SET active = 0 WHERE slug = ?').bind(slug).run();
    await setStatus('Ada', 'conditional');
    expect((await status(slug, watch)).json).toMatchObject({ result: 'conditional', name: 'Ada Test' });
  });

  it('a returning person still pending gets a watch ref too', async () => {
    const { slug } = (await newLink(ONE_PAGE)).json;
    await lookup(slug);
    expect((await lookup(slug)).json).toMatchObject({ result: 'pending', watch: expect.any(String) });
  });

  it('bulk status changes only the ticked people and reports how many changed', async () => {
    const { slug } = (await newLink(ONE_PAGE)).json;
    for (const n of ['Ada', 'Bob', 'Cy', 'Di']) await lookup(slug, n);
    await setStatus('Cy', 'approved');
    const ids = await Promise.all(['Ada', 'Bob', 'Cy'].map(async (n) => (await guest(n)).id));
    const r = await call('POST', '/api/checkin/guests/bulk-status', { user: 'admin', body: { ids, status: 'approved' } });
    expect(r.json).toEqual({ ok: true, changed: 2, selected: 3 });
    expect((await env.DB.prepare('SELECT first_name, status FROM guests ORDER BY first_name').all()).results.map((x: any) => x.status)).toEqual(['approved', 'approved', 'approved', 'pending_review']);
    expect((await env.DB.prepare(`SELECT detail FROM audit_log WHERE action = 'checkin.status-bulk'`).first<any>())).toBeTruthy();
  });

  it('bulk status checks its input and needs the check-in page', async () => {
    expect((await call('POST', '/api/checkin/guests/bulk-status', { user: 'admin', body: { ids: ['x'], status: 'maybe' } })).status).toBe(400);
    expect((await call('POST', '/api/checkin/guests/bulk-status', { user: 'admin', body: { ids: [], status: 'approved' } })).status).toBe(400);
    expect((await call('POST', '/api/checkin/guests/bulk-status', { user: 'vol', body: { ids: ['x'], status: 'approved' } })).status).toBe(403);
  });
});
