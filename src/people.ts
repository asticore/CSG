import type { Env } from './types';
import { isOwnerEmail } from './pages';
import { nowIso } from './util';

/**
 * CSG role types: the positions people hold in the organisation (Duty officer, SOC head, Protectors ...).
 * They are separate from access roles, which only decide which portal pages someone can open.
 * A person can hold several. They live on the person's record (staff.data.csgRoles) and training modules
 * can be aimed at them (target "org:<role type>"). Settings -> CSG role types can change this list.
 */
export const CSG_ROLES = [
  'CSG head', 'Duty officer', 'Partner organisation', 'EMT leaders', 'Specialist advisors', 'SOC head', 'SOC manager', 'SOC officers',
  'Planning officers', 'Logistics officers', 'Communications officers', 'Liaison officers', 'Family assistance officers', 'R&A head',
  'CSG liaison officer', 'On scene coordinator', 'First aid', 'Tactical response', 'Chief warden', 'R&A officers', 'Protectors',
];

/** The role type list in use: Settings -> CSG role types, or the default list. */
export async function csgRoleList(env: Env): Promise<string[]> {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'main'").first<{ value: string }>();
  try {
    const v = row ? JSON.parse(row.value)?.csgRoles : null;
    if (Array.isArray(v) && v.length) return v.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim().slice(0, 60));
  } catch {}
  return [...CSG_ROLES];
}

type Rec = Record<string, any>;
const blank = (v: unknown) => v == null || v === '' || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v as object).length);
const union = (a: unknown, b: unknown, key = (x: any) => String(x).toLowerCase()) => {
  const out: any[] = [];
  for (const x of [...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])]) if (x != null && x !== '' && !out.some((o) => key(o) === key(x))) out.push(x);
  return out;
};

/**
 * Combines two records for the same person. The kept record wins wherever it has a value; the other one fills the gaps.
 * Lists are combined (tags, licences, CSG role types, reports-to, status history), licence expiry dates keep the later date,
 * the joining date keeps the earlier one, and both sets of notes are kept.
 */
export function mergeStaffData(keep: Rec, drop: Rec, keepId: string, dropId: string): Rec {
  const out: Rec = { ...keep };
  for (const [k, v] of Object.entries(drop)) if (blank(out[k]) && !blank(v)) out[k] = v;
  out.id = keepId;
  out.tags = union(keep.tags, drop.tags);
  out.skills = union(keep.skills, drop.skills);
  out.csgRoles = union(keep.csgRoles, drop.csgRoles);
  out.reportsTo = union(keep.reportsTo, drop.reportsTo, (x) => String(x)).filter((x) => x !== keepId && x !== dropId);
  const exp: Rec = { ...(drop.expiry || {}) };
  for (const [k, v] of Object.entries(keep.expiry || {})) if (v && (!exp[k] || String(v) > String(exp[k]))) exp[k] = v;
  out.expiry = exp;
  out.history = union(keep.history, drop.history, (h) => `${h?.date}|${h?.type}`).sort((a, b) => String(a.date).localeCompare(String(b.date)));
  if (keep.joined && drop.joined) out.joined = String(keep.joined) < String(drop.joined) ? keep.joined : drop.joined;
  if (keep.notes && drop.notes && keep.notes !== drop.notes) out.notes = `${keep.notes}\n\n${drop.notes}`.slice(0, 20000);
  out.custom = { ...(drop.custom || {}), ...Object.fromEntries(Object.entries(keep.custom || {}).filter(([, v]) => !blank(v))) };
  out.emergency = keep.emergency && keep.emergency.name ? keep.emergency : drop.emergency || keep.emergency;
  return out;
}

type Login = { id: string; email: string; role: string; superAdmin: number | null };
export type MergeActor = { id: string; owner: boolean; primaryOwner: boolean };

/**
 * Merges a duplicate into the person you keep. `drop` is either another person record (staff id) or a login with no person record.
 * Moves shifts, reporting lines, event roles, clock-ins and training completions across, keeps one login (the kept person's,
 * or the duplicate's when the kept person has none) and deletes the duplicate record and its extra login. One D1 batch, so it
 * either all happens or none of it does.
 */
