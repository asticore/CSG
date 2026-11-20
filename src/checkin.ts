import { Hono } from 'hono';
import type { AppEnv, Env } from './types';
import { actor, audit, clientIp, isEmail, str, throttled } from './util';
import {
  BUILTIN_COLUMNS, DEFAULT_CONDITIONS, PRESETS, checkValue, fieldFromRow, laterItems, linkLayout, modeOf, publicLayout, validateFieldDef, validateLayout,
  type FieldDef, type FieldMode, type Layout, type LayoutItem,
} from './forms';
import qrcode from 'qrcode-generator';
import { zipStore } from './zip';

/* ============================== shared helpers ============================== */

export const STATUSES = ['approved', 'conditional', 'rejected', 'pending_review'] as const;
export const SCREENING = ['', 'cleared', 'flagged'];
/** Statuses a form link may give people when they submit it. */
export const SUBMIT_STATUSES = ['pending_review', 'approved', 'conditional'];
const submitStatusOf = (v: unknown) => (SUBMIT_STATUSES.includes(v as string) ? (v as string) : 'pending_review');
const RELS = ['Kid', 'Spouse', 'Parent', 'Uncle/Aunt', 'Relative'];
const TOKEN_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 symbols: no I, O, 0, 1
const TOKEN_LEN = 6; // 32^6 = 1 billion codes. Codes issued before this change are 4 characters and still work.
const CODE_RE = /^[A-Z0-9]{4,6}$/;
const SLUG_RE = /^[A-Za-z0-9]{24}$/;
const MAX_LICENCE = 8 * 1024 * 1024;

const digits = (s: string) => s.replace(/\D/g, '');
const name = (v: unknown) => str(v, 60).replace(/[<>]/g, '');

function randomToken(): string {
  // 256 is a multiple of 32, so b % 32 is unbiased.
  return [...crypto.getRandomValues(new Uint8Array(TOKEN_LEN))].map((b) => TOKEN_CHARS[b % 32]).join('');
}
function randomSlug(len = 24): string {
  const a = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const out: string[] = [];
  while (out.length < len) for (const b of crypto.getRandomValues(new Uint8Array(len * 2))) if (b < 248 && out.length < len) out.push(a[b % 62]);
  return out.join('');
}
const newId = () => crypto.randomUUID().replace(/-/g, '');

