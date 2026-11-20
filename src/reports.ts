import { Hono } from 'hono';
import type { AppEnv } from './types';

/**
 * Reports (Admin -> Reports). Each report needs the page whose data it shows, so page permissions carry over:
 *  - events:  'events_edit' permission (events, roles filled, clocked hours, gate check-ins per event)
 *  - checkin: 'checkin' page (form links, sign-ups by entry status and screening, gate activity)
 *  - clock:   'roster' or 'hours' page (clocked hours per person, like the Hours summary)
 * Roster, Hours and Review spreadsheets are built in the browser from roster data, as before.
 */
export const reports = new Hono<AppEnv>();

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** ?from=YYYY-MM-DD&to=YYYY-MM-DD (inclusive). Defaults to the last 90 days. Returns ISO bounds [from, toExclusive). */
export function range(from?: string, to?: string) {
  const today = new Date().toISOString().slice(0, 10);
  const f = from && DAY.test(from) ? from : new Date(Date.now() - 89 * 86400_000).toISOString().slice(0, 10);
  const t = to && DAY.test(to) ? to : today;
  if (isNaN(Date.parse(f)) || isNaN(Date.parse(t)) || f > t) return null;
  const end = new Date(Date.parse(t) + 86400_000).toISOString().slice(0, 10);
  return { from: f, to: t, end };
}
const hasAny = (c: any, keys: string[]) => keys.some((k) => c.get('pages').has(k));
const forbidden = (c: any) => c.json({ error: 'You do not have access to this report.' }, 403);
const badRange = (c: any) => c.json({ error: 'Choose a valid date range (from must be on or before to).' }, 400);
const hrs = (n: unknown) => Math.round((Number(n) || 0) * 100) / 100;

reports.get('/events', async (c) => {
  if (!hasAny(c, ['events_edit'])) return forbidden(c);
  const R = range(c.req.query('from'), c.req.query('to'));
  if (!R) return badRange(c);
  const db = c.env.DB, now = new Date().toISOString();
  const evs = (await db.prepare('SELECT id, name, site, starts_at, ends_at FROM events WHERE starts_at >= ? AND starts_at < ? ORDER BY starts_at LIMIT 500').bind(R.from, R.end).all<any>()).results;
  if (!evs.length) return c.json({ ...R, events: [] });
  const ids = evs.map((e) => e.id), qs = ids.map(() => '?').join(',');
  const [roles, clock, gate] = await Promise.all([
    db.prepare(`SELECT event_id, role, COUNT(*) AS n FROM event_roles WHERE event_id IN (${qs}) GROUP BY event_id, role`).bind(...ids).all<any>(),
    db.prepare(`SELECT event_id, COUNT(DISTINCT user_id) AS people, ROUND(SUM((julianday(coalesce(clock_out, ?)) - julianday(clock_in)) * 24), 2) AS hours FROM time_clock WHERE event_id IN (${qs}) GROUP BY event_id`).bind(now, ...ids).all<any>(),
    db.prepare(`SELECT event_id, SUM(action = 'CHECK IN') AS ins, SUM(action = 'CHECK OUT') AS outs, SUM(action = 'DENIED') AS denied, COUNT(DISTINCT CASE WHEN action = 'CHECK IN' THEN guest_id END) AS guests FROM gate_logs WHERE event_id IN (${qs}) GROUP BY event_id`).bind(...ids).all<any>(),
  ]);
  const people = (await db.prepare(`SELECT event_id, COUNT(DISTINCT user_id) AS n FROM event_roles WHERE event_id IN (${qs}) GROUP BY event_id`).bind(...ids).all<any>()).results;
  return c.json({
    ...R,
    events: evs.map((e) => {
      const cl = clock.results.find((x) => x.event_id === e.id), g = gate.results.find((x) => x.event_id === e.id);
      return {
        ...e,
        roles: Object.fromEntries(roles.results.filter((r) => r.event_id === e.id).map((r) => [r.role, r.n])),
        rostered: people.find((x) => x.event_id === e.id)?.n || 0,
        clocked_people: cl?.people || 0,
        clocked_hours: hrs(cl?.hours),
        check_ins: g?.ins || 0,
        check_outs: g?.outs || 0,
        denied: g?.denied || 0,
        guests_in: g?.guests || 0,
      };
    }),
  });
});

reports.get('/checkin', async (c) => {
  if (!hasAny(c, ['checkin'])) return forbidden(c);
  const R = range(c.req.query('from'), c.req.query('to'));
  if (!R) return badRange(c);
  const db = c.env.DB;
  const [links, statuses, days] = await Promise.all([
    db.prepare(
      `SELECT l.slug, coalesce(l.label, f.name) AS label, f.kind, l.form_id, l.created_at, l.expires_at, l.active, e.name AS event_name,
              (SELECT COUNT(*) FROM guest_forms f WHERE f.link_slug = l.slug) AS people
         FROM checkin_links l LEFT JOIN forms f ON f.id = l.form_id LEFT JOIN events e ON e.id = f.event_id
        WHERE l.created_at < ? AND l.expires_at >= ? ORDER BY l.created_at DESC LIMIT 300`,
    ).bind(R.end, R.from).all<any>(),
    db.prepare(`SELECT status, screening, COUNT(*) AS n, SUM(checked_in) AS inside FROM guests WHERE created_at >= ? AND created_at < ? GROUP BY status, screening`).bind(R.from, R.end).all<any>(),
    db.prepare(
      `SELECT substr(timestamp, 1, 10) AS day, SUM(action = 'CHECK IN') AS ins, SUM(action = 'CHECK OUT') AS outs, SUM(action = 'DENIED') AS denied
         FROM gate_logs WHERE timestamp >= ? AND timestamp < ? GROUP BY day ORDER BY day`,
    ).bind(R.from, R.end).all<any>(),
  ]);
  const by = (k: 'status' | 'screening') => statuses.results.reduce((o: Record<string, number>, r) => ((o[r[k] || 'not_screened'] = (o[r[k] || 'not_screened'] || 0) + r.n), o), {});
  return c.json({
    ...R,
    guests: { total: statuses.results.reduce((n, r) => n + r.n, 0), by_status: by('status'), by_screening: by('screening') },
    links: links.results,
    gate: days.results,
  });
});

reports.get('/clock', async (c) => {
  if (!hasAny(c, ['roster', 'hours'])) return forbidden(c);
  const R = range(c.req.query('from'), c.req.query('to'));
  if (!R) return badRange(c);
  const rows = (await c.env.DB.prepare(
    `SELECT t.user_id, u.name, ROUND(SUM((julianday(coalesce(t.clock_out, ?)) - julianday(t.clock_in)) * 24), 2) AS hours,
            COUNT(*) AS entries, COUNT(DISTINCT t.event_id) AS events, SUM(t.clock_out IS NULL) AS open
       FROM time_clock t JOIN "user" u ON u.id = t.user_id
      WHERE t.clock_in >= ? AND t.clock_in < ? GROUP BY t.user_id ORDER BY hours DESC`,
  ).bind(new Date().toISOString(), R.from, R.end).all<any>()).results;
  return c.json({ ...R, rows: rows.map((r) => ({ ...r, hours: hrs(r.hours) })) });
});
