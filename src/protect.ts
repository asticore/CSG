import { Hono } from 'hono';
import type { AppEnv, AuthUser, Env } from './types';
import { actor, audit, clientIp, str } from './util';
import { pagesFor } from './pages';

/**
 * Protectors: sweeps and minor incident reports.
 *  - 'protect': see the sweeps sent to me, report back (done, found anything, notes), file minor incident reports.
 *  - 'protect_admin': start a sweep for an event (all its protectors or chosen ones), close it, see every result and incident.
 * A "protector on the event" is someone rostered on the event (any event role) whose pages include 'protect'.
 */
export const protect = new Hono<AppEnv>();

const isAdmin = (c: any) => c.get('pages').has('protect_admin');
const iso = (v: unknown) => { const d = new Date(String(v ?? '')); return isNaN(d.getTime()) ? null : d.toISOString(); };
const needAdmin = async (c: any, next: any) => (isAdmin(c) ? next() : c.json({ error: 'Only sweep admins can do this.' }, 403));

/** People rostered on the event who hold the 'protect' page (they can see and answer sweeps). */
export async function eventProtectors(env: Env, eventId: string): Promise<{ id: string; name: string }[]> {
  const rows = (await env.DB.prepare(
    `SELECT DISTINCT u.id, u.name, u.email, u.role, u.banned, u."superAdmin" FROM event_roles r JOIN "user" u ON u.id = r.user_id
      WHERE r.event_id = ? AND u.banned = 0 ORDER BY u.name`,
  ).bind(eventId).all<AuthUser>()).results;
  const out: { id: string; name: string }[] = [];
  for (const u of rows) if ((await pagesFor(env, u)).has('protect')) out.push({ id: u.id, name: u.name });
  return out;
}

/** Events I can pick: admins see recent and upcoming events; protectors see the ones they are rostered on. */
async function myEvents(c: any) {
  const since = new Date(Date.now() - 14 * 86400_000).toISOString();
  return isAdmin(c)
    ? (await c.env.DB.prepare('SELECT id, name, starts_at, ends_at FROM events WHERE ends_at >= ? ORDER BY starts_at LIMIT 200').bind(since).all()).results
    : (await c.env.DB.prepare('SELECT DISTINCT e.id, e.name, e.starts_at, e.ends_at FROM events e JOIN event_roles r ON r.event_id = e.id WHERE r.user_id = ? AND e.ends_at >= ? ORDER BY e.starts_at').bind(c.get('user').id, since).all()).results;
}

// My sweeps (pending first, then the last 30 I answered), my incident reports and the events I can report on.
protect.get('/', async (c) => {
  const u = c.get('user');
  const sweeps = (await c.env.DB.prepare(
    `SELECT s.id, s.event_id, e.name AS event_name, s.area, s.instructions, s.created_by_name, s.created_at, s.closed_at,
            t.status, t.found, t.notes, t.reported_at
       FROM sweep_targets t JOIN sweeps s ON s.id = t.sweep_id LEFT JOIN events e ON e.id = s.event_id
      WHERE t.user_id = ? AND (t.status = 'pending' OR t.reported_at >= ?)
      ORDER BY (t.status = 'pending') DESC, s.created_at DESC LIMIT 60`,
  ).bind(u.id, new Date(Date.now() - 30 * 86400_000).toISOString()).all()).results;
  const incidents = (await c.env.DB.prepare(
    `SELECT i.id, i.event_id, e.name AS event_name, i.occurred_at, i.location, i.description, i.action_taken, i.follow_up, i.created_at, i.reviewed_at
       FROM incidents i LEFT JOIN events e ON e.id = i.event_id WHERE i.user_id = ? ORDER BY i.created_at DESC LIMIT 30`,
  ).bind(u.id).all()).results;
  return c.json({ admin: isAdmin(c), can_report: c.get('pages').has('protect') || isAdmin(c), sweeps, incidents, events: await myEvents(c) });
});