/** Inserts a guest, retrying with a fresh token on the (rare) unique-index collision. */
async function insertGuest(env: Env, g: Record<string, unknown>): Promise<{ id: string; token: string }> {
  for (let i = 0; i < 10; i++) {
    const id = newId(), token = randomToken();
    const row: Record<string, unknown> = { ...g, id, token };
    const cols = Object.keys(row);
    try {
      await env.DB.prepare(`INSERT INTO guests (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).bind(...cols.map((k) => row[k] ?? null)).run();
      return { id, token };
    } catch (e) {
      if (!String(e).includes('UNIQUE')) throw e;
    }
  }
  throw new Error('Could not allocate a unique code');
}

/** Returns the image extension if the bytes really are a JPEG / PNG / WebP / HEIC image. */
function imageType(b: Uint8Array): { ext: string; type: string } | null {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { ext: 'jpg', type: 'image/jpeg' };
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { ext: 'png', type: 'image/png' };
  const ascii = (o: number, n: number) => String.fromCharCode(...b.slice(o, o + n));
  if (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') return { ext: 'webp', type: 'image/webp' };
  if (ascii(4, 4) === 'ftyp' && /^(heic|heix|hevc|heim|heis|mif1|msf1)$/.test(ascii(8, 4))) return { ext: 'heic', type: 'image/heic' };
  return null;
}

type Link = { slug: string; label: string; kind: string; event_id: string | null; layout: Layout; submit_status: string };
// A link's own window (on/off switch, start date, finish date) decides whether it works; the form it points at is what it shows.
const LIVE_SQL = `l.active = 1 AND l.expires_at > datetime('now') AND (l.opens_at IS NULL OR l.opens_at <= datetime('now'))`;
// Link columns plus the assigned form's settings (null when no form is assigned yet).
const LINK_FORM_SQL = `l.slug, coalesce(f.name, l.label) AS label, f.title, f.kind, f.event_id, f.fields, f.layout, f.submit_status, l.form_id, l.opens_at, l.expires_at
  FROM checkin_links l LEFT JOIN forms f ON f.id = l.form_id`;

async function liveLink(env: Env, slug: string): Promise<Link | null> {
  if (!SLUG_RE.test(slug)) return null;
  const r = await env.DB.prepare(`SELECT ${LINK_FORM_SQL} WHERE l.slug = ? AND ${LIVE_SQL} AND l.form_id IS NOT NULL AND f.id IS NOT NULL`).bind(slug).first<any>();
  return r ? { slug: r.slug, label: r.label, kind: r.kind, event_id: r.event_id, layout: linkLayout(r.layout, r.fields), submit_status: submitStatusOf(r.submit_status) } : null;
}
/**
 * live = open now; soon = enabled but its start date has not come yet; dead = expired, disabled or unknown;
 * unassigned = the link is in its window but no form is assigned to it yet (shows a friendly "not available yet" page).
 */
export async function linkState(env: Env, slug: string): Promise<'live' | 'soon' | 'dead' | 'unassigned'> {
  if (!SLUG_RE.test(slug)) return 'dead';
  const r = await env.DB.prepare(`SELECT ${LIVE_SQL} AS live, (l.active = 1 AND l.expires_at > datetime('now')) AS ok, f.id AS form FROM checkin_links l LEFT JOIN forms f ON f.id = l.form_id WHERE l.slug = ?`).bind(slug).first<{ live: number; ok: number; form: string | null }>();
  if (!r || !r.ok) return 'dead';
  return !r.form ? 'unassigned' : r.live ? 'live' : 'soon';
}
export const isLiveLink = async (env: Env, slug: string) => (await linkState(env, slug)) !== 'dead';

/** Every field in the library (incl. retired ones, which forms that already use them still show). */
export async function loadDefs(env: Env): Promise<Map<string, FieldDef>> {
  const r = await env.DB.prepare('SELECT * FROM form_fields ORDER BY sort, created_at').all<any>();
  return new Map(r.results.map((x) => [x.id, fieldFromRow(x)]));
}

/** Records that a guest came through a form; new information means they need screening again (unless already flagged). */
async function markForm(env: Env, guestId: string, slug: string, rescreen: boolean) {
  const stmts = [env.DB.prepare(`INSERT INTO guest_forms (guest_id, link_slug) VALUES (?, ?) ON CONFLICT (guest_id, link_slug) DO UPDATE SET last_at = datetime('now')`).bind(guestId, slug)];
  if (rescreen) stmts.push(env.DB.prepare(`UPDATE guests SET screening = '', screening_by = NULL, screening_at = NULL WHERE id = ? AND screening = 'cleared'`).bind(guestId));
  await env.DB.batch(stmts);
}

type Guest = { id: string; first_name: string; last_name: string; email: string; phone: string; status: string; screening?: string; token: string; is_primary: number; parent_id: string | null; family_rel: string | null; checked_in: number; license_r2_key: string | null };

/* ============================== public form (no login) ============================== */

export const publicForm = new Hono<AppEnv>();

// What the form page needs to draw itself: title, event, pages and fields, Conditions of Entry. Works before the link opens.
publicForm.get('/:slug/config', async (c) => {
  const slug = c.req.param('slug'), state = await linkState(c.env, slug);
  if (state === 'dead') return c.json({ error: 'This form link has expired or is not valid.' }, 404);
  if (state === 'unassigned') return c.json({ state }); // nothing about any form until the team assigns one
  const l = await c.env.DB.prepare(`SELECT ${LINK_FORM_SQL} WHERE l.slug = ?`).bind(slug).first<any>();
  const ev = l.event_id ? await c.env.DB.prepare('SELECT name, site, starts_at, ends_at, conditions FROM events WHERE id = ?').bind(l.event_id).first<any>() : null;
  return c.json({
    state, kind: l.kind, title: l.title || '', pages: publicLayout(linkLayout(l.layout, l.fields), await loadDefs(c.env)), opens_at: l.opens_at, expires_at: l.expires_at,
    event: ev ? { name: ev.name, site: ev.site, starts_at: ev.starts_at, ends_at: ev.ends_at } : null,
    conditions: ev?.conditions || DEFAULT_CONDITIONS, custom_conditions: !!ev?.conditions,
  });
});

publicForm.use('/:slug/*', async (c, next) => {
  if (c.req.path.endsWith('/config') || c.req.path.endsWith('/status')) return next(); // status keeps working after the link closes
  const l = await liveLink(c.env, c.req.param('slug'));
  if (!l) return c.json({ error: 'This form link has expired or is not valid.' }, 404);
  c.set('link', l);
  await next();
});

type Answer = { id: string; value: string };
/**
 * A step in progress, kept server-side behind a random ref.
 * apply = new person (page 1 answers kept in `first`); review = flagged person asked for more; missing = returning person
 * asked only for required fields with nothing on file (`only`); family = approved person adding family.
 */
type Pending = { fname: string; lname: string; email: string; phone: string; pd: string; guestId?: string; mode: 'apply' | 'review' | 'missing' | 'family' | 'watch'; first?: { cols: Record<string, string>; answers: Answer[] }; only?: string[]; fresh?: boolean };

/** Form actions go into the same movements log as check-ins (non-check-in action types). */
const logForm = (env: Env, guestId: string, token: string, name: string, action: string, status: string, detail: string) =>
  env.DB.prepare('INSERT INTO gate_logs (guest_id, token, guest_name, action, status_at_time, operator_name, detail) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(guestId, token, name, action, status, 'Guest form', detail).run();

async function newRef(env: Env, slug: string, p: Pending, minutes = 60) {
  const ref = randomSlug(32);
  await env.DB.prepare('INSERT INTO checkin_pending (ref, link_slug, data, expires_at) VALUES (?, ?, ?, ?)').bind(ref, slug, JSON.stringify(p), Date.now() + minutes * 60_000).run();
  return ref;
}
async function takeRef(env: Env, slug: string, ref: string, modes: Pending['mode'][]): Promise<Pending | null> {
  const r = await env.DB.prepare('SELECT data FROM checkin_pending WHERE ref = ? AND link_slug = ? AND expires_at > ?').bind(str(ref, 40), slug, Date.now()).first<{ data: string }>();
  if (!r) return null;
  const p = JSON.parse(r.data) as Pending;
  return modes.includes(p.mode) ? p : null;
}
const dropRef = (env: Env, ref: string) => env.DB.prepare('DELETE FROM checkin_pending WHERE ref = ?').bind(ref).run();

type Photos = { front: { bytes: ArrayBuffer; kind: { ext: string; type: string } }; back: { bytes: ArrayBuffer; kind: { ext: string; type: string } } };

/** Checks both licence photos in a form WITHOUT storing anything; returns the photos or an error message. */
async function readLicence(f: FormData, prefix: string, who: string): Promise<Photos | string> {
  const out: any = {};
  for (const side of ['front', 'back'] as const) {
    const file = f.get(`${prefix}_${side}`);
    if (!(file instanceof File) || !file.size) return `Please add a photo of the ${side} of ${who} driver's licence.`;
    if (file.size > MAX_LICENCE) return `The ${side} photo for ${who} licence is too large (8 MB maximum).`;
    const bytes = await file.arrayBuffer();
    const kind = imageType(new Uint8Array(bytes));
    if (!kind) return `The ${side} of ${who} licence must be a photo (JPEG, PNG, WebP or HEIC).`;
    out[side] = { bytes, kind };
  }
  return out as Photos;
}
/** Licence photos as the form's licence setting asks: required, optional (both sides or none), or not asked (null). */
async function licenceFor(mode: FieldMode, f: FormData, prefix: string, who: string): Promise<Photos | string | null> {
  if (mode === 'off') return null;
  if (mode === 'optional') {
    const has = (side: string) => { const x = f.get(`${prefix}_${side}`); return x instanceof File && x.size > 0; };
    if (!has('front') && !has('back')) return null;
  }
  return readLicence(f, prefix, who);
}
async function putLicence(env: Env, p: Photos): Promise<{ front: string; back: string }> {
  const keys = { front: '', back: '' };
  for (const side of ['front', 'back'] as const) {
    keys[side] = `checkin/licence/${newId()}-${side}.${p[side].kind.ext}`;
    await env.FILES.put(keys[side], p[side].bytes, { httpMetadata: { contentType: p[side].kind.type } });
  }
  return keys;
}

type FamilyIn = { fname: string; lname: string; rel: string; age: number | null; needsLicence: boolean };

/** Family list from the more-information / add-family pages. Adults (and children 18+) need their own licence. */
function parseFamily(f: FormData): FamilyIn[] | string {
  let raw: any;
  try { raw = JSON.parse(String(f.get('family') || '[]')); } catch { return 'Invalid family list.'; }
  if (!Array.isArray(raw) || raw.length > 12) return 'Up to 12 family members per submission.';
  const out: FamilyIn[] = [];
  for (const m of raw) {
    const fname = name(m?.fname), lname = name(m?.lname);
    if (!fname || !lname) return 'Each person needs a first and last name.';
    const rel = RELS.includes(m?.rel) ? m.rel : 'Relative';
    const age = m?.age === '' || m?.age == null ? null : Number(m.age);
    if (rel === 'Kid' && (age === null || !Number.isInteger(age) || age < 0 || age > 30)) return `Enter the age of ${fname}.`;
    out.push({ fname, lname, rel, age: rel === 'Kid' ? age : null, needsLicence: rel !== 'Kid' || (age ?? 0) >= 18 });
  }
  return out;
}

type FamilyV = { fam: FamilyIn[]; photos: (Photos | null)[] };
/** Validates the whole family (names, ages, every required licence) before anything is written. */
async function readFamily(f: FormData, licMode: FieldMode): Promise<FamilyV | string> {
  const fam = parseFamily(f);
  if (typeof fam === 'string') return fam;
  const photos: (Photos | null)[] = [];
  for (let i = 0; i < fam.length; i++) {
    if (!fam[i].needsLicence) { photos.push(null); continue; }
    const ph = await licenceFor(licMode, f, `family_${i}`, `${fam[i].fname}'s`);
    if (typeof ph === 'string') return ph;
    photos.push(ph);
  }
  return { fam, photos };
}

/** Stores validated family members (always pending review, never inheriting an approval) with their licences. */
async function addFamily(env: Env, v: FamilyV, slug: string, parent: { id: string; email: string; phone: string; pd: string }) {
  const now = new Date().toISOString();
  for (let i = 0; i < v.fam.length; i++) {
    const m = v.fam[i];
    const ex = await env.DB.prepare('SELECT id, license_r2_key, license_back_r2_key FROM guests WHERE parent_id = ? AND lower(first_name) = ? AND lower(last_name) = ?').bind(parent.id, m.fname.toLowerCase(), m.lname.toLowerCase()).first<any>();
    if (ex) {
      // Already in the family: only fill a missing ID photo, never replace one (a stranger who knows the names could swap it).
      if (v.photos[i] && !ex.license_r2_key && !ex.license_back_r2_key) {
        const keys = await putLicence(env, v.photos[i]!);
        await env.DB.prepare(`UPDATE guests SET license_r2_key = ?, license_back_r2_key = ?, age = coalesce(age, ?), updated_at = datetime('now') WHERE id = ?`).bind(keys.front, keys.back, m.age, ex.id).run();
      }
      continue;
    }
    const keys = v.photos[i] ? await putLicence(env, v.photos[i]!) : null;
    const g = await insertGuest(env, { first_name: m.fname, last_name: m.lname, email: parent.email, phone: parent.phone, phone_digits: parent.pd, status: 'pending_review', is_primary: 0, parent_id: parent.id, family_rel: m.rel, age: m.age, license_r2_key: keys?.front ?? null, license_back_r2_key: keys?.back ?? null, source: 'family', link_slug: slug, terms_accepted_at: now });
    await markForm(env, g.id, slug, false);
    await logForm(env, g.id, g.token, `${m.fname} ${m.lname}`, 'FAMILY ADDED', 'pending_review', `${m.rel}${m.age !== null ? ', age ' + m.age : ''}`);
  }
}

/** Returns the type if the bytes really are an image we accept, or a PDF. */
export function uploadType(b: Uint8Array): { ext: string; type: string } | null {
  if (b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 && b[4] === 0x2d) return { ext: 'pdf', type: 'application/pdf' }; // %PDF-
  return imageType(b);
}
type Upload = { id: string; bytes: ArrayBuffer; kind: { ext: string; type: string }; name: string };

/** Answers collected from one or more pages, checked but not yet stored. */
type Collected = { cols: Record<string, string>; answers: Answer[]; files: Upload[]; licence: Photos | null; family: FamilyV | null };

/**
 * Reads and checks the answers for `items` (everything except first/last name, which the caller reads).
 * `get` reads a typed value; `f` is the multipart form for uploads (absent on page 1, which takes no uploads).
 */
async function collect(items: LayoutItem[], defs: Map<string, FieldDef>, get: (k: string) => unknown, L: Layout, f?: FormData): Promise<Collected | string> {
  const out: Collected = { cols: {}, answers: [], files: [], licence: null, family: null };
  for (const it of items) {
    const d = defs.get(it.id);
    if (!d || d.id === 'fname' || d.id === 'lname') continue;
    if (d.type === 'licence') {
      if (!f) continue;
      const ph = await licenceFor(it.required ? 'required' : 'optional', f, 'licence', 'your');
      if (typeof ph === 'string') return ph;
      out.licence = ph;
    } else if (d.type === 'family') {
      if (!f) continue;
      const fv = await readFamily(f, modeOf(L, 'licence'));
      if (typeof fv === 'string') return fv;
      out.family = fv;
    } else if (d.type === 'voucher') {
      const a = name(get('verifier_fname')), b = name(get('verifier_lname'));
      if (it.required && (!a || !b)) return `Please fill in "${d.label}" (first and last name).`;
      out.cols.verifier_first_name = a; out.cols.verifier_last_name = b;
    } else if (d.type === 'file') {
      if (!f) continue;
      const x = f.get('f_' + d.id);
      if (!(x instanceof File) || !x.size) { if (it.required) return `Please add a file for "${d.label}".`; continue; }
      if (x.size > MAX_LICENCE) return `The file for "${d.label}" is too large (8 MB maximum).`;
      const bytes = await x.arrayBuffer(), kind = uploadType(new Uint8Array(bytes));
      if (!kind) return `"${d.label}" must be a photo (JPEG, PNG, WebP or HEIC) or a PDF.`;
      out.files.push({ id: d.id, bytes, kind, name: str(x.name, 120).replace(/[^\w .()-]/g, '_') || `file.${kind.ext}` });
    } else {
      const v = checkValue(d, get('f_' + d.id), it.required);
      if (typeof v !== 'string') return v.error;
      const col = BUILTIN_COLUMNS[d.id];
      if (col) { out.cols[col] = v; if (d.id === 'phone') out.cols.phone_digits = digits(v); }
      else out.answers.push({ id: d.id, value: v });
    }
  }
  return out;
}

/** Stores custom answers and uploaded files for a guest (latest answer wins; a replaced file is deleted). */
async function putAnswers(env: Env, guestId: string, slug: string, answers: Answer[], files: Upload[]) {
  if (!answers.length && !files.length) return;
  const old = new Map((await env.DB.prepare('SELECT field_id, file_r2_key FROM guest_answers WHERE guest_id = ?').bind(guestId).all<any>()).results.map((r) => [r.field_id, r.file_r2_key as string | null]));
  const up = (id: string, value: string, key: string | null, type: string | null) => env.DB.prepare(
    `INSERT INTO guest_answers (guest_id, field_id, value, file_r2_key, file_type, link_slug, updated_at) VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT (guest_id, field_id) DO UPDATE SET value = excluded.value, file_r2_key = excluded.file_r2_key, file_type = excluded.file_type, link_slug = excluded.link_slug, updated_at = excluded.updated_at`,
  ).bind(guestId, id, value, key, type, slug);
  const stmts = answers.map((a) => up(a.id, a.value, null, null));
  const replaced: string[] = [];
  for (const a of answers) { const k = old.get(a.id); if (k) replaced.push(k); }
  for (const x of files) {
    const key = `checkin/files/${newId()}.${x.kind.ext}`;
    await env.FILES.put(key, x.bytes, { httpMetadata: { contentType: x.kind.type } });
    stmts.push(up(x.id, x.name, key, x.kind.type));
    const k = old.get(x.id); if (k) replaced.push(k);
  }
  await env.DB.batch(stmts);
  if (replaced.length) await env.FILES.delete(replaced);
}

/**
 * Updates an existing guest with collected answers. Email and phone are only filled in when nothing is on file
 * (they identify the person). With `onlyNew`, blank answers never wipe what is on file.
 * Returns true if anything actually changed (so the person needs screening again).
 */
async function updateGuest(env: Env, g: any, slug: string, c: Collected, onlyNew: boolean): Promise<{ changed: boolean; ignored: string[] }> {
  // The public form never overwrites what is on file: anyone who knows a name and an email could otherwise edit that person's record,
  // swap their ID photo, or reset their screening. It only fills blanks. Differences are returned so staff can be told.
  const set: Record<string, string> = {};
  const ignored: string[] = [];
  for (const [k, v] of Object.entries(c.cols)) {
    if (!v) continue;
    if (k === 'phone_digits') { if (!g.phone_digits && c.cols.phone && !g.phone) set[k] = v; continue; }
    if (g[k]) { if (String(g[k]) !== v && k !== 'email' && k !== 'phone') ignored.push(k); continue; }
    set[k] = v;
  }
  void onlyNew;
  let keys: { front: string; back: string } | null = null;
  if (c.licence && (g.license_r2_key || g.license_back_r2_key)) { ignored.push('ID photo'); c.licence = null; }
  if (c.licence) { keys = await putLicence(env, c.licence); set.license_r2_key = keys.front; set.license_back_r2_key = keys.back; }
  const cols = Object.keys(set);
  if (cols.length) await env.DB.prepare(`UPDATE guests SET ${cols.map((k) => `${k} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`).bind(...cols.map((k) => set[k]), g.id).run();
  let answers = c.answers, files = c.files;
  if (answers.length || files.length) {
    const cur = new Map((await env.DB.prepare('SELECT field_id, value, file_r2_key FROM guest_answers WHERE guest_id = ?').bind(g.id).all<any>()).results.map((r) => [r.field_id, r as { value: string; file_r2_key: string | null }]));
    const have = (id: string) => { const x = cur.get(id); return !!x && (!!x.value || !!x.file_r2_key); };
    for (const a of answers) if (a.value && have(a.id) && cur.get(a.id)!.value !== a.value) ignored.push(a.id);
    for (const f of files) if (have(f.id)) ignored.push(f.id);
    answers = answers.filter((a) => !!a.value && !have(a.id));
    files = files.filter((f) => !have(f.id));
  }
  await putAnswers(env, g.id, slug, answers, files);
  return { changed: cols.length > 0 || answers.length > 0 || files.length > 0, ignored };
}

/** Required fields on later pages that this (returning) guest has nothing on file for. */
async function missingFor(env: Env, g: any, L: Layout, defs: Map<string, FieldDef>): Promise<string[]> {
  const req = laterItems(L).filter((i) => i.required && defs.has(i.id));
  if (!req.length) return [];
  const ans = new Map((await env.DB.prepare('SELECT field_id, value, file_r2_key FROM guest_answers WHERE guest_id = ?').bind(g.id).all<any>()).results.map((r) => [r.field_id, r]));
  return req.filter((i) => {
    const d = defs.get(i.id)!;
    if (d.type === 'licence') return !g.license_r2_key || !g.license_back_r2_key;
    if (d.type === 'voucher') return !g.verifier_first_name || !g.verifier_last_name;
    if (d.type === 'family') return false;
    if (BUILTIN_COLUMNS[d.id]) return !g[BUILTIN_COLUMNS[d.id]];
    const a = ans.get(d.id);
    return !a || (!a.value && !a.file_r2_key);
  }).map((i) => i.id);
}

/** What the guest sees once identity and required details are settled. Rejected is never shown: it asks for more information. */
async function outcome(env: Env, slug: string, g: Guest, p: Pending, L: Layout, kind: string) {
  // Anyone who guesses a name + email must not learn a guest's (or family's) entry code, on any kind of form. The code goes to the guest from staff; gate staff can find people by name.
  void kind;
  const hide = !p.fresh; // fresh = this very submission created the guest, so they are looking at their own result
  if (g.status === 'rejected') return L.pages.length > 1 ? { result: 'more_info', ref: await newRef(env, slug, { ...p, guestId: g.id, mode: 'review', first: undefined, only: undefined }) } : { result: 'pending', watch: await watchRef(env, slug, p, g.id) };
  if (g.status === 'conditional') return { result: 'conditional', name: `${g.first_name} ${g.last_name}` };
  if (g.status === 'pending_review') return { result: 'pending', watch: await watchRef(env, slug, p, g.id) };
  const fam = (await env.DB.prepare('SELECT first_name, last_name, token, family_rel, status FROM guests WHERE parent_id = ? ORDER BY created_at').bind(g.id).all<any>()).results;
  const members = [{ name: `${g.first_name} ${g.last_name}`, token: hide ? '' : g.token, rel: 'Primary', status: 'approved' }]
    .concat(fam.map((r) => ({ name: `${r.first_name} ${r.last_name}`, token: r.status === 'approved' && !hide ? r.token : '', rel: r.family_rel || 'Relative', status: r.status })));
  return { result: 'approved', hide_codes: hide, members, ref: modeOf(L, 'family') === 'off' ? null : await newRef(env, slug, { ...p, guestId: g.id, mode: 'family', first: undefined, only: undefined }) };
}

/** Lets the waiting page ask for this person's status (every 30 seconds) for a few hours. */
const WATCH_MINUTES = 4 * 60;
const watchRef = (env: Env, slug: string, p: Pending, guestId: string) =>
  newRef(env, slug, { fname: p.fname, lname: p.lname, email: p.email, phone: p.phone, pd: p.pd, guestId, mode: 'watch', fresh: p.fresh }, WATCH_MINUTES);

/**
 * The form's "status on submit" setting for someone already on file: only a person still pending review moves up.
 * Approved / conditional people are never moved down, and rejected people are never let in by a form.
 */
async function applySubmitStatus(env: Env, g: Guest, link: Link) {
  if (g.status !== 'pending_review' || link.submit_status === 'pending_review') return;
  await env.DB.prepare(`UPDATE guests SET status = ?, updated_at = datetime('now') WHERE id = ? AND status = 'pending_review'`).bind(link.submit_status, g.id).run();
  await logForm(env, g.id, g.token, `${g.first_name} ${g.last_name}`, 'STATUS SET BY FORM', link.submit_status, `Form "${link.label}" gives ${link.submit_status.replace('_', ' ')} on submit`);
  g.status = link.submit_status;
}

/** What a brand-new person sees: the result for the form's status on submit, or "received" (and the waiting page checks back). */
async function newPersonResult(env: Env, slug: string, g: Guest, p: Pending, L: Layout, kind: string) {
  if (g.status === 'pending_review') return { result: 'received', watch: await watchRef(env, slug, p, g.id) };
  return outcome(env, slug, g, p, L, kind);
}

// The waiting page asks here every 30 seconds while someone is pending review. Never reveals a rejection.
publicForm.get('/:slug/status', async (c) => {
  const env = c.env, slug = c.req.param('slug'), ref = str(c.req.query('ref'), 40);
  if (!SLUG_RE.test(slug) || !ref) return c.json({ result: 'stopped' });
  const p = await takeRef(env, slug, ref, ['watch']);
  const g = p?.guestId ? await env.DB.prepare('SELECT * FROM guests WHERE id = ?').bind(p.guestId).first<Guest>() : null;
  if (!p || !g) return c.json({ result: 'stopped' });
  if (g.status === 'pending_review' || g.status === 'rejected') return c.json({ result: 'pending', watch: ref });
  const l = await env.DB.prepare(`SELECT ${LINK_FORM_SQL} WHERE l.slug = ?`).bind(slug).first<any>();
  if (!l || !l.form_id) return c.json({ result: 'stopped' });
  await dropRef(env, ref);
  return c.json(await outcome(env, slug, g, p, linkLayout(l.layout, l.fields), l.kind));
});

// Page 1: identity (+ any other page-1 fields) and the mandatory consent. No uploads here.
publicForm.post('/:slug/lookup', async (c) => {
  const env = c.env, ip = clientIp(c), slug = c.req.param('slug'), link = c.get('link'), L = link.layout, st = link.submit_status;
  if (await throttled(env, `pub:${ip}`, 12, 600)) return c.json({ error: 'Too many attempts from this device. Please wait 10 minutes.' }, 429);
  const b: any = await c.req.json().catch(() => null);
  if (!b || str(b.website, 100)) return c.json({ error: 'Invalid form.' }, 400); // honeypot
  const vals = b.values && typeof b.values === 'object' ? b.values : {};
  const get = (k: string) => vals[k];
  const fname = name(get('f_fname')), lname = name(get('f_lname'));
  if (!fname || !lname) return c.json({ error: 'Enter your first and last name.' }, 400);
  const defs = await loadDefs(env);
  const col = await collect(L.pages[0].items, defs, get, L);
  if (typeof col === 'string') return c.json({ error: col }, 400);
  if (b.terms !== true || b.truth !== true) return c.json({ error: 'You must accept the Conditions of Entry and confirm your details are accurate.' }, 400);
  const email = col.cols.email || '', phone = col.cols.phone || '', pd = digits(phone);
  await env.DB.prepare('UPDATE checkin_links SET submissions = submissions + 1 WHERE slug = ?').bind(slug).run();

  // Strict match: first AND last name, plus the same email or phone.
  const g = email || pd ? await env.DB.prepare(
    `SELECT * FROM guests WHERE lower(first_name) = ? AND lower(last_name) = ? AND ((? != '' AND email = ?) OR (phone_digits != '' AND phone_digits = ?)) ORDER BY is_primary DESC, created_at LIMIT 1`,
  ).bind(fname.toLowerCase(), lname.toLowerCase(), email, email, pd).first<any>() : null;
  const p: Pending = { fname, lname, email, phone, pd, mode: 'apply', first: { cols: col.cols, answers: col.answers } };
  const consent = `Conditions of Entry accepted; details confirmed accurate (${email || phone || 'no contact given'})`;
  if (!g) {
    if (L.pages.length === 1) {
      // One-page form: these details are the whole application.
      const ng = await insertGuest(env, { ...col.cols, first_name: fname, last_name: lname, email, phone, phone_digits: pd, status: st, is_primary: 1, source: 'form', link_slug: slug, terms_accepted_at: new Date().toISOString() });
      await putAnswers(env, ng.id, slug, col.answers, []);
      await markForm(env, ng.id, slug, false);
      await logForm(env, ng.id, ng.token, `${fname} ${lname}`, 'FORM SUBMITTED', st, `${consent}; new applicant${st !== 'pending_review' ? `; status set by form: ${st}` : ''}`);
      const ngr = await env.DB.prepare('SELECT * FROM guests WHERE id = ?').bind(ng.id).first<Guest>();
      p.fresh = true;
      return c.json(await newPersonResult(env, slug, ngr!, p, L, link.kind));
    }
    await logForm(env, '', '', `${fname} ${lname}`, 'FORM SUBMITTED', 'not found', consent);
    return c.json({ result: 'more_info', ref: await newRef(env, slug, p) });
  }
  await env.DB.prepare(`UPDATE guests SET terms_accepted_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`).bind(g.id).run();
  const upd = await updateGuest(env, g, slug, col, true);
  await markForm(env, g.id, slug, upd.changed);
  if (upd.ignored.length) await env.DB.prepare('INSERT INTO guest_notes (guest_id, author_name, body) VALUES (?, ?, ?)').bind(g.id, 'Guest form', `Someone resubmitted the form with different details (${[...new Set(upd.ignored)].join(', ')}). The details on file were kept. If this was not the guest, check the form activity log.`).run();
  await logForm(env, g.id, g.token, `${g.first_name} ${g.last_name}`, 'FORM SUBMITTED', g.status, consent);
  if (g.status !== 'rejected') {
    const missing = await missingFor(env, g, L, defs);
    if (missing.length) return c.json({ result: 'need_more', fields: missing, ref: await newRef(env, slug, { ...p, guestId: g.id, mode: 'missing', first: undefined, only: missing }) });
  }
  await applySubmitStatus(env, g, link);
  return c.json(await outcome(env, slug, g, p, L, link.kind));
});

// Later pages: new applicants (all later pages), flagged people (asked for more instead of being told),
// and returning people with required details missing (only those fields).
publicForm.post('/:slug/apply', async (c) => {
  const env = c.env, ip = clientIp(c), slug = c.req.param('slug'), link = c.get('link'), L = link.layout, st = link.submit_status;
  if (await throttled(env, `pubapply:${ip}`, 6, 600)) return c.json({ error: 'Too many attempts from this device. Please wait 10 minutes.' }, 429);
  let f: FormData;
  try { f = await c.req.formData(); } catch { return c.json({ error: 'Invalid form.' }, 400); }
  if (str(f.get('website'), 100)) return c.json({ error: 'Invalid form.' }, 400);
  const ref = str(f.get('ref'), 40);
  const p = await takeRef(env, slug, ref, ['apply', 'review', 'missing']);
  if (!p) return c.json({ error: 'This application has timed out. Please start again.' }, 400);
  if (p.mode === 'apply') p.fresh = true; // a brand-new applicant is created below
  const defs = await loadDefs(env);
  const items = p.mode === 'missing' ? laterItems(L).filter((i) => (p.only || []).includes(i.id)) : laterItems(L);
  // Validate every answer and file (applicant + family) before writing anything, so a bad photo leaves no half-saved application.
  const col = await collect(items, defs, (k) => f.get(k), L, f);
  if (typeof col === 'string') return c.json({ error: col }, 400);
  let g: any;
  if (p.mode === 'apply') {
    const cols = { ...(p.first?.cols || {}), ...col.cols };
    const email = cols.email || p.email, phone = cols.phone || p.phone;
    const keys = col.licence ? await putLicence(env, col.licence) : null;
    const ng = await insertGuest(env, { ...cols, first_name: p.fname, last_name: p.lname, email, phone, phone_digits: digits(phone), status: st, is_primary: 1, license_r2_key: keys?.front ?? null, license_back_r2_key: keys?.back ?? null, source: 'form', link_slug: slug, terms_accepted_at: new Date().toISOString() });
    await putAnswers(env, ng.id, slug, [...(p.first?.answers || []), ...col.answers], col.files);
    g = await env.DB.prepare('SELECT * FROM guests WHERE id = ?').bind(ng.id).first<any>();
  } else {
    g = await env.DB.prepare('SELECT * FROM guests WHERE id = ?').bind(p.guestId).first<any>();
    if (!g) return c.json({ error: 'Please start again.' }, 400);
    const upd = await updateGuest(env, g, slug, col, p.mode === 'missing');
    if (p.mode === 'review' || upd.ignored.length) await env.DB.prepare('INSERT INTO guest_notes (guest_id, author_name, body) VALUES (?, ?, ?)').bind(g.id, 'Guest form', `More information submitted through the form (status unchanged).${upd.ignored.length ? ` Not applied because something is already on file: ${[...new Set(upd.ignored)].join(', ')}. Ask the guest to bring ID to the gate.` : ''}`).run();
  }
  await dropRef(env, ref);
  await markForm(env, g.id, slug, true);
  if (col.family) await addFamily(env, col.family, slug, { id: g.id, email: g.email || p.email, phone: g.phone || p.phone, pd: digits(g.phone || p.phone) });
  const what = [col.licence ? 'Licence front+back' : 'Details', col.files.length ? `${col.files.length} file(s)` : '', col.family?.fam.length ? `${col.family.fam.length} family member(s)` : ''].filter(Boolean).join('; ');
  await logForm(env, g.id, g.token, `${p.fname} ${p.lname}`, 'MORE INFO SUBMITTED', g.status, what + (p.mode === 'apply' && st !== 'pending_review' ? `; status set by form: ${st}` : ''));
  if (p.mode === 'missing') { await applySubmitStatus(env, g, link); return c.json(await outcome(env, slug, g, p, L, link.kind)); }
  if (p.mode === 'apply') return c.json(await newPersonResult(env, slug, g, p, L, link.kind));
  return c.json({ result: 'received' });
});

// Approved guests can add family members later; they are pending review until staff approve each one.
publicForm.post('/:slug/family', async (c) => {
  const env = c.env, slug = c.req.param('slug');
  if (await throttled(env, `pubapply:${clientIp(c)}`, 6, 600)) return c.json({ error: 'Too many attempts from this device. Please wait 10 minutes.' }, 429);
  let f: FormData;
  try { f = await c.req.formData(); } catch { return c.json({ error: 'Invalid form.' }, 400); }
  const ref = str(f.get('ref'), 40);
  const p = await takeRef(env, slug, ref, ['family']);
  if (!p?.guestId) return c.json({ error: 'This step has timed out. Please start again.' }, 400);
  const L = c.get('link').layout;
  if (modeOf(L, 'family') === 'off') return c.json({ error: 'This form does not take family members.' }, 400);
  const fv = await readFamily(f, modeOf(L, 'licence'));
  if (typeof fv === 'string') return c.json({ error: fv }, 400);
  await dropRef(env, ref);
  await addFamily(env, fv, slug, { id: p.guestId, email: p.email, phone: p.phone, pd: p.pd });
  return c.json({ result: 'received' });
});


/* ============================== notes + ID photos (shared by gate and admin) ============================== */

const listNotes = async (env: Env, guestId: string) =>
  (await env.DB.prepare('SELECT id, author_name, body, created_at FROM guest_notes WHERE guest_id = ? ORDER BY id DESC LIMIT 200').bind(guestId).all()).results;

async function addNote(c: any, guestId: string) {
  const b: any = await c.req.json().catch(() => ({}));
  const body = str(b.body, 2000);
  if (!body) return c.json({ error: 'Write a note first.' }, 400);
  const g = await c.env.DB.prepare('SELECT first_name, last_name FROM guests WHERE id = ?').bind(guestId).first();
  if (!g) return c.json({ error: 'Not found' }, 404);
  if (await throttled(c.env, `note:${c.get('user').id}`, 60, 600)) return c.json({ error: 'Too many notes - slow down.' }, 429);
  const u = c.get('user');
  await c.env.DB.prepare('INSERT INTO guest_notes (guest_id, author_id, author_name, body) VALUES (?, ?, ?, ?)').bind(guestId, u.id, u.name, body).run();
  await audit(c.env, actor(c), 'checkin.note', `${g.first_name} ${g.last_name}`, clientIp(c), u.id);
  return c.json({ notes: await listNotes(c.env, guestId) });
}

/** Streams the front or back licence photo; every view is written to the audit log. */
async function licenceResponse(c: any, by: 'id' | 'token', value: string) {
  const side = c.req.query('side') === 'back' ? 'back' : 'front';
  const g = await c.env.DB.prepare(`SELECT first_name, last_name, license_r2_key, license_back_r2_key FROM guests WHERE ${by === 'id' ? 'id' : 'token'} = ?`).bind(value).first();
  const key = g && (side === 'back' ? g.license_back_r2_key : g.license_r2_key);
  if (!key) return c.json({ error: 'No ID photo' }, 404);
  const o = await c.env.FILES.get(key);
  if (!o) return c.json({ error: 'No ID photo' }, 404);
  await audit(c.env, actor(c), 'checkin.licence-view', `${g.first_name} ${g.last_name} (${side})`, clientIp(c), c.get('user').id);
  return new Response(o.body, { headers: { 'content-type': o.httpMetadata?.contentType || 'application/octet-stream', 'content-disposition': 'inline' } });
}

/* ============================== gate team (login + 'gate' page) ============================== */

export const gate = new Hono<AppEnv>();

async function gateStats(env: Env, eventId = '') {
  const ev = eventId ? 'AND event_id = ?' : '';
  const r = await env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM guests WHERE checked_in = 1) AS inside,
            (SELECT COUNT(*) FROM gate_logs WHERE action = 'CHECK IN' ${ev}) AS totalIn,
            (SELECT COUNT(*) FROM gate_logs WHERE action = 'CHECK OUT' ${ev}) AS totalOut,
            (SELECT COUNT(*) FROM gate_logs WHERE action = 'DENIED' ${ev}) AS denied`,
  ).bind(...(eventId ? [eventId, eventId, eventId] : [])).first<{ inside: number; totalIn: number; totalOut: number; denied: number }>();
  return r || { inside: 0, totalIn: 0, totalOut: 0, denied: 0 };
}
// D1 refuses LIKE patterns over 50 bytes (a 500 for multi-byte input), so cap the pattern by its UTF-8 size.
const likePattern = (q: string) => {
  let out = '';
  for (const ch of q) {
    const piece = /[%_\\]/.test(ch) ? '\\' + ch : ch, next = out + piece;
    if (new TextEncoder().encode(`%${next}%`).length > 50) break;
    out = next;
  }
  return `%${out}%`;
};
const recent = async (env: Env, limit: number, eventId = '') =>
  (await env.DB.prepare(`SELECT id, timestamp, token, guest_name, action, status_at_time, operator_name FROM gate_logs WHERE action IN ('CHECK IN', 'CHECK OUT', 'DENIED') ${eventId ? 'AND event_id = ?' : ''} ORDER BY id DESC LIMIT ?`).bind(...(eventId ? [eventId, limit] : [limit])).all()).results;

gate.get('/stats', async (c) => c.json({ ...(await gateStats(c.env, c.get('event')?.id)), event: c.get('event') }));
gate.get('/recent', async (c) => c.json({ rows: await recent(c.env, 10, c.get('event')?.id) }));

// Looking people up by code or name is rate limited per login, so a gate login cannot page through the whole guest list.
const gateLookupLimit = async (c: any, next: any) =>
  (await throttled(c.env, `gatelook:${c.get('user').id}`, 120, 60)) ? c.json({ error: 'Too many lookups - slow down.' }, 429) : next();
gate.use('/search', gateLookupLimit);
gate.use('/guest/*', gateLookupLimit);

gate.get('/search', async (c) => {
  const q = str(c.req.query('q'), 60).toLowerCase();
  if (q.length < 2) return c.json({ rows: [] });
  const like = likePattern(q);
  const r = await c.env.DB.prepare(
    `SELECT first_name, last_name, token, status, checked_in FROM guests WHERE lower(first_name || ' ' || last_name) LIKE ? ESCAPE '\\' ORDER BY last_name, first_name LIMIT 25`,
  ).bind(like).all();
  return c.json({ rows: r.results });
});

// Full picture of one attendee for the gate: status, contact, whole family group, notes, ID photo flags.
gate.get('/guest/:token', async (c) => {
  const code = c.req.param('token').toUpperCase();
  if (!CODE_RE.test(code)) return c.json({ error: 'Bad code' }, 400);
  const g = await c.env.DB.prepare('SELECT * FROM guests WHERE token = ?').bind(code).first<any>();
  if (!g) return c.json({ error: 'Not found' }, 404);
  const head = g.parent_id || g.id; // the primary of this group
  const group = (await c.env.DB.prepare(
    `SELECT id, first_name, last_name, token, status, checked_in, is_primary, family_rel FROM guests WHERE id = ? OR parent_id = ? ORDER BY is_primary DESC, created_at`,
  ).bind(head, head).all()).results;
  // The gate sees what it needs to admit someone, not their contact details (no email, phone or social handle).
  const { license_r2_key, license_back_r2_key, phone_digits, link_slug, source, email, phone, social_handle, ...rest } = g;
  return c.json({
    guest: { ...rest, has_front: !!license_r2_key, has_back: !!license_back_r2_key },
    group, notes: await listNotes(c.env, g.id),
  });
});
gate.get('/guest/:token/licence', async (c) => licenceResponse(c, 'token', c.req.param('token').toUpperCase()));
gate.post('/guest/:token/notes', async (c) => {
  const g = await c.env.DB.prepare('SELECT id FROM guests WHERE token = ?').bind(c.req.param('token').toUpperCase()).first<{ id: string }>();
  if (!g) return c.json({ error: 'Not found' }, 404);
  return addNote(c, g.id);
});

gate.post('/action', async (c) => {
  const env = c.env, u = c.get('user');
  const b: any = await c.req.json().catch(() => ({}));
  const code = str(b.code, 8).toUpperCase(), action = b.action === 'out' ? 'out' : 'in';
  if (!CODE_RE.test(code)) return c.json({ tone: 'warn', message: 'Please enter a valid code (4 to 6 characters).' });
  if (await throttled(env, `gate:${u.id}`, 120, 60)) return c.json({ tone: 'error', message: 'Too many lookups - slow down.' }, 429);
  const g = await env.DB.prepare('SELECT * FROM guests WHERE token = ?').bind(code).first<Guest>();
  if (!g) return c.json({ tone: 'error', message: `Token #${code} not found in roster.` });
  const full = `${g.first_name} ${g.last_name}`;
  const log = (act: string) => env.DB.prepare('INSERT INTO gate_logs (guest_id, token, guest_name, action, status_at_time, operator_id, operator_name, event_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(g.id, code, full, act, g.status, u.id, u.name, c.get('event')?.id || null);

  if (action === 'in') {
    if (g.status === 'rejected' || g.status === 'pending_review') {
      await log('DENIED').run();
      return c.json({ tone: 'error', message: g.status === 'rejected' ? `✕ ${full} is FLAGGED / DENIED - do not admit (#${code})` : `⏱ ${full} is still PENDING REVIEW - not approved for entry (#${code})`, status: g.status });
    }
    if (g.checked_in) return c.json({ tone: 'warn', message: `${full} is already checked in (#${code}).`, status: g.status });
    await env.DB.batch([log('CHECK IN'), env.DB.prepare(`UPDATE guests SET checked_in = 1, updated_at = datetime('now') WHERE id = ?`).bind(g.id)]);
    if (g.screening === 'flagged') return c.json({ tone: 'warn', message: `⚠ ${full} CHECKED IN - FLAGGED IN SCREENING: read the notes and tell your supervisor (#${code})`, status: g.status, screening: 'flagged' });
    if (g.status === 'conditional') return c.json({ tone: 'warn', message: `? ${full} CHECKED IN - CONDITIONAL: ask additional security questions (#${code})`, status: g.status });
    return c.json({ tone: 'ok', message: `✓ ${full} CHECKED IN (#${code})`, status: g.status });
  }
  if (!g.checked_in) return c.json({ tone: 'warn', message: `${full} is not checked in (#${code}).`, status: g.status });
  await env.DB.batch([log('CHECK OUT'), env.DB.prepare(`UPDATE guests SET checked_in = 0, updated_at = datetime('now') WHERE id = ?`).bind(g.id)]);
  return c.json({ tone: 'out', message: `← ${full} CHECKED OUT (#${code})`, status: g.status });
});

/* ============================== admin console (login + 'checkin' page) ============================== */

export const checkinAdmin = new Hono<AppEnv>();

checkinAdmin.get('/guests', async (c) => {
  const r = await c.env.DB.prepare(
    `SELECT g.id, g.first_name, g.last_name, g.email, g.phone, g.status, g.token, g.is_primary, g.parent_id, g.family_rel, g.checked_in,
            g.license_r2_key IS NOT NULL AS has_front, g.license_back_r2_key IS NOT NULL AS has_back, (g.license_r2_key IS NOT NULL AND g.license_back_r2_key IS NOT NULL) AS has_licence, g.source, g.created_at, (SELECT COUNT(*) FROM guest_notes n WHERE n.guest_id = g.id) AS notes_count,
            p.first_name AS parent_first, p.last_name AS parent_last, p.token AS parent_token,
            g.screening, g.screening_by, g.screening_at, (SELECT group_concat(f.link_slug) FROM guest_forms f WHERE f.guest_id = g.id) AS forms,
            (SELECT group_concat(ff.label || ': ' || a.value, ' | ') FROM guest_answers a JOIN form_fields ff ON ff.id = a.field_id WHERE a.guest_id = g.id AND a.value != '') AS answers,
            (SELECT group_concat(t.tag_id) FROM guest_tags t WHERE t.guest_id = g.id) AS tags
       FROM guests g LEFT JOIN guests p ON p.id = g.parent_id ORDER BY g.created_at LIMIT 10000`,
  ).all();
  return c.json({ rows: r.results, stats: await gateStats(c.env) });
});

checkinAdmin.get('/guests/:id', async (c) => {
  const env = c.env, id = c.req.param('id');
  const g = await env.DB.prepare('SELECT * FROM guests WHERE id = ?').bind(id).first<any>();
  if (!g) return c.json({ error: 'Not found' }, 404);
  const family = (await env.DB.prepare('SELECT first_name, last_name, family_rel, token, status FROM guests WHERE parent_id = ? ORDER BY created_at').bind(id).all()).results;
  let voucher = null;
  const vn = `${g.verifier_first_name || ''} ${g.verifier_last_name || ''}`.trim();
  if (vn) {
    voucher = await env.DB.prepare(`SELECT first_name, last_name, phone, status FROM guests WHERE lower(first_name || ' ' || last_name) = ? AND id != ? LIMIT 1`).bind(vn.toLowerCase(), id).first();
  }
  const { license_r2_key, license_back_r2_key, phone_digits, ...rest } = g;
  const notes = await listNotes(env, id);
  const forms = (await env.DB.prepare(`SELECT f.link_slug, f.first_at, f.last_at, coalesce(fm.name, l.label) AS label, fm.kind, e.name AS event_name FROM guest_forms f LEFT JOIN checkin_links l ON l.slug = f.link_slug LEFT JOIN forms fm ON fm.id = l.form_id LEFT JOIN events e ON e.id = fm.event_id WHERE f.guest_id = ? ORDER BY f.last_at DESC`).bind(id).all()).results
    .map((r: any) => ({ label: r.label || 'Deleted link', kind: r.kind, event_name: r.event_name, first_at: r.first_at, last_at: r.last_at }));
  const answers = (await env.DB.prepare(`SELECT a.field_id, a.value, a.file_r2_key IS NOT NULL AS has_file, a.file_type, a.updated_at, ff.label, ff.type FROM guest_answers a LEFT JOIN form_fields ff ON ff.id = a.field_id WHERE a.guest_id = ? ORDER BY ff.sort, ff.created_at`).bind(id).all()).results;
  const tags = (await env.DB.prepare('SELECT tag_id FROM guest_tags WHERE guest_id = ?').bind(id).all<{ tag_id: string }>()).results.map((r) => r.tag_id);
  return c.json({ guest: { ...rest, has_front: !!license_r2_key, has_back: !!license_back_r2_key, has_licence: !!(license_r2_key && license_back_r2_key) }, family, voucher, voucher_name: vn, notes, forms, answers, tags });
});

// A file a guest uploaded for a custom field; every view is written to the audit log.
checkinAdmin.get('/guests/:id/files/:field', async (c) => {
  const id = c.req.param('id'), field = c.req.param('field');
  const a = await c.env.DB.prepare('SELECT a.file_r2_key, a.value, g.first_name, g.last_name FROM guest_answers a JOIN guests g ON g.id = a.guest_id WHERE a.guest_id = ? AND a.field_id = ?').bind(id, field).first<any>();
  const o = a?.file_r2_key ? await c.env.FILES.get(a.file_r2_key) : null;
  if (!o) return c.json({ error: 'No file' }, 404);
  await audit(c.env, actor(c), 'checkin.file-view', `${a.first_name} ${a.last_name} (${field})`, clientIp(c), c.get('user').id);
  return new Response(o.body, { headers: { 'content-type': o.httpMetadata?.contentType || 'application/octet-stream', 'content-disposition': 'inline' } });
});

checkinAdmin.get('/guests/:id/licence', async (c) => licenceResponse(c, 'id', c.req.param('id')));

checkinAdmin.get('/guests/:id/notes', async (c) => c.json({ notes: await listNotes(c.env, c.req.param('id')) }));
checkinAdmin.post('/guests/:id/notes', async (c) => addNote(c, c.req.param('id')));
checkinAdmin.delete('/guests/:id/notes/:note', async (c) => {
  await c.env.DB.prepare('DELETE FROM guest_notes WHERE id = ? AND guest_id = ?').bind(Number(c.req.param('note')), c.req.param('id')).run();
  await audit(c.env, actor(c), 'checkin.note-delete', c.req.param('note'), clientIp(c), c.get('user').id);
  return c.json({ ok: true });
});

// Bulk status change for the ticked rows on the Attendees list. Only the people listed change (no family cascade).
checkinAdmin.post('/guests/bulk-status', async (c) => {
  const b: any = await c.req.json().catch(() => ({}));
  if (!STATUSES.includes(b.status)) return c.json({ error: 'Bad status' }, 400);
  const ids = Array.isArray(b.ids) ? [...new Set(b.ids.map((x: unknown) => str(x, 40)).filter(Boolean))] as string[] : [];
  if (!ids.length) return c.json({ error: 'Tick at least one person.' }, 400);
  if (ids.length > 5000) return c.json({ error: 'Up to 5000 people at a time.' }, 400);
  let changed = 0;
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    const r = await c.env.DB.prepare(`UPDATE guests SET status = ?, updated_at = datetime('now') WHERE status != ? AND id IN (${part.map(() => '?').join(', ')})`).bind(b.status, b.status, ...part).run();
    changed += r.meta.changes || 0;
  }
  await audit(c.env, actor(c), 'checkin.status-bulk', `${changed} of ${ids.length} selected -> ${b.status}`, clientIp(c), c.get('user').id);
  return c.json({ ok: true, changed, selected: ids.length });
});

checkinAdmin.patch('/guests/:id', async (c) => {
  const b: any = await c.req.json().catch(() => ({}));
  const id = c.req.param('id');
  if (b.screening !== undefined) {
    // Screening flag: '' (not screened yet) | cleared | flagged. Separate from the entry status.
    if (!SCREENING.includes(b.screening)) return c.json({ error: 'Bad screening value' }, 400);
    const g = await c.env.DB.prepare('SELECT first_name, last_name, screening FROM guests WHERE id = ?').bind(id).first<any>();
    if (!g) return c.json({ error: 'Not found' }, 404);
    const u = c.get('user');
    await c.env.DB.prepare(`UPDATE guests SET screening = ?, screening_by = ?, screening_at = ?, updated_at = datetime('now') WHERE id = ?`)
      .bind(b.screening, b.screening ? u.name : null, b.screening ? new Date().toISOString() : null, id).run();
    await audit(c.env, actor(c), 'checkin.screening', `${g.first_name} ${g.last_name}: ${g.screening || 'not screened'} -> ${b.screening || 'not screened'}`, clientIp(c), u.id);
    return c.json({ ok: true });
  }
  if (!STATUSES.includes(b.status)) return c.json({ error: 'Bad status' }, 400);
  const g = await c.env.DB.prepare('SELECT first_name, last_name, status FROM guests WHERE id = ?').bind(id).first<any>();
  if (!g) return c.json({ error: 'Not found' }, 404);
  const stmts = [c.env.DB.prepare(`UPDATE guests SET status = ?, updated_at = datetime('now') WHERE id = ?`).bind(b.status, id)];
  if (b.family === true && b.status !== 'approved') stmts.push(c.env.DB.prepare(`UPDATE guests SET status = ?, updated_at = datetime('now') WHERE parent_id = ?`).bind(b.status, id));
  await c.env.DB.batch(stmts);
  await audit(c.env, actor(c), 'checkin.status', `${g.first_name} ${g.last_name}: ${g.status} -> ${b.status}${b.family ? ' (+family)' : ''}`, clientIp(c), c.get('user').id);
  return c.json({ ok: true });
});

checkinAdmin.delete('/guests/:id', async (c) => {
  const id = c.req.param('id');
  const g = await c.env.DB.prepare('SELECT first_name, last_name, license_r2_key, license_back_r2_key FROM guests WHERE id = ?').bind(id).first<any>();
  if (!g) return c.json({ error: 'Not found' }, 404);
  const files = (await c.env.DB.prepare('SELECT file_r2_key FROM guest_answers WHERE guest_id = ? AND file_r2_key IS NOT NULL').bind(id).all<{ file_r2_key: string }>()).results.map((r) => r.file_r2_key);
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM guest_answers WHERE guest_id = ?').bind(id),
    c.env.DB.prepare('DELETE FROM guest_tags WHERE guest_id = ?').bind(id),
    c.env.DB.prepare('UPDATE guests SET parent_id = NULL WHERE parent_id = ?').bind(id),
    c.env.DB.prepare('DELETE FROM guests WHERE id = ?').bind(id),
  ]);
  const photos = [g.license_r2_key, g.license_back_r2_key, ...files].filter(Boolean);
  if (photos.length) await c.env.FILES.delete(photos);
  await audit(c.env, actor(c), 'checkin.delete', `${g.first_name} ${g.last_name}`, clientIp(c), c.get('user').id);
  return c.json({ ok: true });
});