export async function mergePeople(env: Env, by: MergeActor, keepId: string, drop: { staffId?: string; userId?: string }): Promise<{ error: string; status: number } | { kept: string; removed: string; login: string | null; shifts: number }> {
  if (!by.owner) return { error: 'Only a super admin can merge people.', status: 403 };
  const db = env.DB;
  const keep = await db.prepare('SELECT id, name, user_id, data FROM staff WHERE id = ?').bind(keepId).first<{ id: string; name: string; user_id: string | null; data: string }>();
  if (!keep) return { error: 'The person to keep was not found.', status: 404 };
  let dropRow: { id: string; name: string; user_id: string | null; data: string } | null = null;
  let dropUser: string | null = null;
  if (drop.staffId) {
    if (drop.staffId === keep.id) return { error: 'Choose two different people.', status: 400 };
    dropRow = await db.prepare('SELECT id, name, user_id, data FROM staff WHERE id = ?').bind(drop.staffId).first();
    if (!dropRow) return { error: 'The duplicate was not found.', status: 404 };
    dropUser = dropRow.user_id;
  } else if (drop.userId) {
    if (await db.prepare('SELECT 1 FROM staff WHERE user_id = ?').bind(drop.userId).first()) return { error: 'That login belongs to a person record: merge the person instead.', status: 400 };
    dropUser = drop.userId;
  } else return { error: 'Choose the duplicate.', status: 400 };

  const ids = [keep.user_id, dropUser].filter(Boolean) as string[];
  const logins = ids.length ? (await db.prepare(`SELECT id, email, role, "superAdmin" FROM "user" WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all<Login>()).results : [];
  const keepLogin = logins.find((l) => l.id === keep.user_id) || null;
  const dropLogin = logins.find((l) => l.id === dropUser) || null;
  if (drop.userId && !dropLogin) return { error: 'The duplicate login was not found.', status: 404 };
  // The login that disappears must be one this person could delete anyway.
  if (keepLogin && dropLogin) {
    if (dropLogin.id === by.id) return { error: 'Your own login would be removed. Keep your own record instead (swap the two).', status: 400 };
    if (isOwnerEmail(env, dropLogin.email)) return { error: "The owner's login would be removed. Keep the owner's record instead (swap the two).", status: 400 };
    if (dropLogin.role === 'admin' && dropLogin.superAdmin && !by.primaryOwner) return { error: "Another super admin's login would be removed. Only the owner can do that.", status: 403 };
  }

  const parse = (s: string | undefined) => { try { return JSON.parse(s || '{}') || {}; } catch { return {}; } };
  const stmts: D1PreparedStatement[] = [];
  let shifts = 0;
  if (dropRow) {
    const data = mergeStaffData(parse(keep.data), parse(dropRow.data), keep.id, dropRow.id);
    delete data.userId;
    shifts = (await db.prepare('SELECT COUNT(*) AS n FROM shifts WHERE staff_id = ?').bind(dropRow.id).first<{ n: number }>())?.n || 0;
    stmts.push(db.prepare(`UPDATE shifts SET staff_id = ?, data = json_set(data, '$.staffId', ?), updated_at = datetime('now') WHERE staff_id = ?`).bind(keep.id, keep.id, dropRow.id));
    // Anyone who reported to the duplicate now reports to the kept person.
    const others = (await db.prepare(`SELECT id, data FROM staff WHERE id NOT IN (?, ?) AND data LIKE ?`).bind(keep.id, dropRow.id, `%${dropRow.id}%`).all<{ id: string; data: string }>()).results;
    for (const o of others) {
      const d = parse(o.data);
      if (!Array.isArray(d.reportsTo) || !d.reportsTo.includes(dropRow.id)) continue;
      d.reportsTo = [...new Set(d.reportsTo.map((x: string) => (x === dropRow!.id ? keep.id : x)))].filter((x) => x !== o.id);
      stmts.push(db.prepare(`UPDATE staff SET data = ?, updated_at = datetime('now') WHERE id = ?`).bind(JSON.stringify(d), o.id));
    }
    stmts.push(db.prepare('DELETE FROM staff WHERE id = ?').bind(dropRow.id)); // before the kept row takes over its login (one login per person)
    stmts.push(db.prepare(`UPDATE staff SET name = ?, email = ?, phone = ?, suburb = ?, type = ?, active = ?, data = ?, updated_at = datetime('now') WHERE id = ?`)
      .bind(String(data.name || keep.name).slice(0, 200), String(data.email || '').toLowerCase().slice(0, 200), String(data.phone || '').slice(0, 200), String(data.suburb || '').slice(0, 200), String(data.type || '').slice(0, 30), data.active === false ? 0 : 1, JSON.stringify(data), keep.id));
  }
  let login: string | null = keepLogin?.id || null;
  if (dropLogin && !keepLogin) {
    // The kept person had no login: they take the duplicate's.
    stmts.push(db.prepare('UPDATE staff SET user_id = ? WHERE id = ?').bind(dropLogin.id, keep.id));
    login = dropLogin.id;
  } else if (dropLogin && keepLogin) {
    // Both had logins: move the duplicate's history onto the kept login, then delete the duplicate login.
    // The kept login keeps its own access roles (nobody gains access by being merged).
    const from = dropLogin.id, to = keepLogin.id;
    stmts.push(
      db.prepare('INSERT OR IGNORE INTO event_roles (event_id, user_id, role) SELECT event_id, ?, role FROM event_roles WHERE user_id = ?').bind(to, from),
      db.prepare('UPDATE time_clock SET user_id = ? WHERE user_id = ?').bind(to, from),
      db.prepare('INSERT OR IGNORE INTO training_completions (user_id, module_id, completed_at) SELECT ?, module_id, completed_at FROM training_completions WHERE user_id = ?').bind(to, from),
      db.prepare('UPDATE events SET created_by = ? WHERE created_by = ?').bind(to, from),
      db.prepare('DELETE FROM page_access WHERE subject = ?').bind(`user:${from}`),
      db.prepare('DELETE FROM "user" WHERE id = ?').bind(from), // sessions, roles, leftover rows cascade
      db.prepare('UPDATE "user" SET "updatedAt" = ? WHERE id = ?').bind(nowIso(), to),
    );
  }
  stmts.push(db.prepare("UPDATE app_meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'rev'"));
  await db.batch(stmts);
  return { kept: keep.id, removed: dropRow ? dropRow.name : dropLogin!.email, login, shifts };
}