// Report back on a sweep sent to me. Can be corrected until the admin closes the sweep.
protect.post('/sweeps/:id/report', async (c) => {
  const id = Number(c.req.param('id')), u = c.get('user');
  const s = await c.env.DB.prepare('SELECT s.closed_at FROM sweep_targets t JOIN sweeps s ON s.id = t.sweep_id WHERE t.sweep_id = ? AND t.user_id = ?').bind(id, u.id).first<{ closed_at: string | null }>();
  if (!s) return c.json({ error: 'This sweep was not sent to you.' }, 404);
  if (s.closed_at) return c.json({ error: 'This sweep has been closed.' }, 400);
  const b: any = await c.req.json().catch(() => ({}));
  if (typeof b.found !== 'boolean') return c.json({ error: 'Say whether you found anything.' }, 400);
  const notes = str(b.notes, 4000);
  if (b.found && !notes) return c.json({ error: 'Describe what you found.' }, 400);
  await c.env.DB.prepare(`UPDATE sweep_targets SET status = 'done', found = ?, notes = ?, reported_at = ? WHERE sweep_id = ? AND user_id = ?`)
    .bind(b.found ? 1 : 0, notes, new Date().toISOString(), id, u.id).run();
  await audit(c.env, actor(c), 'sweep.report', `${id}: ${b.found ? 'found something' : 'all clear'}`, clientIp(c), u.id);
  return c.json({ ok: true });
});

