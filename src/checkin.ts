import { Hono } from 'hono';
import type { AppEnv, Env } from './types';
import { actor, audit, clientIp, isEmail, str, throttled } from './util';

/* ============================== shared helpers ============================== */

export const STATUSES = ['approved', 'conditional', 'rejected', 'pending_review'] as const;
const RELS = ['Kid', 'Spouse', 'Parent', 'Uncle/Aunt', 'Relative'];
const TOKEN_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 symbols: no I, O, 0, 1
const SLUG_RE = /^[A-Za-z0-9]{24}$/;
const MAX_LICENCE = 8 * 1024 * 1024;

const digits = (s: string) => s.replace(/\D/g, '');
const name = (v: unknown) => str(v, 60).replace(/[<>]/g, '');

function randomToken(): string {
  // 256 is a multiple of 32, so b % 32 is unbiased.
  return [...crypto.getRandomValues(new Uint8Array(4))].map((b) => TOKEN_CHARS[b % 32]).join('');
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

async function liveLink(env: Env, slug: string) {
  if (!SLUG_RE.test(slug)) return null;
  return env.DB.prepare(`SELECT slug, label FROM checkin_links WHERE slug = ? AND active = 1 AND expires_at > datetime('now')`).bind(slug).first<{ slug: string; label: string }>();
}
export const isLiveLink = async (env: Env, slug: string) => !!(await liveLink(env, slug));

type Guest = { id: string; first_name: string; last_name: string; email: string; phone: string; status: string; token: string; is_primary: number; parent_id: string | null; family_rel: string | null; checked_in: number; license_r2_key: string | null };

/* ============================== public form (no login) ============================== */

export const publicForm = new Hono<AppEnv>();

publicForm.use('/:slug/*', async (c, next) => {
  if (!(await liveLink(c.env, c.req.param('slug')))) return c.json({ error: 'This form link has expired or is not valid.' }, 404);
  await next();
});

type Pending = { fname: string; lname: string; email: string; phone: string; pd: string; guestId?: string; mode: 'licence' | 'apply' | 'review' | 'family' };

/** Form actions go into the same movements log as check-ins (non-check-in action types). */
const logForm = (env: Env, guestId: string, token: string, name: string, action: string, status: string, detail: string) =>
  env.DB.prepare('INSERT INTO gate_logs (guest_id, token, guest_name, action, status_at_time, operator_name, detail) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(guestId, token, name, action, status, 'Guest form', detail).run();

async function newRef(env: Env, slug: string, p: Pending) {
  const ref = randomSlug(32);
  await env.DB.prepare('INSERT INTO checkin_pending (ref, link_slug, data, expires_at) VALUES (?, ?, ?, ?)').bind(ref, slug, JSON.stringify(p), Date.now() + 60 * 60_000).run();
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

/** Validates the whole family (names, ages, every required licence) before anything is written. */
async function readFamily(f: FormData): Promise<{ fam: FamilyIn[]; photos: (Photos | null)[] } | string> {
  const fam = parseFamily(f);
  if (typeof fam === 'string') return fam;
  const photos: (Photos | null)[] = [];
  for (let i = 0; i < fam.length; i++) {
    if (!fam[i].needsLicence) { photos.push(null); continue; }
    const ph = await readLicence(f, `family_${i}`, `${fam[i].fname}'s`);
    if (typeof ph === 'string') return ph;
    photos.push(ph);
  }
  return { fam, photos };
}

/** Stores validated family members (always pending review, never inheriting an approval) with their licences. */
async function addFamily(env: Env, v: { fam: FamilyIn[]; photos: (Photos | null)[] }, slug: string, parent: { id: string; email: string; phone: string; pd: string }) {
  const now = new Date().toISOString();
  for (let i = 0; i < v.fam.length; i++) {
    const m = v.fam[i];
    const keys = v.photos[i] ? await putLicence(env, v.photos[i]!) : null;
    const ex = await env.DB.prepare('SELECT id, license_r2_key, license_back_r2_key FROM guests WHERE parent_id = ? AND lower(first_name) = ? AND lower(last_name) = ?').bind(parent.id, m.fname.toLowerCase(), m.lname.toLowerCase()).first<any>();
    if (ex) {
      if (keys) {
        await env.DB.prepare(`UPDATE guests SET license_r2_key = ?, license_back_r2_key = ?, age = ?, updated_at = datetime('now') WHERE id = ?`).bind(keys.front, keys.back, m.age, ex.id).run();
        const old = [ex.license_r2_key, ex.license_back_r2_key].filter(Boolean);
        if (old.length) await env.FILES.delete(old);
      }
      continue;
    }
    const g = await insertGuest(env, { first_name: m.fname, last_name: m.lname, email: parent.email, phone: parent.phone, phone_digits: parent.pd, status: 'pending_review', is_primary: 0, parent_id: parent.id, family_rel: m.rel, age: m.age, license_r2_key: keys?.front ?? null, license_back_r2_key: keys?.back ?? null, source: 'family', link_slug: slug, terms_accepted_at: now });
    await logForm(env, g.id, g.token, `${m.fname} ${m.lname}`, 'FAMILY ADDED', 'pending_review', `${m.rel}${m.age !== null ? ', age ' + m.age : ''}`);
  }
}

/** What the guest sees once identity and licence are settled. Rejected is never shown: it asks for more information. */
async function outcome(env: Env, slug: string, g: Guest, p: Pending) {
  if (g.status === 'rejected') return { result: 'more_info', ref: await newRef(env, slug, { ...p, guestId: g.id, mode: 'review' }) };
  if (g.status === 'conditional') return { result: 'conditional', name: `${g.first_name} ${g.last_name}` };
  if (g.status === 'pending_review') return { result: 'pending' };
  const fam = (await env.DB.prepare('SELECT first_name, last_name, token, family_rel, status FROM guests WHERE parent_id = ? ORDER BY created_at').bind(g.id).all<any>()).results;
  const members = [{ name: `${g.first_name} ${g.last_name}`, token: g.token, rel: 'Primary', status: 'approved' }]
    .concat(fam.map((r) => ({ name: `${r.first_name} ${r.last_name}`, token: r.status === 'approved' ? r.token : '', rel: r.family_rel || 'Relative', status: r.status })));
  return { result: 'approved', members, ref: await newRef(env, slug, { ...p, guestId: g.id, mode: 'family' }) };
}

// Page 1: identity + mandatory consent. No photos here.
publicForm.post('/:slug/lookup', async (c) => {
  const env = c.env, ip = clientIp(c), slug = c.req.param('slug');
  if (await throttled(env, `pub:${ip}`, 12, 600)) return c.json({ error: 'Too many attempts from this device. Please wait 10 minutes.' }, 429);
  const b: any = await c.req.json().catch(() => null);
  if (!b || str(b.website, 100)) return c.json({ error: 'Invalid form.' }, 400); // honeypot
  const fname = name(b.fname), lname = name(b.lname);
  const email = str(b.email, 254).toLowerCase(), phone = str(b.phone, 30), pd = digits(phone);
  if (!fname || !lname) return c.json({ error: 'Enter your first and last name.' }, 400);
  if (!isEmail(email)) return c.json({ error: 'Enter a valid email address.' }, 400);
  if (pd.length < 8 || pd.length > 15) return c.json({ error: 'Enter a valid phone number.' }, 400);
  if (b.terms !== true || b.truth !== true) return c.json({ error: 'You must accept the Conditions of Entry and confirm your details are accurate.' }, 400);
  await env.DB.prepare('UPDATE checkin_links SET submissions = submissions + 1 WHERE slug = ?').bind(slug).run();

  // Strict match: first AND last name, plus the same email or phone.
  const g = await env.DB.prepare(
    `SELECT * FROM guests WHERE lower(first_name) = ? AND lower(last_name) = ? AND (email = ? OR (phone_digits != '' AND phone_digits = ?)) ORDER BY is_primary DESC, created_at LIMIT 1`,
  ).bind(fname.toLowerCase(), lname.toLowerCase(), email, pd).first<Guest & { license_back_r2_key: string | null }>();
  const p: Pending = { fname, lname, email, phone, pd, mode: 'apply' };
  const consent = `Conditions of Entry accepted; details confirmed accurate (${email})`;
  if (!g) {
    await logForm(env, '', '', `${fname} ${lname}`, 'FORM SUBMITTED', 'not found', consent);
    return c.json({ result: 'more_info', ref: await newRef(env, slug, p) });
  }
  await env.DB.prepare(`UPDATE guests SET terms_accepted_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`).bind(g.id).run();
  await logForm(env, g.id, g.token, `${g.first_name} ${g.last_name}`, 'FORM SUBMITTED', g.status, consent);
  if (!g.license_r2_key || !g.license_back_r2_key) return c.json({ result: 'need_licence', ref: await newRef(env, slug, { ...p, guestId: g.id, mode: 'licence' }) });
  return c.json(await outcome(env, slug, g, p));
});

// Matched person with no licence on file: front + back on their own page before any result.
publicForm.post('/:slug/licence', async (c) => {
  const env = c.env, slug = c.req.param('slug');
  if (await throttled(env, `public:${clientIp(c)}`, 12, 600)) return c.json({ error: 'Too many attempts from this device. Please wait 10 minutes.' }, 429);
  let f: FormData;
  try { f = await c.req.formData(); } catch { return c.json({ error: 'Invalid form.' }, 400); }
  const ref = str(f.get('ref'), 40);
  const p = await takeRef(env, slug, ref, ['licence']);
  if (!p) return c.json({ error: 'This step has timed out. Please start again.' }, 400);
  const ph = await readLicence(f, 'licence', 'your');
  if (typeof ph === 'string') return c.json({ error: ph }, 400);
  const keys = await putLicence(env, ph);
  const g = await env.DB.prepare('SELECT * FROM guests WHERE id = ?').bind(p.guestId).first<Guest & { license_back_r2_key: string | null }>();
  if (!g) return c.json({ error: 'Please start again.' }, 400);
  const old = [g.license_r2_key, g.license_back_r2_key].filter(Boolean) as string[];
  await env.DB.prepare(`UPDATE guests SET license_r2_key = ?, license_back_r2_key = ?, updated_at = datetime('now') WHERE id = ?`).bind(keys.front, keys.back, g.id).run();
  if (old.length) await env.FILES.delete(old);
  await dropRef(env, ref);
  await logForm(env, g.id, g.token, `${g.first_name} ${g.last_name}`, 'LICENCE UPLOADED', g.status, 'Front and back');
  return c.json(await outcome(env, slug, g, p));
});

// More-information page: new applicants, and flagged people (who are asked for more instead of being told).
publicForm.post('/:slug/apply', async (c) => {
  const env = c.env, ip = clientIp(c), slug = c.req.param('slug');
  if (await throttled(env, `pubapply:${ip}`, 6, 600)) return c.json({ error: 'Too many attempts from this device. Please wait 10 minutes.' }, 429);
  let f: FormData;
  try { f = await c.req.formData(); } catch { return c.json({ error: 'Invalid form.' }, 400); }
  if (str(f.get('website'), 100)) return c.json({ error: 'Invalid form.' }, 400);
  const ref = str(f.get('ref'), 40);
  const p = await takeRef(env, slug, ref, ['apply', 'review']);
  if (!p) return c.json({ error: 'This application has timed out. Please start again.' }, 400);
  const residence = str(f.get('residence'), 120);
  if (!residence) return c.json({ error: 'Please enter your place of residence.' }, 400);
  // Validate every file (applicant + family) before writing anything, so a bad photo leaves no half-saved application.
  const own = await readLicence(f, 'licence', 'your');
  if (typeof own === 'string') return c.json({ error: own }, 400);
  const fv = await readFamily(f);
  if (typeof fv === 'string') return c.json({ error: fv }, 400);
  const keys = await putLicence(env, own);
  const info = {
    social_handle: str(f.get('social'), 80), residence, community: str(f.get('community'), 120),
    verifier_first_name: name(f.get('verifier_fname')), verifier_last_name: name(f.get('verifier_lname')), accompanying: str(f.get('accompanying'), 500),
  };
  let gid: string, token: string, status: string;
  if (p.mode === 'review' && p.guestId) {
    // Flagged person: keep their status, attach the new information and photos for staff to review.
    const g = await env.DB.prepare('SELECT * FROM guests WHERE id = ?').bind(p.guestId).first<any>();
    if (!g) return c.json({ error: 'Please start again.' }, 400);
    const old = [g.license_r2_key, g.license_back_r2_key].filter(Boolean);
    await env.DB.prepare(`UPDATE guests SET social_handle = ?, residence = ?, community = ?, verifier_first_name = ?, verifier_last_name = ?, accompanying = ?, license_r2_key = ?, license_back_r2_key = ?, updated_at = datetime('now') WHERE id = ?`)
      .bind(info.social_handle, info.residence, info.community, info.verifier_first_name, info.verifier_last_name, info.accompanying, keys.front, keys.back, g.id).run();
    if (old.length) await env.FILES.delete(old);
    await env.DB.prepare('INSERT INTO guest_notes (guest_id, author_name, body) VALUES (?, ?, ?)').bind(g.id, 'Guest form', 'More information submitted by the guest (status unchanged).').run();
    gid = g.id; token = g.token; status = g.status;
  } else {
    const g = await insertGuest(env, { first_name: p.fname, last_name: p.lname, email: p.email, phone: p.phone, phone_digits: p.pd, status: 'pending_review', is_primary: 1, ...info, license_r2_key: keys.front, license_back_r2_key: keys.back, source: 'form', link_slug: slug, terms_accepted_at: new Date().toISOString() });
    gid = g.id; token = g.token; status = 'pending_review';
  }
  await dropRef(env, ref);
  await addFamily(env, fv, slug, { id: gid, email: p.email, phone: p.phone, pd: p.pd });
  await logForm(env, gid, token, `${p.fname} ${p.lname}`, 'MORE INFO SUBMITTED', status, `Licence front+back${fv.fam.length ? `; ${fv.fam.length} family member(s)` : ''}`);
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
  const fv = await readFamily(f);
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
const recent = async (env: Env, limit: number, eventId = '') =>
  (await env.DB.prepare(`SELECT id, timestamp, token, guest_name, action, status_at_time, operator_name FROM gate_logs WHERE action IN ('CHECK IN', 'CHECK OUT', 'DENIED') ${eventId ? 'AND event_id = ?' : ''} ORDER BY id DESC LIMIT ?`).bind(...(eventId ? [eventId, limit] : [limit])).all()).results;

gate.get('/stats', async (c) => c.json({ ...(await gateStats(c.env, c.get('event')?.id)), event: c.get('event') }));
gate.get('/recent', async (c) => c.json({ rows: await recent(c.env, 10, c.get('event')?.id) }));

gate.get('/search', async (c) => {
  const q = str(c.req.query('q'), 60).toLowerCase();
  if (q.length < 2) return c.json({ rows: [] });
  const like = `%${q.replace(/[%_\\]/g, (m) => '\\' + m)}%`;
  const r = await c.env.DB.prepare(
    `SELECT first_name, last_name, token, status, checked_in FROM guests WHERE lower(first_name || ' ' || last_name) LIKE ? ESCAPE '\\' ORDER BY last_name, first_name LIMIT 25`,
  ).bind(like).all();
  return c.json({ rows: r.results });
});

// Full picture of one attendee for the gate: status, contact, whole family group, notes, ID photo flags.
gate.get('/guest/:token', async (c) => {
  const code = c.req.param('token').toUpperCase();
  if (!/^[A-Z0-9]{4}$/.test(code)) return c.json({ error: 'Bad code' }, 400);
  const g = await c.env.DB.prepare('SELECT * FROM guests WHERE token = ?').bind(code).first<any>();
  if (!g) return c.json({ error: 'Not found' }, 404);
  const head = g.parent_id || g.id; // the primary of this group
  const group = (await c.env.DB.prepare(
    `SELECT id, first_name, last_name, token, status, checked_in, is_primary, family_rel FROM guests WHERE id = ? OR parent_id = ? ORDER BY is_primary DESC, created_at`,
  ).bind(head, head).all()).results;
  const { license_r2_key, license_back_r2_key, phone_digits, link_slug, source, ...rest } = g;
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
  if (!/^[A-Z0-9]{4}$/.test(code)) return c.json({ tone: 'warn', message: 'Please enter a valid 4-character code.' });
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
            p.first_name AS parent_first, p.last_name AS parent_last, p.token AS parent_token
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
  return c.json({ guest: { ...rest, has_front: !!license_r2_key, has_back: !!license_back_r2_key, has_licence: !!(license_r2_key && license_back_r2_key) }, family, voucher, voucher_name: vn, notes });
});

checkinAdmin.get('/guests/:id/licence', async (c) => licenceResponse(c, 'id', c.req.param('id')));

checkinAdmin.get('/guests/:id/notes', async (c) => c.json({ notes: await listNotes(c.env, c.req.param('id')) }));
checkinAdmin.post('/guests/:id/notes', async (c) => addNote(c, c.req.param('id')));
checkinAdmin.delete('/guests/:id/notes/:note', async (c) => {
  await c.env.DB.prepare('DELETE FROM guest_notes WHERE id = ? AND guest_id = ?').bind(Number(c.req.param('note')), c.req.param('id')).run();
  await audit(c.env, actor(c), 'checkin.note-delete', c.req.param('note'), clientIp(c), c.get('user').id);
  return c.json({ ok: true });
});

checkinAdmin.patch('/guests/:id', async (c) => {
  const b: any = await c.req.json().catch(() => ({}));
  if (!STATUSES.includes(b.status)) return c.json({ error: 'Bad status' }, 400);
  const id = c.req.param('id');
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
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE guests SET parent_id = NULL WHERE parent_id = ?').bind(id),
    c.env.DB.prepare('DELETE FROM guests WHERE id = ?').bind(id),
  ]);
  const photos = [g.license_r2_key, g.license_back_r2_key].filter(Boolean);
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
  if (q) { where.push(`(lower(guest_name) LIKE ? ESCAPE '\\' OR lower(token) LIKE ? ESCAPE '\\' OR lower(coalesce(detail, '')) LIKE ? ESCAPE '\\')`); const like = `%${q.replace(/[%_\\]/g, (m) => '\\' + m)}%`; args.push(like, like, like); }
  const action = str(c.req.query('action'), 30).toUpperCase();
  if (action) { where.push('action = ?'); args.push(action); }
  const from = str(c.req.query('from'), 10), to = str(c.req.query('to'), 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(from)) { where.push('timestamp >= ?'); args.push(from); }
  if (/^\d{4}-\d{2}-\d{2}$/.test(to)) { where.push(`timestamp < date(?, '+1 day')`); args.push(to); }
  const r = await c.env.DB.prepare(`SELECT id, timestamp, token, guest_name, action, status_at_time, operator_name, detail FROM gate_logs ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT 2000`).bind(...args).all();
  return c.json({ rows: r.results, actions: ['CHECK IN', 'CHECK OUT', 'DENIED', 'FORM SUBMITTED', 'LICENCE UPLOADED', 'MORE INFO SUBMITTED', 'FAMILY ADDED'] });
});

checkinAdmin.get('/links', async (c) => {
  const r = await c.env.DB.prepare(`SELECT slug, label, expires_at, active, submissions, created_at, (active = 1 AND expires_at > datetime('now')) AS live FROM checkin_links ORDER BY created_at DESC`).all();
  return c.json({ rows: r.results });
});
checkinAdmin.post('/links', async (c) => {
  const b: any = await c.req.json().catch(() => ({}));
  const label = str(b.label, 80) || 'Guest form';
  const hours = Math.min(Math.max(Number(b.hours) || 72, 1), 24 * 60);
  const slug = randomSlug(24);
  await c.env.DB.prepare(`INSERT INTO checkin_links (slug, label, expires_at, created_by) VALUES (?, ?, datetime('now', ?), ?)`).bind(slug, label, `+${Math.round(hours)} hours`, c.get('user').id).run();
  await audit(c.env, actor(c), 'checkin.link-create', `${label} (${hours}h)`, clientIp(c), c.get('user').id);
  return c.json({ slug, url: `${new URL(c.req.url).origin}/f/${slug}` });
});
checkinAdmin.patch('/links/:slug', async (c) => {
  const b: any = await c.req.json().catch(() => ({}));
  await c.env.DB.prepare('UPDATE checkin_links SET active = ? WHERE slug = ?').bind(b.active ? 1 : 0, c.req.param('slug')).run();
  await audit(c.env, actor(c), b.active ? 'checkin.link-enable' : 'checkin.link-disable', c.req.param('slug').slice(0, 6) + '...', clientIp(c), c.get('user').id);
  return c.json({ ok: true });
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