// Rows parsed in the browser from CSV / XLSX: { fname, lname, email, phone, status }.
checkinAdmin.post('/import', async (c) => {
  const b: any = await c.req.json().catch(() => null);
  if (!Array.isArray(b?.rows) || b.rows.length > 5000) return c.json({ error: 'Send up to 5000 rows.' }, 400);
  let created = 0;
  const skipped: { row: number; reason: string }[] = [];
  for (let i = 0; i < b.rows.length; i++) {
    const r = b.rows[i] || {};
    const fname = name(r.fname) || 'Guest', lname = name(r.lname) || 'Member';
    const email = str(r.email, 254).toLowerCase();
    let phone = str(String(r.phone ?? ''), 30), pd = digits(phone);
    if (/^4\d{8}$/.test(pd)) { pd = '0' + pd; phone = pd; } // spreadsheet dropped the leading 0
    const status = STATUSES.includes(String(r.status || 'approved').toLowerCase().trim() as any) ? String(r.status || 'approved').toLowerCase().trim() : null;
    if (!status) { skipped.push({ row: i + 2, reason: `Unknown status "${str(r.status, 30)}"` }); continue; }
    if (email && !isEmail(email)) { skipped.push({ row: i + 2, reason: 'Invalid email' }); continue; }
    const dup = await c.env.DB.prepare(`SELECT 1 FROM guests WHERE lower(first_name) = ? AND lower(last_name) = ? AND ((? != '' AND email = ?) OR (? != '' AND phone_digits = ?))`)
      .bind(fname.toLowerCase(), lname.toLowerCase(), email, email, pd, pd).first();
    if (dup) { skipped.push({ row: i + 2, reason: 'Already in roster' }); continue; }
    await insertGuest(c.env, { first_name: fname, last_name: lname, email, phone, phone_digits: pd, status, is_primary: 1, source: 'import' });
    created++;
  }
  await audit(c.env, actor(c), 'checkin.import', `${created} created, ${skipped.length} skipped`, clientIp(c), c.get('user').id);
  return c.json({ created, skipped });
});