// File a minor incident report. Protectors can tie it to an event they are rostered on; admins to any event.
protect.post('/incidents', async (c) => {
  const u = c.get('user');
  if (!c.get('pages').has('protect') && !isAdmin(c)) return c.json({ error: 'You do not have access to this page.' }, 403);
  const b: any = await c.req.json().catch(() => ({}));
  const description = str(b.description, 6000);
  if (!description) return c.json({ error: 'Describe what happened.' }, 400);
  const occurred = b.occurred_at ? iso(b.occurred_at) : new Date().toISOString();
  if (!occurred) return c.json({ error: 'Enter a valid time.' }, 400);
  if (Date.parse(occurred) > Date.now() + 10 * 60_000) return c.json({ error: 'The time cannot be in the future.' }, 400);
  const eventId = str(b.event_id, 40) || null;
  if (eventId) {
    const ok = isAdmin(c)
      ? await c.env.DB.prepare('SELECT 1 FROM events WHERE id = ?').bind(eventId).first()
      : await c.env.DB.prepare('SELECT 1 FROM event_roles WHERE event_id = ? AND user_id = ?').bind(eventId, u.id).first();
    if (!ok) return c.json({ error: isAdmin(c) ? 'Event not found.' : 'You are not rostered on that event.' }, 400);
  }
  const r = await c.env.DB.prepare(
    'INSERT INTO incidents (event_id, user_id, reporter_name, occurred_at, location, description, action_taken, follow_up, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).bind(eventId, u.id, u.name, occurred, str(b.location, 200), description, str(b.action_taken, 4000), b.follow_up ? 1 : 0, new Date().toISOString()).run();
  await audit(c.env, actor(c), 'incident.create', `${r.meta.last_row_id}${eventId ? ` (${eventId})` : ''}`, clientIp(c), u.id);
  return c.json({ id: r.meta.last_row_id });
});

/* ------------------------------ sweep admins ------------------------------ */

// Everything an admin needs: events, recent sweeps with each protector's answer, recent incidents.
protect.get('/admin', needAdmin, async (c) => {
  const sweeps = (await c.env.DB.prepare(
    `SELECT s.*, e.name AS event_name FROM sweeps s LEFT JOIN events e ON e.id = s.event_id ORDER BY s.closed_at IS NOT NULL, s.created_at DESC LIMIT 100`,
  ).all<any>()).results;
  const targets = sweeps.length
    ? (await c.env.DB.prepare(`SELECT t.sweep_id, t.user_id, u.name, t.status, t.found, t.notes, t.reported_at FROM sweep_targets t JOIN "user" u ON u.id = t.user_id WHERE t.sweep_id IN (${sweeps.map(() => '?').join(',')}) ORDER BY u.name`)
      .bind(...sweeps.map((s) => s.id)).all<any>()).results
    : [];
  const incidents = (await c.env.DB.prepare(
    `SELECT i.*, e.name AS event_name FROM incidents i LEFT JOIN events e ON e.id = i.event_id ORDER BY i.reviewed_at IS NOT NULL, i.created_at DESC LIMIT 200`,
  ).all()).results;
  return c.json({
    sweeps: sweeps.map((s) => ({ ...s, targets: targets.filter((t) => t.sweep_id === s.id).map(({ sweep_id, ...t }) => t) })),
    incidents,
    events: await myEvents(c),
  });
});

// Protectors rostered on an event (who a sweep can go to).
protect.get('/admin/protectors', needAdmin, async (c) => {
  const eventId = str(c.req.query('event_id'), 40);
  if (!(await c.env.DB.prepare('SELECT 1 FROM events WHERE id = ?').bind(eventId).first())) return c.json({ error: 'Event not found.' }, 404);
  return c.json({ protectors: await eventProtectors(c.env, eventId) });
});

// Start a sweep: { event_id, area, instructions, user_ids?: [] } (no user_ids = every protector on the event).
protect.post('/sweeps', needAdmin, async (c) => {
  const b: any = await c.req.json().catch(() => ({}));
  const eventId = str(b.event_id, 40);
  if (!(await c.env.DB.prepare('SELECT 1 FROM events WHERE id = ?').bind(eventId).first())) return c.json({ error: 'Choose an event.' }, 400);
  const area = str(b.area, 200);
  if (!area) return c.json({ error: 'Say which area to sweep.' }, 400);
  const onEvent = await eventProtectors(c.env, eventId);
  let ids = onEvent.map((p) => p.id);
  if (Array.isArray(b.user_ids) && b.user_ids.length) {
    const want = [...new Set(b.user_ids.map((x: unknown) => str(x, 64)))] as string[];
    if (want.some((id) => !ids.includes(id))) return c.json({ error: 'Everyone you choose must be a protector rostered on this event.' }, 400);
    ids = want;
  }
  if (!ids.length) return c.json({ error: 'No protectors are rostered on this event yet.' }, 400);
  const u = c.get('user');
  const r = await c.env.DB.prepare('INSERT INTO sweeps (event_id, area, instructions, created_by, created_by_name, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(eventId, area, str(b.instructions, 4000), u.id, u.name, new Date().toISOString()).run();
  const sid = r.meta.last_row_id;
  await c.env.DB.batch(ids.map((id) => c.env.DB.prepare('INSERT INTO sweep_targets (sweep_id, user_id) VALUES (?, ?)').bind(sid, id)));
  await audit(c.env, actor(c), 'sweep.start', `${sid} ${eventId}: ${area} (${ids.length} protector${ids.length === 1 ? '' : 's'})`, clientIp(c), u.id);
  return c.json({ id: sid, sent_to: ids.length });
});

// Close (or reopen) a sweep. Closed sweeps stop taking answers.
protect.post('/sweeps/:id/close', needAdmin, async (c) => {
  const b: any = await c.req.json().catch(() => ({}));
  const r = await c.env.DB.prepare('UPDATE sweeps SET closed_at = ? WHERE id = ?').bind(b.reopen ? null : new Date().toISOString(), Number(c.req.param('id'))).run();
  if (!r.meta.changes) return c.json({ error: 'Not found' }, 404);
  await audit(c.env, actor(c), b.reopen ? 'sweep.reopen' : 'sweep.close', c.req.param('id'), clientIp(c), c.get('user').id);
  return c.json({ ok: true });
});
protect.delete('/sweeps/:id', needAdmin, async (c) => {
  const r = await c.env.DB.prepare('DELETE FROM sweeps WHERE id = ?').bind(Number(c.req.param('id'))).run();
  if (!r.meta.changes) return c.json({ error: 'Not found' }, 404);
  await audit(c.env, actor(c), 'sweep.delete', c.req.param('id'), clientIp(c), c.get('user').id);
  return c.json({ ok: true });
});

// Mark an incident report as reviewed (or not).
protect.post('/incidents/:id/review', needAdmin, async (c) => {
  const b: any = await c.req.json().catch(() => ({}));
  const r = await c.env.DB.prepare('UPDATE incidents SET reviewed_at = ?, reviewed_by = ? WHERE id = ?')
    .bind(b.undo ? null : new Date().toISOString(), b.undo ? '' : c.get('user').name, Number(c.req.param('id'))).run();
  if (!r.meta.changes) return c.json({ error: 'Not found' }, 404);
  await audit(c.env, actor(c), b.undo ? 'incident.unreview' : 'incident.review', c.req.param('id'), clientIp(c), c.get('user').id);
  return c.json({ ok: true });
});
