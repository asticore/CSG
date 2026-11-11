import { Hono } from 'hono';
import type { AppEnv } from './types';
import { actor, audit, clientIp, str } from './util';
import { STARTER_MODULES } from './training-starter';

type Q = { q: string; options: string[]; answer: number };
type Mod = { id: string; title: string; body: string; video_url: string | null; quiz: string; sort: number; active: number; updated_at: string };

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
  const mods = (await c.env.DB.prepare('SELECT * FROM training_modules WHERE active = 1 ORDER BY sort, title').all<Mod>()).results;
  const done = (await c.env.DB.prepare('SELECT module_id, completed_at FROM training_completions WHERE user_id = ?').bind(c.get('user').id).all<{ module_id: string; completed_at: string }>()).results;
  return c.json({
    modules: mods.map((m) => ({ id: m.id, title: m.title, body: m.body, video_url: m.video_url, quiz: (JSON.parse(m.quiz) as Q[]).map(({ q, options }) => ({ q, options })) })),
    completed: Object.fromEntries(done.map((d) => [d.module_id, d.completed_at])),
  });
});
// Graded on the server; completion is only recorded when every answer is right.
training.post('/:id/complete', async (c) => {
  const m = await c.env.DB.prepare('SELECT * FROM training_modules WHERE id = ? AND active = 1').bind(c.req.param('id')).first<Mod>();
  if (!m) return c.json({ error: 'Module not found' }, 404);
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
  const mods = (await c.env.DB.prepare('SELECT * FROM training_modules ORDER BY sort, title').all<Mod>()).results.map((m) => ({ ...m, quiz: JSON.parse(m.quiz) }));
  const people = (await c.env.DB.prepare(`SELECT u.id, u.name, u.email, u.role, u.banned FROM "user" u ORDER BY u.role DESC, u.name`).all()).results;
  const done = (await c.env.DB.prepare('SELECT user_id, module_id, completed_at FROM training_completions').all()).results;
  return c.json({ modules: mods, people, completions: done });
});
trainingAdmin.post('/', async (c) => {
  const b: any = await c.req.json().catch(() => ({}));
  const title = str(b.title, 120);
  if (!title) return c.json({ error: 'Enter a title.' }, 400);
  let quiz: Q[];
  try { quiz = cleanQuiz(b.quiz ?? []); } catch (e) { return c.json({ error: (e as Error).message }, 400); }
  const id = b.id && /^[A-Za-z0-9_-]{1,40}$/.test(b.id) ? b.id : crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  await c.env.DB.prepare(
    `INSERT INTO training_modules (id, title, body, video_url, quiz, sort, active, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(id) DO UPDATE SET title = excluded.title, body = excluded.body, video_url = excluded.video_url, quiz = excluded.quiz, sort = excluded.sort, active = excluded.active, updated_at = excluded.updated_at`,
  ).bind(id, title, str(b.body, 20000), cleanUrl(b.video_url) || null, JSON.stringify(quiz), Number(b.sort) || 0, b.active === false ? 0 : 1).run();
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