// Movements log incl. form actions. Filters: q (name/code/detail), action, from/to (YYYY-MM-DD, UTC).
checkinAdmin.get('/movements', async (c) => {
  const where: string[] = [], args: unknown[] = [];
  const q = str(c.req.query('q'), 80).toLowerCase();
  if (q) { where.push(`(lower(guest_name) LIKE ? ESCAPE '\\' OR lower(token) LIKE ? ESCAPE '\\' OR lower(coalesce(detail, '')) LIKE ? ESCAPE '\\')`); const like = likePattern(q); args.push(like, like, like); }
  const action = str(c.req.query('action'), 30).toUpperCase();
  if (action) { where.push('action = ?'); args.push(action); }
  const from = str(c.req.query('from'), 10), to = str(c.req.query('to'), 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(from)) { where.push('timestamp >= ?'); args.push(from); }
  if (/^\d{4}-\d{2}-\d{2}$/.test(to)) { where.push(`timestamp < date(?, '+1 day')`); args.push(to); }
  const r = await c.env.DB.prepare(`SELECT id, timestamp, token, guest_name, action, status_at_time, operator_name, detail FROM gate_logs ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT 2000`).bind(...args).all();
  return c.json({ rows: r.results, actions: ['CHECK IN', 'CHECK OUT', 'DENIED', 'FORM SUBMITTED', 'LICENCE UPLOADED', 'MORE INFO SUBMITTED', 'FAMILY ADDED', 'STATUS SET BY FORM'] });
});

