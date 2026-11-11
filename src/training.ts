import { Hono } from 'hono';
import type { AppEnv } from './types';
import { actor, audit, clientIp, str } from './util';
import { STARTER_MODULES } from './training-starter';
import { ROLES } from './events';
import type { Env } from './types';
import { fallbackRole } from './pages';

type Q = { q: string; options: string[]; answer: number };
type Mod = { id: string; title: string; body: string; video_url: string | null; quiz: string; sort: number; active: number; updated_at: string; audience?: string };

/**
 * Who a module is for. [] = everyone. Otherwise anyone matching at least one target:
 * role:admin | role:user (login type), arole:<access role id>, type:Volunteer | type:Casual (profile type), tag:<tag> (profile tag), event:<role> (event role).
 */
const TARGET = /^(role|arole|type|tag|event):[^\s].{0,59}$/;
export function cleanAudience(v: unknown): string[] {
  if (v == null || v === '') return [];
  if (!Array.isArray(v) || v.length > 40) throw new Error('Choose up to 40 groups.');
  const out: string[] = [];
  for (const x of v) {
    const t = str(x, 64);
    if (!TARGET.test(t)) throw new Error('Unknown group: ' + t);
    if (!out.some((o) => o.toLowerCase() === t.toLowerCase())) out.push(t);
  }
  return out;
}
export const audienceOf = (m: { audience?: string | null }): string[] => { try { const a = JSON.parse(m.audience || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } };
/** Matching is case-insensitive, so "tag:driver" matches a profile tagged "Driver". */
export const isFor = (audience: string[], targets: Set<string>) => !audience.length || audience.some((a) => targets.has(a.toLowerCase()));

type Person = { id: string; role: string; superAdmin?: unknown };
/** The targets each login belongs to (lower-cased): login role, their linked profile's type and tags, and every event role they have held. */
export async function targetsFor(env: Env, people: Person[]): Promise<Map<string, Set<string>>> {
  const out = new Map(people.map((p) => [p.id, new Set([`role:${p.role === 'admin' ? 'admin' : 'user'}`])]));
  const fallback = new Map(people.map((p) => [p.id, fallbackRole(p)]));
  if (!people.length) return out;
  const one = people.length === 1, id = people[0].id;
  const [staff, roles, aroles] = await Promise.all([
    (one ? env.DB.prepare('SELECT user_id, data FROM staff WHERE user_id = ?').bind(id) : env.DB.prepare('SELECT user_id, data FROM staff WHERE user_id IS NOT NULL')).all<{ user_id: string; data: string }>(),
    (one ? env.DB.prepare('SELECT DISTINCT user_id, role FROM event_roles WHERE user_id = ?').bind(id) : env.DB.prepare('SELECT DISTINCT user_id, role FROM event_roles')).all<{ user_id: string; role: string }>(),
    (one ? env.DB.prepare('SELECT user_id, role_id FROM user_roles WHERE user_id = ?').bind(id) : env.DB.prepare('SELECT user_id, role_id FROM user_roles')).all<{ user_id: string; role_id: string }>(),
  ]);
  for (const r of aroles.results) { out.get(r.user_id)?.add(`arole:${r.role_id.toLowerCase()}`); fallback.delete(r.user_id); }
  for (const [u, r] of fallback) out.get(u)?.add(`arole:${r}`); // no roles assigned yet: their built-in role
  for (const s of staff.results) {
    const t = out.get(s.user_id); if (!t) continue;
    let d: any = {}; try { d = JSON.parse(s.data) || {}; } catch {}
    t.add(`type:${String(d.type || 'Volunteer').toLowerCase()}`);
    for (const g of Array.isArray(d.tags) ? d.tags : []) if (typeof g === 'string' && g.trim()) t.add(`tag:${g.trim().toLowerCase()}`);
  }
  for (const r of roles.results) out.get(r.user_id)?.add(`event:${r.role.toLowerCase()}`);
  return out;
}

function cleanQuiz(v: unknown): Q[] {
  if (!Array.isArray(v) || v.length > 20) throw new Error('Up to 20 quiz questions.');
  return v.map((x: any) => {
    const options = Array.isArray(x?.options) ? x.options.map((o: unknown) => str(o, 200)).filter(Boolean).slice(0, 6) : [];
    const answer = Number(x?.answer);
    if (!str(x?.q, 300) || options.length < 2 || !Number.isInteger(answer) || answer < 0 || answer >= options.length) throw new Error('Each question needs text, 2-6 options and a correct answer.');
    return { q: str(x.q, 300), options, answer };
  });
}
const cleanUrl = (v: unknown) => { const u = str(v, 500); return /^https:\/\/[^\s"'<>]+$/.test(u) ? u : ''; };

/** Volunteer view ('training' page): modules without the answers, plus what I have completed. */
export const training = new Hono<AppEnv>();
training.get('/', async (c) => {
  const u = c.get('user');
  const mine = (await targetsFor(c.env, [u])).get(u.id)!;
  const mods = (await c.env.DB.prepare('SELECT * FROM training_modules WHERE active = 1 ORDER BY sort, title').all<Mod>()).results.filter((m) => isFor(audienceOf(m), mine));
  const done = (await c.env.DB.prepare('SELECT module_id, completed_at FROM training_completions WHERE user_id = ?').bind(c.get('user').id).all<{ module_id: string; completed_at: string }>()).results;
  return c.json({
    modules: mods.map((m) => ({ id: m.id, title: m.title, body: m.body, video_url: m.video_url, quiz: (JSON.parse(m.quiz) as Q[]).map(({ q, options }) => ({ q, options })) })),
    completed: Object.fromEntries(done.map((d) => [d.module_id, d.completed_at])),
  });
});
// Graded on the server; completion is only recorded when every answer is right.
training.post('/:id/complete', async (c) => {
  const m = await c.env.DB.prepare('SELECT * FROM training_modules WHERE id = ? AND active = 1').bind(c.req.param('id')).first<Mod>();
  const u = c.get('user');
  if (!m || !isFor(audienceOf(m), (await targetsFor(c.env, [u])).get(u.id)!)) return c.json({ error: 'Module not found' }, 404);
  const b: any = await c.req.json().catch(() => ({}));
  const quiz = JSON.parse(m.quiz) as Q[];
  const answers: unknown[] = Array.isArray(b.answers) ? b.answers : [];
  const wrong = quiz.map((q, i) => (Number(answers[i]) === q.answer ? -1 : i)).filter((i) => i >= 0);
  if (wrong.length) return c.json({ ok: false, correct: quiz.length - wrong.length, total: quiz.length, wrong });
  await c.env.DB.prepare(`INSERT INTO training_completions (user_id, module_id) VALUES (?, ?) ON CONFLICT DO UPDATE SET completed_at = datetime('now')`).bind(c.get('user').id, m.id).run();
  await audit(c.env, actor(c), 'training.complete', m.title, clientIp(c), c.get('user').id);
  return c.json({ ok: true, correct: quiz.length, total: quiz.length });
});

/** Admin ('training_admin' page): full modules with answers, and everyone's progress. */
export const trainingAdmin = new Hono<AppEnv>();
trainingAdmin.get('/', async (c) => {
  const mods = (await c.env.DB.prepare('SELECT * FROM training_modules ORDER BY sort, title').all<Mod>()).results.map((m) => ({ ...m, quiz: JSON.parse(m.quiz), audience: audienceOf(m) }));
  const people = (await c.env.DB.prepare(`SELECT u.id, u.name, u.email, u.role, u.banned, u."superAdmin" AS superAdmin FROM "user" u ORDER BY u.role DESC, u.name`).all<Person & Record<string, unknown>>()).results;
  const done = (await c.env.DB.prepare('SELECT user_id, module_id, completed_at FROM training_completions').all()).results;
  const T = await targetsFor(c.env, people);
  // Groups to choose from: profile types and tags in use (plus the tag shortcuts in Settings) and the event roles.
  const staff = (await c.env.DB.prepare('SELECT data FROM staff').all<{ data: string }>()).results;
  const set = await c.env.DB.prepare("SELECT value FROM settings WHERE key = 'main'").first<{ value: string }>();
  const types = new Set(['Volunteer', 'Casual']), tags = new Map<string, string>();
  const addTag = (g: unknown) => { if (typeof g === 'string' && g.trim() && !tags.has(g.trim().toLowerCase())) tags.set(g.trim().toLowerCase(), g.trim().slice(0, 50)); };
  for (const r of staff) { try { const d = JSON.parse(r.data) || {}; if (typeof d.type === 'string' && d.type.trim()) types.add(d.type.trim().slice(0, 50)); (Array.isArray(d.tags) ? d.tags : []).forEach(addTag); } catch {} }
  try { const st = set ? JSON.parse(set.value) : {}; (Array.isArray(st?.profileTags) ? st.profileTags : []).forEach(addTag); } catch {}
  return c.json({
    modules: mods,
    people: people.map((p) => ({ ...p, targets: [...(T.get(p.id) || [])] })),
    completions: done,
    groups: { access_roles: (await c.env.DB.prepare('SELECT id, name FROM access_roles ORDER BY sort, name').all()).results, types: [...types], tags: [...tags.values()].sort((a, b) => a.localeCompare(b)), event_roles: [...ROLES] },
  });
});
trainingAdmin.post('/', async (c) => {
  const b: any = await c.req.json().catch(() => ({}));
  const title = str(b.title, 120);
  if (!title) return c.json({ error: 'Enter a title.' }, 400);
  let quiz: Q[], aud: string[];
  try { quiz = cleanQuiz(b.quiz ?? []); aud = cleanAudience(b.audience); } catch (e) { return c.json({ error: (e as Error).message }, 400); }
  const id = b.id && /^[A-Za-z0-9_-]{1,40}$/.test(b.id) ? b.id : crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  await c.env.DB.prepare(
    `INSERT INTO training_modules (id, title, body, video_url, quiz, sort, active, audience, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(id) DO UPDATE SET title = excluded.title, body = excluded.body, video_url = excluded.video_url, quiz = excluded.quiz, sort = excluded.sort, active = excluded.active, audience = excluded.audience, updated_at = excluded.updated_at`,
  ).bind(id, title, str(b.body, 20000), cleanUrl(b.video_url) || null, JSON.stringify(quiz), Number(b.sort) || 0, b.active === false ? 0 : 1, JSON.stringify(aud)).run();
  await audit(c.env, actor(c), 'training.save', title, clientIp(c), c.get('user').id);
  return c.json({ id });
});
// Install the role starter modules. Existing modules with the same id (including edited ones) are left alone.
trainingAdmin.post('/starter', async (c) => {
  const res = await c.env.DB.batch(STARTER_MODULES.map((m) => c.env.DB.prepare(
    `INSERT OR IGNORE INTO training_modules (id, title, body, quiz, sort, active, updated_at) VALUES (?, ?, ?, ?, ?, 1, datetime('now'))`,
  ).bind(m.id, m.title, m.body, JSON.stringify(cleanQuiz(m.quiz)), m.sort)));
  const added = res.reduce((n, r) => n + (r.meta.changes || 0), 0);
  await audit(c.env, actor(c), 'training.starter', `${added} module(s) added`, clientIp(c), c.get('user').id);
  return c.json({ added });
});
trainingAdmin.delete('/:id', async (c) => {
  await c.env.DB.prepare('DELETE FROM training_modules WHERE id = ?').bind(c.req.param('id')).run();
  await audit(c.env, actor(c), 'training.delete', c.req.param('id'), clientIp(c), c.get('user').id);
  return c.json({ ok: true });
});
// Reset someone's completion (e.g. after the module changed).
trainingAdmin.delete('/:id/completions/:user', async (c) => {
  await c.env.DB.prepare('DELETE FROM training_completions WHERE module_id = ? AND user_id = ?').bind(c.req.param('id'), c.req.param('user')).run();
  return c.json({ ok: true });
});
