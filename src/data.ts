import { Hono } from 'hono';
import type { AppEnv } from './types';
import { actor, audit, clientIp, getRev, str } from './util';

export const data = new Hono<AppEnv>();

const ID = /^[A-Za-z0-9_:-]{1,64}$/;
const MAX_BODY = 4_000_000;
const MAX_REC = 200_000;
const MAX_PER_TABLE = 20_000;
const TABLES = ['facilities', 'staff', 'shifts'] as const;
type Rec = Record<string, any> & { id: string };

// Fields a person without the "Volunteers" page may still see (names and what the roster/hours need; no contact details, notes or tags).
const STAFF_PUBLIC = ['id', 'name', 'type', 'active', 'skills', 'expiry', 'wk', 'history', 'joined', 'suburb', 'postcode', 'lat', 'lng', 'capOverride', 'rate', 'userId'];
const SHIFT_PAGES = ['roster', 'oneoff', 'hours', 'reviews'];

data.get('/', async (c) => {
  const db = c.env.DB;
  const P = c.get('pages');
  const canStaff = P.has('staff');
  const [set, fac, staff, shifts, rev] = await Promise.all([
    db.prepare("SELECT value FROM settings WHERE key = 'main'").first<{ value: string }>(),
    db.prepare('SELECT data FROM facilities ORDER BY name').all<{ data: string }>(),
    db.prepare('SELECT data, user_id FROM staff ORDER BY name').all<{ data: string; user_id: string | null }>(),
    db.prepare('SELECT data FROM shifts ORDER BY date').all<{ data: string }>(),
    getRev(c.env),
  ]);
  return c.json({
    rev,
    settings: set ? JSON.parse(set.value) : null,
    facilities: fac.results.map((r) => JSON.parse(r.data)),
    staff: staff.results.map((r) => {
      const rec = { ...JSON.parse(r.data), userId: r.user_id || '' };
      return canStaff ? rec : Object.fromEntries(STAFF_PUBLIC.filter((k) => k in rec).map((k) => [k, rec[k]]));
    }),
    shifts: SHIFT_PAGES.some((k) => P.has(k)) ? shifts.results.map((r) => JSON.parse(r.data)) : [],
  });
});

data.get('/rev', async (c) => c.json({ rev: await getRev(c.env) }));

function cleanList(v: unknown, label: string): Rec[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > MAX_PER_TABLE) throw new Error(`Bad ${label} list`);
  return v.map((r) => {
    if (!r || typeof r !== 'object' || Array.isArray(r) || typeof r.id !== 'string' || !ID.test(r.id)) throw new Error(`Bad ${label} record`);
    if (JSON.stringify(r).length > MAX_REC) throw new Error(`${label} record too large`);
    return r as Rec;
  });
}
function cleanIds(v: unknown, label: string): string[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > MAX_PER_TABLE || v.some((x) => typeof x !== 'string' || !ID.test(x))) throw new Error(`Bad ${label} ids`);
  return v as string[];
}

data.put('/', async (c) => {
  const raw = await c.req.text();
  if (raw.length > MAX_BODY) return c.json({ error: 'Payload too large' }, 413);
  let body: any;
  try {
    body = JSON.parse(raw);
  } catch {
    return c.json({ error: 'Invalid JSON' }, 400);
  }
  if (!body || typeof body !== 'object') return c.json({ error: 'Invalid body' }, 400);

  const db = c.env.DB;
  const st: D1PreparedStatement[] = [];
  const counts: Record<string, string> = {};
  // Writes to a data area need the matching page; anything else is ignored (never applied) and reported back.
  const P = c.get('pages');
  const may: Record<string, boolean> = { settings: P.has('settings'), facilities: P.has('fac'), staff: P.has('staff'), shifts: P.has('roster') || P.has('oneoff') };
  const ignored: string[] = [];
  try {
    if (body.settings !== undefined && !may.settings) { ignored.push('settings'); delete body.settings; }
    if (body.settings !== undefined) {
      if (!body.settings || typeof body.settings !== 'object' || Array.isArray(body.settings)) throw new Error('Bad settings');
      const j = JSON.stringify(body.settings);
      if (j.length > MAX_REC) throw new Error('Settings too large');
      st.push(db.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('main', ?, datetime('now')) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").bind(j));
      counts.settings = '1';
    }
    for (const t of TABLES) {
      const patch = body[t] || {};
      if (!may[t]) { if (patch.upsert?.length || patch.del?.length) ignored.push(t); continue; }
      const up = cleanList(patch.upsert, t);
      const del = cleanIds(patch.del, t);
      counts[t] = `+${up.length}/-${del.length}`;
      for (const r of up) {
        const { userId: _drop, ...rec } = r; // userId is owned by the server (set via the Logins screen)
        const j = JSON.stringify(rec);
        if (t === 'facilities') {
          st.push(db.prepare("INSERT INTO facilities (id, name, suburb, data, updated_at) VALUES (?, ?, ?, ?, datetime('now')) ON CONFLICT(id) DO UPDATE SET name = excluded.name, suburb = excluded.suburb, data = excluded.data, updated_at = excluded.updated_at").bind(r.id, str(r.name) || '(unnamed)', str(r.suburb), j));
        } else if (t === 'staff') {
          st.push(db.prepare("INSERT INTO staff (id, name, email, phone, suburb, type, active, data, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now')) ON CONFLICT(id) DO UPDATE SET name = excluded.name, email = excluded.email, phone = excluded.phone, suburb = excluded.suburb, type = excluded.type, active = excluded.active, data = excluded.data, updated_at = excluded.updated_at").bind(r.id, str(r.name) || '(unnamed)', str(r.email).toLowerCase(), str(r.phone), str(r.suburb), str(r.type, 30), r.active === false ? 0 : 1, j));
        } else {
          st.push(db.prepare("INSERT INTO shifts (id, staff_id, facility_id, shift_id, date, status, data, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now')) ON CONFLICT(id) DO UPDATE SET staff_id = excluded.staff_id, facility_id = excluded.facility_id, shift_id = excluded.shift_id, date = excluded.date, status = excluded.status, data = excluded.data, updated_at = excluded.updated_at").bind(r.id, str(r.staffId, 64), str(r.facilityId, 64), str(r.shiftId, 64), str(r.date, 10) || '1970-01-01', str(r.status, 30), j));
        }
      }
      for (const id of del) {
        if (t === 'staff') {
          // Removing a person also removes their portal login (never an admin's).
          st.push(db.prepare(`DELETE FROM "user" WHERE role != 'admin' AND id IN (SELECT user_id FROM staff WHERE id = ?)`).bind(id));
        }
        st.push(db.prepare(`DELETE FROM ${t} WHERE id = ?`).bind(id));
      }
    }
  } catch (e) {
    return c.json({ error: (e as Error).message }, 400);
  }
  if (!st.length) return c.json({ rev: await getRev(c.env), ignored, noop: true });
  st.push(db.prepare("UPDATE app_meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'rev'"));
  for (let i = 0; i < st.length; i += 100) await db.batch(st.slice(i, i + 100));
  await audit(c.env, actor(c), 'data.save', Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(', '), clientIp(c), c.get('user').id);
  return c.json({ rev: await getRev(c.env), ignored });
});