// Events to attach a form link to (recent and upcoming), for people with the check-in page.
checkinAdmin.get('/events', async (c) => {
  const r = await c.env.DB.prepare('SELECT id, name, site, starts_at, ends_at FROM events WHERE ends_at >= ? ORDER BY starts_at LIMIT 300').bind(new Date(Date.now() - 30 * 86400_000).toISOString()).all();
  return c.json({ rows: r.results, presets: PRESETS });
});

checkinAdmin.get('/links', async (c) => {
  const r = await c.env.DB.prepare(
    `SELECT l.slug, l.label AS link_label, l.form_id, f.name AS form_name, f.kind, f.event_id, e.name AS event_name, f.title, f.submit_status, f.fields, f.layout,
            l.opens_at, l.expires_at, l.active, l.submissions, l.created_at,
            (l.active = 1 AND l.expires_at > datetime('now') AND (l.opens_at IS NULL OR l.opens_at <= datetime('now'))) AS live,
            (l.active = 1 AND l.opens_at > datetime('now')) AS soon,
            (SELECT COUNT(*) FROM guest_forms g WHERE g.link_slug = l.slug) AS people,
            (SELECT COUNT(*) FROM guest_forms g JOIN guests gu ON gu.id = g.guest_id WHERE g.link_slug = l.slug AND gu.screening = '') AS unscreened,
            (SELECT COUNT(*) FROM guest_forms g JOIN guests gu ON gu.id = g.guest_id WHERE g.link_slug = l.slug AND gu.screening = 'flagged') AS flagged
       FROM checkin_links l LEFT JOIN forms f ON f.id = l.form_id LEFT JOIN events e ON e.id = f.event_id ORDER BY l.created_at DESC`,
  ).all<any>();
  // `label` stays the name people see for the link: its own label, else the assigned form's name.
  return c.json({ rows: r.results.map(({ fields, layout, link_label, ...l }) => ({ ...l, label: link_label || l.form_name || 'Form link', layout: l.form_id ? linkLayout(layout, fields) : null })) });
});

