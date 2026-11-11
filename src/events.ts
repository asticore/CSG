import { Hono } from 'hono';
import type { AppEnv, Env } from './types';
import { actor, audit, clientIp, str } from './util';
import { DEFAULT_CONDITIONS } from './forms';

export const ROLES = ['duty_officer', 'shift_supervisor', 'soc_head', 'ra_head', 'team'] as const;
// Tagged people can open the gate for an event from this long before it starts (default 6 hours) until this long after it ends.
// Each event can set its own window.
const DEFAULT_OPEN_BEFORE_MIN = 360;
type GateTimes = { starts_at: string; ends_at: string; gate_open_before_min?: number | null; gate_close_after_min?: number | null };
const openBefore = (ev: GateTimes) => (ev.gate_open_before_min ?? DEFAULT_OPEN_BEFORE_MIN);
const closeAfter = (ev: GateTimes) => (ev.gate_close_after_min ?? 0);
/** "6 hours", "90 minutes", "2 days" */
export function spanText(min: number) {
  if (min % 1440 === 0 && min >= 1440) return `${min / 1440} day${min === 1440 ? '' : 's'}`;
  if (min % 60 === 0 && min >= 60) return `${min / 60} hour${min === 60 ? '' : 's'}`;
  return `${min} minute${min === 1 ? '' : 's'}`;
}
const intIn = (v: unknown, lo: number, hi: number, dflt: number) => { const n = Math.round(Number(v)); return v === '' || v == null || !Number.isFinite(n) ? dflt : Math.min(Math.max(n, lo), hi); };

const iso = (v: unknown) => { const d = new Date(String(v ?? '')); return isNaN(d.getTime()) ? null : d.toISOString(); };
/** Managers (the 'events_edit' permission, incl. the owner) create, edit and delete events and assign roles. */
const isManager = (c: any) => c.get('pages').has('events_edit');
/** Viewers (the 'events' page, or a manager) see every event and its details, read only. */
const canViewAll = (c: any) => isManager(c) || c.get('pages').has('events');

async function myRoles(env: Env, eventId: string, userId: string): Promise<string[]> {
  return (await env.DB.prepare('SELECT role FROM event_roles WHERE event_id = ? AND user_id = ?').bind(eventId, userId).all<{ role: string }>()).results.map((r) => r.role);
}
export function gateWindowOpen(ev: GateTimes, now = Date.now()) {
  return now >= Date.parse(ev.starts_at) - openBefore(ev) * 60_000 && now <= Date.parse(ev.ends_at) + closeAfter(ev) * 60_000;
}

/**
 * Gate access for an event: managers always; anyone else only if tagged to the event (any role)
 * and the gate window is open. Returns the event or an error message.
 */
export async function gateEvent(c: any, eventId: string): Promise<{ id: string; name: string } | string> {
  if (!eventId) return isManager(c) ? { id: '', name: '' } : 'Choose your event first.';
  const ev = await c.env.DB.prepare('SELECT id, name, starts_at, ends_at, gate_open_before_min, gate_close_after_min FROM events WHERE id = ?').bind(eventId).first();
  if (!ev) return 'Event not found.';
  if (isManager(c)) return { id: ev.id, name: ev.name };
  if (!(await myRoles(c.env, eventId, c.get('user').id)).length) return 'You are not rostered on this event.';
  if (!gateWindowOpen(ev)) {
    return Date.now() > Date.parse(ev.ends_at) ? 'The gate for this event has closed.' : `The gate for this event opens ${spanText(openBefore(ev))} before the shift starts.`;
  }
  return { id: ev.id, name: ev.name };
}

export const events = new Hono<AppEnv>();