/* ---------- forms: built separately from links, then assigned to one or more links ---------- */

checkinAdmin.get('/forms', async (c) => {
  const r = await c.env.DB.prepare(
    `SELECT f.id, f.name, f.title, f.kind, f.event_id, e.name AS event_name, f.submit_status, f.fields, f.layout, f.created_at,
            (SELECT COUNT(*) FROM checkin_links l WHERE l.form_id = f.id) AS links
       FROM forms f LEFT JOIN events e ON e.id = f.event_id ORDER BY f.created_at DESC`,
  ).all<any>();
  return c.json({ rows: r.results.map(({ fields, layout, ...f }) => ({ ...f, layout: linkLayout(layout, fields) })) });
});
/* ---------- field library: everyone with the check-in page can read it; only the owner (super admin) can change it ---------- */

checkinAdmin.get('/fields', async (c) => {
  const defs = await loadDefs(c.env);
  return c.json({ rows: [...defs.values()], can_edit: c.get('pages').has('fields'), presets: PRESETS });
});
const ownerOnly = (c: any) => (c.get('pages').has('fields') ? null : c.json({ error: 'You need the Field Library permission to change it.' }, 403));

checkinAdmin.post('/fields', async (c) => {
  const no = ownerOnly(c); if (no) return no;
  const v = validateFieldDef(await c.req.json().catch(() => ({})));
  if (typeof v === 'string') return c.json({ error: v }, 400);
  if ((await c.env.DB.prepare('SELECT COUNT(*) AS n FROM form_fields').first<{ n: number }>())!.n >= 200) return c.json({ error: 'The field library is full (200 fields).' }, 400);
  const id = 'c_' + randomSlug(10);
  const sort = ((await c.env.DB.prepare('SELECT MAX(sort) AS m FROM form_fields').first<{ m: number }>())?.m || 0) + 1;
  await c.env.DB.prepare('INSERT INTO form_fields (id, label, type, help, options, sort, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(id, v.label, v.type, v.help, v.type === 'select' ? JSON.stringify(v.options) : '', sort, c.get('user').id).run();
  await audit(c.env, actor(c), 'checkin.field-create', `${v.label} (${v.type})`, clientIp(c), c.get('user').id);
  return c.json({ id });
});
checkinAdmin.patch('/fields/:id', async (c) => {
  const no = ownerOnly(c); if (no) return no;
  const cur = (await loadDefs(c.env)).get(c.req.param('id'));
  if (!cur) return c.json({ error: 'Not found' }, 404);
  const b: any = await c.req.json().catch(() => ({}));
  if (typeof b.archived === 'boolean') {
    if (b.archived && ['fname', 'lname', 'email', 'phone'].includes(cur.id)) return c.json({ error: 'Name, email and phone identify each person, so they stay in the library.' }, 400);
    await c.env.DB.prepare('UPDATE form_fields SET archived = ? WHERE id = ?').bind(b.archived ? 1 : 0, cur.id).run();
    await audit(c.env, actor(c), b.archived ? 'checkin.field-retire' : 'checkin.field-restore', cur.label, clientIp(c), c.get('user').id);
    return c.json({ ok: true });
  }
  const v = validateFieldDef(b, cur);
  if (typeof v === 'string') return c.json({ error: v }, 400);
  await c.env.DB.prepare('UPDATE form_fields SET label = ?, help = ?, options = ? WHERE id = ?').bind(v.label, v.help, v.type === 'select' ? JSON.stringify(v.options) : '', cur.id).run();
  await audit(c.env, actor(c), 'checkin.field-edit', `${cur.label} -> ${v.label}`, clientIp(c), c.get('user').id);
  return c.json({ ok: true });
});

/* ---------- tags: everyone with the check-in page can read the library and tag attendees; only the 'tags' permission (super admins) changes the library ---------- */

export const TAG_COLORS = ['blue', 'green', 'amber', 'purple', 'grey'];
const tagName = (v: unknown) => str(v, 40).replace(/[<>,]/g, '').trim();

checkinAdmin.get('/tags', async (c) => {
  const r = await c.env.DB.prepare(
    `SELECT t.id, t.name, t.category, t.color, (SELECT COUNT(*) FROM guest_tags g WHERE g.tag_id = t.id) AS people
       FROM tags t ORDER BY t.category = '', lower(t.category), lower(t.name)`,
  ).all();
  return c.json({ rows: r.results, can_edit: c.get('pages').has('tags'), colors: TAG_COLORS });
});
const tagAdmin = (c: any) => (c.get('pages').has('tags') ? null : c.json({ error: 'Only super admins can change the tag library.' }, 403));
function tagBody(b: any) {
  const name = tagName(b?.name), category = tagName(b?.category);
  if (!name) return 'Give the tag a name.';
  return { name, category, color: TAG_COLORS.includes(b?.color) ? (b.color as string) : 'blue' };
}
const tagClash = (env: Env, v: { name: string; category: string }, id = '') =>
  env.DB.prepare('SELECT 1 FROM tags WHERE lower(name) = lower(?) AND lower(category) = lower(?) AND id != ?').bind(v.name, v.category, id).first();

checkinAdmin.post('/tags', async (c) => {
  const no = tagAdmin(c); if (no) return no;
  const v = tagBody(await c.req.json().catch(() => ({})));
  if (typeof v === 'string') return c.json({ error: v }, 400);
  if (await tagClash(c.env, v)) return c.json({ error: `There is already a tag called "${v.name}"${v.category ? ' in ' + v.category : ''}.` }, 400);
  if ((await c.env.DB.prepare('SELECT COUNT(*) AS n FROM tags').first<{ n: number }>())!.n >= 500) return c.json({ error: 'The tag library is full (500 tags).' }, 400);
  const id = 't_' + randomSlug(10);
  await c.env.DB.prepare('INSERT INTO tags (id, name, category, color, created_by) VALUES (?, ?, ?, ?, ?)').bind(id, v.name, v.category, v.color, c.get('user').id).run();
  await audit(c.env, actor(c), 'checkin.tag-create', `${v.category ? v.category + ': ' : ''}${v.name}`, clientIp(c), c.get('user').id);
  return c.json({ id });
});
checkinAdmin.patch('/tags/:id', async (c) => {
  const no = tagAdmin(c); if (no) return no;
  const cur = await c.env.DB.prepare('SELECT id, name, category FROM tags WHERE id = ?').bind(c.req.param('id')).first<any>();
  if (!cur) return c.json({ error: 'Not found' }, 404);
  const v = tagBody(await c.req.json().catch(() => ({})));
  if (typeof v === 'string') return c.json({ error: v }, 400);
  if (await tagClash(c.env, v, cur.id)) return c.json({ error: `There is already a tag called "${v.name}"${v.category ? ' in ' + v.category : ''}.` }, 400);
  await c.env.DB.prepare('UPDATE tags SET name = ?, category = ?, color = ? WHERE id = ?').bind(v.name, v.category, v.color, cur.id).run();
  await audit(c.env, actor(c), 'checkin.tag-edit', `${cur.name} -> ${v.category ? v.category + ': ' : ''}${v.name}`, clientIp(c), c.get('user').id);
  return c.json({ ok: true });
});
checkinAdmin.delete('/tags/:id', async (c) => {
  const no = tagAdmin(c); if (no) return no;
  const cur = await c.env.DB.prepare('SELECT id, name FROM tags WHERE id = ?').bind(c.req.param('id')).first<any>();
  if (!cur) return c.json({ error: 'Not found' }, 404);
  const n = (await c.env.DB.prepare('SELECT COUNT(*) AS n FROM guest_tags WHERE tag_id = ?').bind(cur.id).first<{ n: number }>())!.n;
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM guest_tags WHERE tag_id = ?').bind(cur.id),
    c.env.DB.prepare('DELETE FROM tags WHERE id = ?').bind(cur.id),
  ]);
  await audit(c.env, actor(c), 'checkin.tag-delete', `${cur.name} (removed from ${n})`, clientIp(c), c.get('user').id);
  return c.json({ ok: true, removed: n });
});

// Add or remove one tag on one or more attendees (the guest details window and the bulk bar on Attendees both use this).
checkinAdmin.post('/guests/bulk-tag', async (c) => {
  const b: any = await c.req.json().catch(() => ({}));
  if (b.action !== 'add' && b.action !== 'remove') return c.json({ error: 'Bad action' }, 400);
  const tag = await c.env.DB.prepare('SELECT id, name FROM tags WHERE id = ?').bind(str(b.tag_id, 40)).first<{ id: string; name: string }>();
  if (!tag) return c.json({ error: 'That tag no longer exists.' }, 400);
  const ids = Array.isArray(b.ids) ? [...new Set(b.ids.map((x: unknown) => str(x, 40)).filter(Boolean))] as string[] : [];
  if (!ids.length) return c.json({ error: 'Tick at least one person.' }, 400);
  if (ids.length > 5000) return c.json({ error: 'Up to 5000 people at a time.' }, 400);
  let changed = 0;
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90), qs = part.map(() => '?').join(', ');
    const r = b.action === 'add'
      ? await c.env.DB.prepare(`INSERT OR IGNORE INTO guest_tags (guest_id, tag_id, added_by) SELECT id, ?, ? FROM guests WHERE id IN (${qs})`).bind(tag.id, c.get('user').id, ...part).run()
      : await c.env.DB.prepare(`DELETE FROM guest_tags WHERE tag_id = ? AND guest_id IN (${qs})`).bind(tag.id, ...part).run();
    changed += r.meta.changes || 0;
  }
  const who = ids.length === 1 ? await c.env.DB.prepare('SELECT first_name, last_name FROM guests WHERE id = ?').bind(ids[0]).first<any>() : null;
  await audit(c.env, actor(c), b.action === 'add' ? 'checkin.tag-add' : 'checkin.tag-remove',
    `${tag.name}: ${who ? `${who.first_name} ${who.last_name}` : `${changed} of ${ids.length} selected`}`, clientIp(c), c.get('user').id);
  return c.json({ ok: true, changed, selected: ids.length });
});

/** ISO time -> SQLite datetime text (UTC), or null. */
const sqlTime = (v: unknown) => { const d = new Date(String(v ?? '')); return v && !isNaN(d.getTime()) ? d.toISOString().slice(0, 19).replace('T', ' ') : null; };

/** Validates a link's settings from the admin form. */
/** Validates the form half of a request: name, page title, purpose, event, pages and fields, status on submit. */
async function formSettings(env: Env, b: any, prev: Layout | null = null) {
  const kind = b.kind === 'precheck' ? 'precheck' : 'gate';
  const eventId = str(b.event_id, 40) || null;
  const ev = eventId ? await env.DB.prepare('SELECT starts_at, ends_at, gate_close_after_min FROM events WHERE id = ?').bind(eventId).first<any>() : null;
  if (eventId && !ev) return 'Event not found.';
  // Pages and fields: only from the field library. Retired fields stay allowed on a form that already had them.
  const keep = new Set(prev ? prev.pages.flatMap((p) => p.items.map((i) => i.id)) : []);
  const layout = b.layout ? validateLayout(b.layout, await loadDefs(env), keep) : PRESETS[b.preset === 'full' ? 'full' : 'basic'];
  if (typeof layout === 'string') return layout;
  const title = str(b.title, 120).replace(/[<>]/g, '');
  if (b.submit_status !== undefined && !SUBMIT_STATUSES.includes(b.submit_status)) return 'Pick the status people get when they submit.';
  return { name: str(b.name ?? b.label, 80) || (kind === 'precheck' ? 'Pre-check form' : 'Guest form'), title, kind, eventId, ev, layout: JSON.stringify(layout), submitStatus: submitStatusOf(b.submit_status) };
}

/**
 * Validates the link half: its own label and window. With no finish date the link closes when the assigned form's event starts
 * (pre-check) or the gate closes (on the day); with neither, after `hours` (30 days by default, 72 hours when created with a form).
 */
async function linkSettings(env: Env, b: any, form: { kind: string; ev: any } | null, defaultHours: number) {
  const opens = b.opens_at ? sqlTime(b.opens_at) : null;
  if (b.opens_at && !opens) return 'Check the link start date.';
  let expires = b.expires_at ? sqlTime(b.expires_at) : null;
  if (b.expires_at && !expires) return 'Check the link finish date.';
  const ev = form?.ev;
  if (!expires && ev) expires = sqlTime(form!.kind === 'precheck' ? ev.starts_at : new Date(Date.parse(ev.ends_at) + (ev.gate_close_after_min || 0) * 60_000).toISOString());
  if (!expires) {
    const hours = Math.min(Math.max(Number(b.hours) || defaultHours, 1), 24 * 60);
    expires = new Date(Date.now() + hours * 3600_000).toISOString().slice(0, 19).replace('T', ' ');
  }
  if (opens && opens >= expires) return 'The link finish date must be after the link start date.';
  if (expires <= new Date().toISOString().slice(0, 19).replace('T', ' ')) return 'The link finish date has already passed. Pick a later date (or disable the link instead).';
  return { label: str(b.label, 80), opens, expires };
}