// Events I can see: managers and viewers see all (last 30 days onwards); others see the events they are tagged to.
events.get('/', async (c) => {
  const u = c.get('user'), mgr = isManager(c);
  const rows = canViewAll(c)
    ? (await c.env.DB.prepare(`SELECT * FROM events WHERE ends_at >= ? ORDER BY starts_at LIMIT 300`).bind(new Date(Date.now() - 30 * 86400_000).toISOString()).all<any>()).results
    : (await c.env.DB.prepare(`SELECT DISTINCT e.* FROM events e JOIN event_roles r ON r.event_id = e.id WHERE r.user_id = ? AND e.ends_at >= ? ORDER BY e.starts_at`).bind(u.id, new Date(Date.now() - 7 * 86400_000).toISOString()).all<any>()).results;
  const roles = rows.length
    ? (await c.env.DB.prepare(`SELECT r.event_id, r.user_id, r.role, u.name FROM event_roles r JOIN "user" u ON u.id = r.user_id WHERE r.event_id IN (${rows.map(() => '?').join(',')})`).bind(...rows.map((r) => r.id)).all<any>()).results
    : [];
  return c.json({
    manager: mgr,
    default_conditions: DEFAULT_CONDITIONS, // shown to guests anyway; the gate desk shows it too
    events: rows.map((e) => ({
      ...e,
      roles: roles.filter((r) => r.event_id === e.id).map(({ user_id, role, name }) => ({ user_id, role, name })),
      my_roles: roles.filter((r) => r.event_id === e.id && r.user_id === u.id).map((r) => r.role),
      // Viewing an event does not open its gate: only managers and people rostered on it (inside the window).
      gate_open: mgr || (roles.some((r) => r.event_id === e.id && r.user_id === u.id) && gateWindowOpen(e)),
    })),
  });
});

events.get('/:id', async (c) => {
  const id = c.req.param('id'), u = c.get('user');
  const ev = await c.env.DB.prepare('SELECT * FROM events WHERE id = ?').bind(id).first<any>();
  if (!ev) return c.json({ error: 'Not found' }, 404);
  const mine = await myRoles(c.env, id, u.id);
  if (!canViewAll(c) && !mine.length) return c.json({ error: 'You are not rostered on this event.' }, 403);
  const roles = (await c.env.DB.prepare(`SELECT r.user_id, r.role, u.name FROM event_roles r JOIN "user" u ON u.id = r.user_id WHERE r.event_id = ? ORDER BY r.role, u.name`).bind(id).all()).results;
  const items = (await c.env.DB.prepare('SELECT id, kind, title, body, updated_by, updated_at FROM event_items WHERE event_id = ? ORDER BY kind, id').bind(id).all()).results;
  return c.json({ event: ev, roles, items, my_roles: mine, manager: isManager(c), gate_open: isManager(c) || (mine.length > 0 && gateWindowOpen(ev)), default_conditions: DEFAULT_CONDITIONS });
});

/** Gate window (minutes, up to 14 days before / 2 days after) and Conditions of Entry from an event form. */
function gateSettings(b: any) {
  return {
    before: intIn(b.gate_open_before_min, 0, 14 * 1440, DEFAULT_OPEN_BEFORE_MIN),
    after: intIn(b.gate_close_after_min, 0, 2 * 1440, 0),
    conditions: typeof b.conditions === 'string' ? b.conditions.replace(/\r\n?/g, '\n').trim().slice(0, 40000) : '',
  };
}

// Create / edit / delete: events managers only.
const needManager = async (c: any, next: any) => (isManager(c) ? next() : c.json({ error: 'Only event managers can do this.' }, 403));

events.post('/', needManager, async (c) => {
  const b: any = await c.req.json().catch(() => ({}));
  const name = str(b.name, 120), s = iso(b.starts_at), e = iso(b.ends_at);
  if (!name || !s || !e) return c.json({ error: 'Enter a name, start and end.' }, 400);
  if (e <= s) return c.json({ error: 'The end must be after the start.' }, 400);
  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  const g = gateSettings(b);
  await c.env.DB.prepare('INSERT INTO events (id, name, site, starts_at, ends_at, notes, created_by, gate_open_before_min, gate_close_after_min, conditions) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, name, str(b.site, 120), s, e, str(b.notes, 2000), c.get('user').id, g.before, g.after, g.conditions).run();
  await audit(c.env, actor(c), 'event.create', name, clientIp(c), c.get('user').id);
  return c.json({ id });
});
events.put('/:id', needManager, async (c) => {
  const b: any = await c.req.json().catch(() => ({}));
  const name = str(b.name, 120), s = iso(b.starts_at), e = iso(b.ends_at);
  if (!name || !s || !e || e <= s) return c.json({ error: 'Enter a name and a valid start and end.' }, 400);
  const g = gateSettings(b);
  await c.env.DB.prepare('UPDATE events SET name = ?, site = ?, starts_at = ?, ends_at = ?, notes = ?, gate_open_before_min = ?, gate_close_after_min = ?, conditions = ? WHERE id = ?')
    .bind(name, str(b.site, 120), s, e, str(b.notes, 2000), g.before, g.after, g.conditions, c.req.param('id')).run();
  await audit(c.env, actor(c), 'event.update', name, clientIp(c), c.get('user').id);
  return c.json({ ok: true });
});
events.delete('/:id', needManager, async (c) => {
  await c.env.DB.prepare('DELETE FROM events WHERE id = ?').bind(c.req.param('id')).run();
  await audit(c.env, actor(c), 'event.delete', c.req.param('id'), clientIp(c), c.get('user').id);
  return c.json({ ok: true });
});
// Replace all role assignments: { assignments: [{ user_id, role }] }
events.put('/:id/roles', needManager, async (c) => {
  const id = c.req.param('id');
  const b: any = await c.req.json().catch(() => ({}));
  const list = Array.isArray(b.assignments) ? b.assignments.slice(0, 500) : [];
  const clean = list.map((a: any) => ({ user_id: str(a?.user_id, 64), role: String(a?.role) })).filter((a: any) => a.user_id && (ROLES as readonly string[]).includes(a.role));
  const ids = [...new Set(clean.map((a: any) => a.user_id))] as string[];
  if (ids.length) {
    const ok = await c.env.DB.prepare(`SELECT id FROM "user" WHERE banned = 0 AND id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all();
    if (ok.results.length !== ids.length) return c.json({ error: 'Unknown or disabled login in the list.' }, 400);
  }
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM event_roles WHERE event_id = ?').bind(id),
    ...clean.map((a: any) => c.env.DB.prepare('INSERT OR IGNORE INTO event_roles (event_id, user_id, role) VALUES (?, ?, ?)').bind(id, a.user_id, a.role)),
  ]);
  await audit(c.env, actor(c), 'event.roles', `${id}: ${clean.length} assignment(s)`, clientIp(c), c.get('user').id);
  return c.json({ ok: true });
});

// Operational documents. Run sheet: duty officer (or manager). Lists + situational analysis: R&A head (or manager).
const ITEM_EDITORS: Record<string, string> = { runsheet: 'duty_officer', list: 'ra_head', sitrep: 'ra_head' };
async function canEdit(c: any, eventId: string, kind: string) {
  return isManager(c) || (await myRoles(c.env, eventId, c.get('user').id)).includes(ITEM_EDITORS[kind]);
}
events.post('/:id/items', async (c) => {
  const id = c.req.param('id');
  const b: any = await c.req.json().catch(() => ({}));
  const kind = String(b.kind);
  if (!ITEM_EDITORS[kind]) return c.json({ error: 'Bad kind' }, 400);
  if (!(await canEdit(c, id, kind))) return c.json({ error: 'You cannot edit this for this event.' }, 403);
  const title = str(b.title, 160), body = str(b.body, 20000);
  if (kind !== 'list' && !body) return c.json({ error: 'Write something first.' }, 400);
  if (kind === 'list' && !title) return c.json({ error: 'Give the list a title.' }, 400);
  if (kind !== 'list') {
    // One run sheet and one situational analysis per event: upsert.
    const ex = await c.env.DB.prepare('SELECT id FROM event_items WHERE event_id = ? AND kind = ?').bind(id, kind).first<{ id: number }>();
    if (ex) {
      await c.env.DB.prepare(`UPDATE event_items SET title = ?, body = ?, updated_by = ?, updated_at = datetime('now') WHERE id = ?`).bind(title, body, c.get('user').name, ex.id).run();
      return c.json({ id: ex.id });
    }
  }
  const r = await c.env.DB.prepare('INSERT INTO event_items (event_id, kind, title, body, updated_by) VALUES (?, ?, ?, ?, ?)').bind(id, kind, title, body, c.get('user').name).run();
  await audit(c.env, actor(c), `event.${kind}`, `${id}`, clientIp(c), c.get('user').id);
  return c.json({ id: r.meta.last_row_id });
});
events.put('/:id/items/:item', async (c) => {
  const id = c.req.param('id');
  const it = await c.env.DB.prepare('SELECT kind FROM event_items WHERE id = ? AND event_id = ?').bind(Number(c.req.param('item')), id).first<{ kind: string }>();
  if (!it) return c.json({ error: 'Not found' }, 404);
  if (!(await canEdit(c, id, it.kind))) return c.json({ error: 'You cannot edit this for this event.' }, 403);
  const b: any = await c.req.json().catch(() => ({}));
  await c.env.DB.prepare(`UPDATE event_items SET title = ?, body = ?, updated_by = ?, updated_at = datetime('now') WHERE id = ?`).bind(str(b.title, 160), str(b.body, 20000), c.get('user').name, Number(c.req.param('item'))).run();
  return c.json({ ok: true });
});
events.delete('/:id/items/:item', async (c) => {
  const id = c.req.param('id');
  const it = await c.env.DB.prepare('SELECT kind FROM event_items WHERE id = ? AND event_id = ?').bind(Number(c.req.param('item')), id).first<{ kind: string }>();
  if (!it) return c.json({ error: 'Not found' }, 404);
  if (!(await canEdit(c, id, it.kind))) return c.json({ error: 'You cannot edit this for this event.' }, 403);
  await c.env.DB.prepare('DELETE FROM event_items WHERE id = ?').bind(Number(c.req.param('item'))).run();
  return c.json({ ok: true });
});

/* ============================== time clock ============================== */

export const clock = new Hono<AppEnv>();
const yearStart = () => `${new Date().getUTCFullYear()}-01-01T00:00:00.000Z`;
const hoursSql = `ROUND(SUM((julianday(coalesce(clock_out, ?)) - julianday(clock_in)) * 24), 2)`;

clock.get('/', async (c) => {
  const u = c.get('user'), now = new Date().toISOString();
  const open = await c.env.DB.prepare('SELECT id, event_id, clock_in FROM time_clock WHERE user_id = ? AND clock_out IS NULL ORDER BY id DESC LIMIT 1').bind(u.id).first();
  const tot = await c.env.DB.prepare(`SELECT ${hoursSql} AS hours FROM time_clock WHERE user_id = ? AND clock_in >= ?`).bind(now, u.id, yearStart()).first<{ hours: number | null }>();
  const recent = (await c.env.DB.prepare('SELECT t.id, t.clock_in, t.clock_out, t.event_id, e.name AS event_name FROM time_clock t LEFT JOIN events e ON e.id = t.event_id WHERE t.user_id = ? ORDER BY t.id DESC LIMIT 20').bind(u.id).all()).results;
  return c.json({ open, year_hours: tot?.hours || 0, recent });
});
clock.post('/in', async (c) => {
  const u = c.get('user');
  if (await c.env.DB.prepare('SELECT 1 FROM time_clock WHERE user_id = ? AND clock_out IS NULL').bind(u.id).first()) return c.json({ error: 'You are already clocked in.' }, 400);
  const b: any = await c.req.json().catch(() => ({}));
  const eventId = str(b.event_id, 40) || null;
  if (eventId && !(await c.env.DB.prepare('SELECT 1 FROM events WHERE id = ?').bind(eventId).first())) return c.json({ error: 'Event not found.' }, 400);
  await c.env.DB.prepare('INSERT INTO time_clock (user_id, event_id, clock_in) VALUES (?, ?, ?)').bind(u.id, eventId, new Date().toISOString()).run();
  await audit(c.env, actor(c), 'clock.in', eventId || '', clientIp(c), u.id);
  return c.json({ ok: true });
});
clock.post('/out', async (c) => {
  const u = c.get('user');
  const r = await c.env.DB.prepare('UPDATE time_clock SET clock_out = ? WHERE user_id = ? AND clock_out IS NULL').bind(new Date().toISOString(), u.id).run();
  if (!r.meta.changes) return c.json({ error: 'You are not clocked in.' }, 400);
  await audit(c.env, actor(c), 'clock.out', '', clientIp(c), u.id);
  return c.json({ ok: true });
});
// Everyone's clocked hours this year (roster/hours viewers).
clock.get('/summary', async (c) => {
  const P = c.get('pages');
  if (!P.has('roster') && !P.has('hours')) return c.json({ error: 'Forbidden' }, 403);
  const now = new Date().toISOString();
  const rows = (await c.env.DB.prepare(
    `SELECT t.user_id, u.name, s.id AS staff_id, ${hoursSql} AS hours, COUNT(*) AS entries, SUM(t.clock_out IS NULL) AS open
       FROM time_clock t JOIN "user" u ON u.id = t.user_id LEFT JOIN staff s ON s.user_id = t.user_id
      WHERE t.clock_in >= ? GROUP BY t.user_id ORDER BY hours DESC`,
  ).bind(now, yearStart()).all()).results;
  return c.json({ year: new Date().getUTCFullYear(), rows });
});