const insertForm = (env: Env, id: string, v: Exclude<Awaited<ReturnType<typeof formSettings>>, string>, by: string) =>
  env.DB.prepare('INSERT INTO forms (id, name, title, kind, event_id, layout, submit_status, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, v.name, v.title, v.kind, v.eventId, v.layout, v.submitStatus, by);
const formEventCtx = (v: { kind: string; ev: any }) => ({ kind: v.kind, ev: v.ev });

checkinAdmin.post('/forms', async (c) => {
  const b: any = await c.req.json().catch(() => ({}));
  const v = await formSettings(c.env, b && typeof b === 'object' ? b : {});
  if (typeof v === 'string') return c.json({ error: v }, 400);
  const id = randomSlug(24);
  await insertForm(c.env, id, v, c.get('user').id).run();
  await audit(c.env, actor(c), 'checkin.form-create', `${v.name} (${v.kind}, on submit: ${v.submitStatus})`, clientIp(c), c.get('user').id);
  return c.json({ id });
});
checkinAdmin.patch('/forms/:id', async (c) => {
  const b: any = await c.req.json().catch(() => ({}));
  const id = c.req.param('id');
  const cur = await c.env.DB.prepare('SELECT fields, layout FROM forms WHERE id = ?').bind(id).first<any>();
  if (!cur) return c.json({ error: 'Not found' }, 404);
  const v = await formSettings(c.env, b && typeof b.settings === 'object' && b.settings ? b.settings : {}, linkLayout(cur.layout, cur.fields));
  if (typeof v === 'string') return c.json({ error: v }, 400);
  await c.env.DB.prepare('UPDATE forms SET name = ?, title = ?, kind = ?, event_id = ?, layout = ?, submit_status = ? WHERE id = ?').bind(v.name, v.title, v.kind, v.eventId, v.layout, v.submitStatus, id).run();
  await audit(c.env, actor(c), 'checkin.form-edit', `${v.name} (${v.kind}, on submit: ${v.submitStatus})`, clientIp(c), c.get('user').id);
  return c.json({ ok: true });
});
// Deleting a form leaves its links in place, unassigned (their QR codes then show "not available yet").
checkinAdmin.delete('/forms/:id', async (c) => {
  const id = c.req.param('id');
  await c.env.DB.batch([c.env.DB.prepare('UPDATE checkin_links SET form_id = NULL WHERE form_id = ?').bind(id), c.env.DB.prepare('DELETE FROM forms WHERE id = ?').bind(id)]);
  await audit(c.env, actor(c), 'checkin.form-delete', id.slice(0, 6) + '...', clientIp(c), c.get('user').id);
  return c.json({ ok: true });
});

// A link can be created on its own (no form), or with a form to assign (`form_id`), or with a brand new form built from the same body.
checkinAdmin.post('/links', async (c) => {
  const raw: any = await c.req.json().catch(() => ({}));
  const b = raw && typeof raw === 'object' ? raw : {};
  const by = c.get('user').id;
  let formId: string | null = str(b.form_id, 40) || null, ctx: { kind: string; ev: any } | null = null, newForm: Exclude<Awaited<ReturnType<typeof formSettings>>, string> | null = null;
  if (formId) {
    const f = await c.env.DB.prepare('SELECT kind, event_id FROM forms WHERE id = ?').bind(formId).first<any>();
    if (!f) return c.json({ error: 'That form no longer exists.' }, 400);
    ctx = { kind: f.kind, ev: f.event_id ? await c.env.DB.prepare('SELECT starts_at, ends_at, gate_close_after_min FROM events WHERE id = ?').bind(f.event_id).first<any>() : null };
  } else if (b.layout || b.kind || b.preset) {
    const v = await formSettings(c.env, b);
    if (typeof v === 'string') return c.json({ error: v }, 400);
    newForm = v; ctx = formEventCtx(v); formId = randomSlug(24);
  }
  const v = await linkSettings(c.env, b, ctx, ctx ? 72 : 720);
  if (typeof v === 'string') return c.json({ error: v }, 400);
  const slug = randomSlug(24), label = v.label || newForm?.name || 'Form link';
  const stmts = [];
  if (newForm) stmts.push(insertForm(c.env, formId!, newForm, by));
  stmts.push(c.env.DB.prepare('INSERT INTO checkin_links (slug, label, form_id, opens_at, expires_at, created_by) VALUES (?, ?, ?, ?, ?, ?)').bind(slug, label, formId, v.opens, v.expires, by));
  await c.env.DB.batch(stmts);
  await audit(c.env, actor(c), 'checkin.link-create', `${label} (${formId ? 'form assigned' : 'no form yet'}, until ${v.expires} UTC)`, clientIp(c), by);
  return c.json({ slug, url: `${new URL(c.req.url).origin}/f/${slug}` });
});
checkinAdmin.patch('/links/:slug', async (c) => {
  const raw: any = await c.req.json().catch(() => ({}));
  const b = raw && typeof raw === 'object' ? raw : {};
  const slug = c.req.param('slug'), by = c.get('user').id;
  const cur = SLUG_RE.test(slug) ? await c.env.DB.prepare('SELECT form_id FROM checkin_links WHERE slug = ?').bind(slug).first<{ form_id: string | null }>() : null;
  if (!cur) return c.json({ error: 'Not found' }, 404);
  // Assign, reassign or unassign: the same link and QR code then shows a different form.
  if ('form_id' in b) {
    const formId = str(b.form_id, 40) || null;
    if (formId && !(await c.env.DB.prepare('SELECT 1 FROM forms WHERE id = ?').bind(formId).first())) return c.json({ error: 'That form no longer exists.' }, 400);
    await c.env.DB.prepare('UPDATE checkin_links SET form_id = ? WHERE slug = ?').bind(formId, slug).run();
    await audit(c.env, actor(c), formId ? 'checkin.link-assign' : 'checkin.link-unassign', `${slug.slice(0, 6)}... -> ${formId ? formId.slice(0, 6) + '...' : 'no form'}`, clientIp(c), by);
    return c.json({ ok: true });
  }
  if (b.settings && typeof b.settings === 'object') {
    const st = b.settings;
    let ctx: { kind: string; ev: any } | null = null;
    // Form settings sent with the link (older clients) edit the form this link currently shows.
    if (cur.form_id && (st.layout || st.kind || st.preset)) {
      const f = await c.env.DB.prepare('SELECT fields, layout FROM forms WHERE id = ?').bind(cur.form_id).first<any>();
      const fv = f ? await formSettings(c.env, st, linkLayout(f.layout, f.fields)) : null;
      if (typeof fv === 'string') return c.json({ error: fv }, 400);
      if (fv) {
        ctx = formEventCtx(fv);
        const lv = await linkSettings(c.env, st, ctx, 72);
        if (typeof lv === 'string') return c.json({ error: lv }, 400);
        await c.env.DB.batch([
          c.env.DB.prepare('UPDATE forms SET name = ?, title = ?, kind = ?, event_id = ?, layout = ?, submit_status = ? WHERE id = ?').bind(fv.name, fv.title, fv.kind, fv.eventId, fv.layout, fv.submitStatus, cur.form_id),
          c.env.DB.prepare('UPDATE checkin_links SET label = ?, opens_at = ?, expires_at = ? WHERE slug = ?').bind(lv.label || fv.name, lv.opens, lv.expires, slug),
        ]);
        await audit(c.env, actor(c), 'checkin.link-edit', `${lv.label || fv.name} (until ${lv.expires} UTC)`, clientIp(c), by);
        return c.json({ ok: true });
      }
    }
    if (cur.form_id) {
      const f = await c.env.DB.prepare('SELECT f.kind, e.starts_at, e.ends_at, e.gate_close_after_min FROM forms f LEFT JOIN events e ON e.id = f.event_id WHERE f.id = ?').bind(cur.form_id).first<any>();
      if (f) ctx = { kind: f.kind, ev: f.starts_at ? f : null };
    }
    const lv = await linkSettings(c.env, st, ctx, ctx ? 72 : 720);
    if (typeof lv === 'string') return c.json({ error: lv }, 400);
    await c.env.DB.prepare('UPDATE checkin_links SET label = ?, opens_at = ?, expires_at = ? WHERE slug = ?').bind(lv.label || 'Form link', lv.opens, lv.expires, slug).run();
    await audit(c.env, actor(c), 'checkin.link-edit', `${lv.label || 'Form link'} (until ${lv.expires} UTC)`, clientIp(c), by);
    return c.json({ ok: true });
  }
  await c.env.DB.prepare('UPDATE checkin_links SET active = ? WHERE slug = ?').bind(b.active ? 1 : 0, slug).run();
  await audit(c.env, actor(c), b.active ? 'checkin.link-enable' : 'checkin.link-disable', slug.slice(0, 6) + '...', clientIp(c), by);
  return c.json({ ok: true });
});
// Every form link's QR code in one zip (SVG files), for printing or sending out together.
checkinAdmin.get('/links-qr.zip', async (c) => {
  const rows = (await c.env.DB.prepare('SELECT slug, label FROM checkin_links ORDER BY created_at DESC').all<{ slug: string; label: string }>()).results;
  if (!rows.length) return c.json({ error: 'No form links yet.' }, 404);
  const origin = new URL(c.req.url).origin, used = new Set<string>();
  const files = rows.map((l) => {
    const qr = qrcode(0, 'M');
    qr.addData(`${origin}/f/${l.slug}`);
    qr.make();
    const base = (l.label || '').replace(/[^A-Za-z0-9-]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'form';
    let name = `qr-${base}.svg`, n = 2;
    while (used.has(name)) name = `qr-${base}-${n++}.svg`;
    used.add(name);
    return { name, data: qr.createSvgTag({ cellSize: 10, margin: 40 }) };
  });
  return new Response(zipStore(files), { headers: { 'content-type': 'application/zip', 'content-disposition': 'attachment; filename="form-qr-codes.zip"' } });
});
// QR code for a form link, as SVG (prints sharp at any size). ?download=1 saves it as a file.
checkinAdmin.get('/links/:slug/qr.svg', async (c) => {
  const slug = c.req.param('slug');
  const l = SLUG_RE.test(slug) ? await c.env.DB.prepare('SELECT label FROM checkin_links WHERE slug = ?').bind(slug).first<{ label: string }>() : null;
  if (!l) return c.json({ error: 'Not found' }, 404);
  const qr = qrcode(0, 'M');
  qr.addData(`${new URL(c.req.url).origin}/f/${slug}`);
  qr.make();
  const svg = qr.createSvgTag({ cellSize: 10, margin: 40 }) // 4-module quiet zone;
  const headers: Record<string, string> = { 'content-type': 'image/svg+xml; charset=utf-8' };
  if (c.req.query('download')) headers['content-disposition'] = `attachment; filename="qr-${l.label.replace(/[^A-Za-z0-9-]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'form'}.svg"`;
  return new Response(svg, { headers });
});
// The same QR code as a grid of dark/light modules, so the browser can draw a PNG of any size.
checkinAdmin.get('/links/:slug/qr.json', async (c) => {
  const slug = c.req.param('slug');
  if (!SLUG_RE.test(slug) || !(await c.env.DB.prepare('SELECT 1 FROM checkin_links WHERE slug = ?').bind(slug).first())) return c.json({ error: 'Not found' }, 404);
  const qr = qrcode(0, 'M');
  qr.addData(`${new URL(c.req.url).origin}/f/${slug}`);
  qr.make();
  const n = qr.getModuleCount(), rows: string[] = [];
  for (let r = 0; r < n; r++) { let line = ''; for (let k = 0; k < n; k++) line += qr.isDark(r, k) ? '1' : '0'; rows.push(line); }
  return c.json({ size: n, rows });
});
checkinAdmin.delete('/links/:slug', async (c) => {
  await c.env.DB.prepare('DELETE FROM checkin_links WHERE slug = ?').bind(c.req.param('slug')).run();
  await audit(c.env, actor(c), 'checkin.link-delete', c.req.param('slug').slice(0, 6) + '...', clientIp(c), c.get('user').id);
  return c.json({ ok: true });
});

/** Nightly: drop abandoned "not found" submissions and their ID photos. */
export async function cleanupPending(env: Env) {
  const old = (await env.DB.prepare('SELECT ref, license_r2_key, license_back_r2_key FROM checkin_pending WHERE expires_at < ?').bind(Date.now()).all<{ ref: string; license_r2_key: string | null; license_back_r2_key: string | null }>()).results;
  const keys = old.flatMap((o) => [o.license_r2_key, o.license_back_r2_key]).filter(Boolean) as string[];
  if (keys.length) await env.FILES.delete(keys);
  if (old.length) await env.DB.prepare('DELETE FROM checkin_pending WHERE expires_at < ?').bind(Date.now()).run();
}
