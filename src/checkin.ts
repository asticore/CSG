import { Hono } from 'hono';
import type { AppEnv, Env } from './types';
import { actor, audit, clientIp, isEmail, str, throttled } from './util';
import { BASIC_FORM, DEFAULT_CONDITIONS, FULL_FORM, hasMorePage, parseFields, type FormConfig } from './forms';
import qrcode from 'qrcode-generator';

/* ============================== shared helpers ============================== */

export const STATUSES = ['approved', 'conditional', 'rejected', 'pending_review'] as const;
export const SCREENING = ['', 'cleared', 'flagged'];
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

type Link = { slug: string; label: string; kind: string; event_id: string | null; fields: FormConfig };
const LIVE_SQL = `active = 1 AND expires_at > datetime('now') AND (opens_at IS NULL OR opens_at <= datetime('now'))`;

async function liveLink(env: Env, slug: string): Promise<Link | null> {
  if (!SLUG_RE.test(slug)) return null;
  const r = await env.DB.prepare(`SELECT slug, label, kind, event_id, fields FROM checkin_links WHERE slug = ? AND ${LIVE_SQL}`).bind(slug).first<any>();
  return r ? { ...r, fields: parseFields(r.fields) } : null;
}
/** live = open now; soon = enabled but its opening time has not come yet; dead = expired, disabled or unknown. */
export async function linkState(env: Env, slug: string): Promise<'live' | 'soon' | 'dead'> {
  if (!SLUG_RE.test(slug)) return 'dead';
  const r = await env.DB.prepare(`SELECT ${LIVE_SQL} AS live, (active = 1 AND expires_at > datetime('now')) AS ok FROM checkin_links WHERE slug = ?`).bind(slug).first<{ live: number; ok: number }>();
  return !r || !r.ok ? 'dead' : r.live ? 'live' : 'soon';
}
export const isLiveLink = async (env: Env, slug: string) => (await linkState(env, slug)) !== 'dead';

/** Records that a guest came through a form; new information means they need screening again (unless already flagged). */
async function markForm(env: Env, guestId: string, slug: string, rescreen: boolean) {
  const stmts = [env.DB.prepare(`INSERT INTO guest_forms (guest_id, link_slug) VALUES (?, ?) ON CONFLICT (guest_id, link_slug) DO UPDATE SET last_at = datetime('now')`).bind(guestId, slug)];
  if (rescreen) stmts.push(env.DB.prepare(`UPDATE guests SET screening = '', screening_by = NULL, screening_at = NULL WHERE id = ? AND screening = 'cleared'`).bind(guestId));
  await env.DB.batch(stmts);
}

type Guest = { id: string; first_name: string; last_name: string; email: string; phone: string; status: string; screening?: string; token: string; is_primary: number; parent_id: string | null; family_rel: string | null; checked_in: number; license_r2_key: string | null };

/* ============================== public form (no login) ============================== */

export const publicForm = new Hono<AppEnv>();

// What the form page needs to draw itself: event, purpose, chosen fields, Conditions of Entry. Works before the link opens.
publicForm.get('/:slug/config', async (c) => {
  const slug = c.req.param('slug'), state = await linkState(c.env, slug);
  if (state === 'dead') return c.json({ error: 'This form link has expired or is not valid.' }, 404);
  const l = await c.env.DB.prepare('SELECT label, kind, event_id, fields, opens_at, expires_at FROM checkin_links WHERE slug = ?').bind(slug).first<any>();
  const ev = l.event_id ? await c.env.DB.prepare('SELECT name, site, starts_at, ends_at, conditions FROM events WHERE id = ?').bind(l.event_id).first<any>() : null;
  return c.json({
    state, kind: l.kind, fields: parseFields(l.fields), opens_at: l.opens_at, expires_at: l.expires_at,
    event: ev ? { name: ev.name, site: ev.site, starts_at: ev.starts_at, ends_at: ev.ends_at } : null,
    conditions: ev?.conditions || DEFAULT_CONDITIONS, custom_conditions: !!ev?.conditions,
  });
});

publicForm.use('/:slug/*', async (c, next) => {
  if (c.req.path.endsWith('/config')) return next();
  const l = await liveLink(c.env, c.req.param('slug'));
  if (!l) return c.json({ error: 'This form link has expired or is not valid.' }, 404);
  c.set('link', l);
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
/** Licence photos as the form's licence setting asks: required, optional (both sides or none), or not asked (null). */
async function licenceFor(mode: FormConfig['licence'], f: FormData, prefix: string, who: string): Promise<Photos | string | null> {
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

/** Validates the whole family (names, ages, every required licence) before anything is written. */
async function readFamily(f: FormData, F: FormConfig): Promise<{ fam: FamilyIn[]; photos: (Photos | null)[] } | string> {
  if (F.family === 'off') return { fam: [], photos: [] };
  const fam = parseFamily(f);
  if (typeof fam === 'string') return fam;
  const photos: (Photos | null)[] = [];
  for (let i = 0; i < fam.length; i++) {
    if (!fam[i].needsLicence) { photos.push(null); continue; }
    const ph = await licenceFor(F.licence, f, `family_${i}`, `${fam[i].fname}'s`);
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
    await markForm(env, g.id, slug, false);
    await logForm(env, g.id, g.token, `${m.fname} ${m.lname}`, 'FAMILY ADDED', 'pending_review', `${m.rel}${m.age !== null ? ', age ' + m.age : ''}`);
  }
}

/** What the guest sees once identity and licence are settled. Rejected is never shown: it asks for more information. */
async function outcome(env: Env, slug: string, g: Guest, p: Pending, F: FormConfig) {
  if (g.status === 'rejected') return hasMorePage(F) ? { result: 'more_info', ref: await newRef(env, slug, { ...p, guestId: g.id, mode: 'review' }) } : { result: 'pending' };
  if (g.status === 'conditional') return { result: 'conditional', name: `${g.first_name} ${g.last_name}` };
  if (g.status === 'pending_review') return { result: 'pending' };
  const fam = (await env.DB.prepare('SELECT first_name, last_name, token, family_rel, status FROM guests WHERE parent_id = ? ORDER BY created_at').bind(g.id).all<any>()).results;
  const members = [{ name: `${g.first_name} ${g.last_name}`, token: g.token, rel: 'Primary', status: 'approved' }]
    .concat(fam.map((r) => ({ name: `${r.first_name} ${r.last_name}`, token: r.status === 'approved' ? r.token : '', rel: r.family_rel || 'Relative', status: r.status })));
  return { result: 'approved', members, ref: F.family === 'off' ? null : await newRef(env, slug, { ...p, guestId: g.id, mode: 'family' }) };
}

// Page 1: identity + mandatory consent. No photos here.
publicForm.post('/:slug/lookup', async (c) => {
  const env = c.env, ip = clientIp(c), slug = c.req.param('slug'), F = c.get('link').fields;
  if (await throttled(env, `pub:${ip}`, 12, 600)) return c.json({ error: 'Too many attempts from this device. Please wait 10 minutes.' }, 429);
  const b: any = await c.req.json().catch(() => null);
  if (!b || str(b.website, 100)) return c.json({ error: 'Invalid form.' }, 400); // honeypot
  const fname = name(b.fname), lname = name(b.lname);
  const email = str(b.email, 254).toLowerCase(), phone = F.phone === 'off' ? '' : str(b.phone, 30), pd = digits(phone);
  if (!fname || !lname) return c.json({ error: 'Enter your first and last name.' }, 400);
  if (!isEmail(email)) return c.json({ error: 'Enter a valid email address.' }, 400);
  if ((F.phone === 'required' || pd) && (pd.length < 8 || pd.length > 15)) return c.json({ error: 'Enter a valid phone number.' }, 400);
  if (b.terms !== true || b.truth !== true) return c.json({ error: 'You must accept the Conditions of Entry and confirm your details are accurate.' }, 400);
  await env.DB.prepare('UPDATE checkin_links SET submissions = submissions + 1 WHERE slug = ?').bind(slug).run();

  // Strict match: first AND last name, plus the same email or phone.
  const g = await env.DB.prepare(
    `SELECT * FROM guests WHERE lower(first_name) = ? AND lower(last_name) = ? AND (email = ? OR (phone_digits != '' AND phone_digits = ?)) ORDER BY is_primary DESC, created_at LIMIT 1`,
  ).bind(fname.toLowerCase(), lname.toLowerCase(), email, pd).first<Guest & { license_back_r2_key: string | null }>();
  const p: Pending = { fname, lname, email, phone, pd, mode: 'apply' };
  const consent = `Conditions of Entry accepted; details confirmed accurate (${email})`;
  if (!g) {
    if (!hasMorePage(F)) {
      // Basic form: these details are the whole application.
      const ng = await insertGuest(env, { first_name: fname, last_name: lname, email, phone, phone_digits: pd, status: 'pending_review', is_primary: 1, source: 'form', link_slug: slug, terms_accepted_at: new Date().toISOString() });
      await markForm(env, ng.id, slug, false);
      await logForm(env, ng.id, ng.token, `${fname} ${lname}`, 'FORM SUBMITTED', 'pending_review', `${consent}; new applicant`);
      return c.json({ result: 'received' });
    }
    await logForm(env, '', '', `${fname} ${lname}`, 'FORM SUBMITTED', 'not found', consent);
    return c.json({ result: 'more_info', ref: await newRef(env, slug, p) });
  }
  await env.DB.prepare(`UPDATE guests SET terms_accepted_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`).bind(g.id).run();
  await markForm(env, g.id, slug, false);
  await logForm(env, g.id, g.token, `${g.first_name} ${g.last_name}`, 'FORM SUBMITTED', g.status, consent);
  if (F.licence === 'required' && (!g.license_r2_key || !g.license_back_r2_key)) return c.json({ result: 'need_licence', ref: await newRef(env, slug, { ...p, guestId: g.id, mode: 'licence' }) });
  return c.json(await outcome(env, slug, g, p, F));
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
  await markForm(env, g.id, slug, true);
  await logForm(env, g.id, g.token, `${g.first_name} ${g.last_name}`, 'LICENCE UPLOADED', g.status, 'Front and back');
  return c.json(await outcome(env, slug, g, p, c.get('link').fields));
});

// More-information page: new applicants, and flagged people (who are asked for more instead of being told).
publicForm.post('/:slug/apply', async (c) => {
  const env = c.env, ip = clientIp(c), slug = c.req.param('slug'), F = c.get('link').fields;
  if (await throttled(env, `pubapply:${ip}`, 6, 600)) return c.json({ error: 'Too many attempts from this device. Please wait 10 minutes.' }, 429);
  let f: FormData;
  try { f = await c.req.formData(); } catch { return c.json({ error: 'Invalid form.' }, 400); }
  if (str(f.get('website'), 100)) return c.json({ error: 'Invalid form.' }, 400);
  const ref = str(f.get('ref'), 40);
  const p = await takeRef(env, slug, ref, ['apply', 'review']);
  if (!p) return c.json({ error: 'This application has timed out. Please start again.' }, 400);
  const residence = F.residence === 'off' ? '' : str(f.get('residence'), 120);
  if (F.residence === 'required' && !residence) return c.json({ error: 'Please enter your place of residence.' }, 400);
  // Validate every file (applicant + family) before writing anything, so a bad photo leaves no half-saved application.
  const own = await licenceFor(F.licence, f, 'licence', 'your');
  if (typeof own === 'string') return c.json({ error: own }, 400);
  const fv = await readFamily(f, F);
  if (typeof fv === 'string') return c.json({ error: fv }, 400);
  const keys = own ? await putLicence(env, own) : null;
  // Only the fields this form asks for; the rest are left as they are.
  const info: Record<string, string> = {};
  if (F.social !== 'off') info.social_handle = str(f.get('social'), 80);
  if (F.residence !== 'off') info.residence = residence;
  if (F.community !== 'off') info.community = str(f.get('community'), 120);
  if (F.voucher !== 'off') { info.verifier_first_name = name(f.get('verifier_fname')); info.verifier_last_name = name(f.get('verifier_lname')); }
  if (F.notes !== 'off') info.accompanying = str(f.get('accompanying'), 500);
  if (keys) { info.license_r2_key = keys.front; info.license_back_r2_key = keys.back; }
  let gid: string, token: string, status: string;
  if (p.mode === 'review' && p.guestId) {
    // Flagged person: keep their status, attach the new information and photos for staff to review.
    const g = await env.DB.prepare('SELECT * FROM guests WHERE id = ?').bind(p.guestId).first<any>();
    if (!g) return c.json({ error: 'Please start again.' }, 400);
    const cols = Object.keys(info);
    if (cols.length) await env.DB.prepare(`UPDATE guests SET ${cols.map((k) => `${k} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`).bind(...cols.map((k) => info[k]), g.id).run();
    const old = keys ? [g.license_r2_key, g.license_back_r2_key].filter(Boolean) : [];
    if (old.length) await env.FILES.delete(old);
    await env.DB.prepare('INSERT INTO guest_notes (guest_id, author_name, body) VALUES (?, ?, ?)').bind(g.id, 'Guest form', 'More information submitted by the guest (status unchanged).').run();
    gid = g.id; token = g.token; status = g.status;
  } else {
    const g = await insertGuest(env, { first_name: p.fname, last_name: p.lname, email: p.email, phone: p.phone, phone_digits: p.pd, status: 'pending_review', is_primary: 1, ...info, source: 'form', link_slug: slug, terms_accepted_at: new Date().toISOString() });
    gid = g.id; token = g.token; status = 'pending_review';
  }
  await dropRef(env, ref);
  await markForm(env, gid, slug, true);
  await addFamily(env, fv, slug, { id: gid, email: p.email, phone: p.phone, pd: p.pd });
  const what = [keys ? 'Licence front+back' : 'Details', fv.fam.length ? `${fv.fam.length} family member(s)` : ''].filter(Boolean).join('; ');
  await logForm(env, gid, token, `${p.fname} ${p.lname}`, 'MORE INFO SUBMITTED', status, what);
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
  const F = c.get('link').fields;
  if (F.family === 'off') return c.json({ error: 'This form does not take family members.' }, 400);
  const fv = await readFamily(f, F);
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
            g.screening, g.screening_by, g.screening_at, (SELECT group_concat(f.link_slug) FROM guest_forms f WHERE f.guest_id = g.id) AS forms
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
  const forms = (await env.DB.prepare(`SELECT f.link_slug, f.first_at, f.last_at, l.label, l.kind, e.name AS event_name FROM guest_forms f LEFT JOIN checkin_links l ON l.slug = f.link_slug LEFT JOIN events e ON e.id = l.event_id WHERE f.guest_id = ? ORDER BY f.last_at DESC`).bind(id).all()).results
    .map((r: any) => ({ label: r.label || 'Deleted link', kind: r.kind, event_name: r.event_name, first_at: r.first_at, last_at: r.last_at }));
  return c.json({ guest: { ...rest, has_front: !!license_r2_key, has_back: !!license_back_r2_key, has_licence: !!(license_r2_key && license_back_r2_key) }, family, voucher, voucher_name: vn, notes, forms });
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

// Events to attach a form link to (recent and upcoming), for people with the check-in page.
checkinAdmin.get('/events', async (c) => {
  const r = await c.env.DB.prepare('SELECT id, name, site, starts_at, ends_at FROM events WHERE ends_at >= ? ORDER BY starts_at LIMIT 300').bind(new Date(Date.now() - 30 * 86400_000).toISOString()).all();
  return c.json({ rows: r.results, presets: { basic: BASIC_FORM, full: FULL_FORM } });
});

checkinAdmin.get('/links', async (c) => {
  const r = await c.env.DB.prepare(
    `SELECT l.slug, l.label, l.kind, l.event_id, e.name AS event_name, l.fields, l.opens_at, l.expires_at, l.active, l.submissions, l.created_at,
            (l.active = 1 AND l.expires_at > datetime('now') AND (l.opens_at IS NULL OR l.opens_at <= datetime('now'))) AS live,
            (l.active = 1 AND l.opens_at > datetime('now')) AS soon,
            (SELECT COUNT(*) FROM guest_forms f WHERE f.link_slug = l.slug) AS people,
            (SELECT COUNT(*) FROM guest_forms f JOIN guests g ON g.id = f.guest_id WHERE f.link_slug = l.slug AND g.screening = '') AS unscreened,
            (SELECT COUNT(*) FROM guest_forms f JOIN guests g ON g.id = f.guest_id WHERE f.link_slug = l.slug AND g.screening = 'flagged') AS flagged
       FROM checkin_links l LEFT JOIN events e ON e.id = l.event_id ORDER BY l.created_at DESC`,
  ).all<any>();
  return c.json({ rows: r.results.map((l) => ({ ...l, fields: parseFields(l.fields) })) });
});

/** ISO time -> SQLite datetime text (UTC), or null. */
const sqlTime = (v: unknown) => { const d = new Date(String(v ?? '')); return v && !isNaN(d.getTime()) ? d.toISOString().slice(0, 19).replace('T', ' ') : null; };

/** Validates a link's settings from the admin form. */
async function linkSettings(env: Env, b: any) {
  const kind = b.kind === 'precheck' ? 'precheck' : 'gate';
  const eventId = str(b.event_id, 40) || null;
  const ev = eventId ? await env.DB.prepare('SELECT starts_at, ends_at, gate_close_after_min FROM events WHERE id = ?').bind(eventId).first<any>() : null;
  if (eventId && !ev) return 'Event not found.';
  const fields = parseFields(b.fields === 'basic' ? BASIC_FORM : b.fields === 'full' ? FULL_FORM : b.fields);
  const opens = b.opens_at ? sqlTime(b.opens_at) : null;
  if (b.opens_at && !opens) return 'Check the opening time.';
  let expires = b.expires_at ? sqlTime(b.expires_at) : null;
  if (b.expires_at && !expires) return 'Check the closing time.';
  // No closing time: a pre-check form closes when the event starts; an on-the-day form when the gate closes.
  if (!expires && ev) expires = sqlTime(kind === 'precheck' ? ev.starts_at : new Date(Date.parse(ev.ends_at) + (ev.gate_close_after_min || 0) * 60_000).toISOString());
  if (!expires) {
    const hours = Math.min(Math.max(Number(b.hours) || 72, 1), 24 * 60);
    expires = new Date(Date.now() + hours * 3600_000).toISOString().slice(0, 19).replace('T', ' ');
  }
  if (opens && opens >= expires) return 'The closing time must be after the opening time.';
  if (expires <= new Date().toISOString().slice(0, 19).replace('T', ' ')) return 'The closing time has already passed. Pick a later time (or disable the link instead).';
  return { label: str(b.label, 80) || (kind === 'precheck' ? 'Pre-check form' : 'Guest form'), kind, eventId, fields: JSON.stringify(fields), opens, expires };
}

checkinAdmin.post('/links', async (c) => {
  const b: any = await c.req.json().catch(() => ({}));
  const v = await linkSettings(c.env, b);
  if (typeof v === 'string') return c.json({ error: v }, 400);
  const slug = randomSlug(24);
  await c.env.DB.prepare(`INSERT INTO checkin_links (slug, label, kind, event_id, fields, opens_at, expires_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(slug, v.label, v.kind, v.eventId, v.fields, v.opens, v.expires, c.get('user').id).run();
  await audit(c.env, actor(c), 'checkin.link-create', `${v.label} (${v.kind}, until ${v.expires} UTC)`, clientIp(c), c.get('user').id);
  return c.json({ slug, url: `${new URL(c.req.url).origin}/f/${slug}` });
});
checkinAdmin.patch('/links/:slug', async (c) => {
  const b: any = await c.req.json().catch(() => ({}));
  const slug = c.req.param('slug');
  if (b.settings) {
    const v = await linkSettings(c.env, b.settings);
    if (typeof v === 'string') return c.json({ error: v }, 400);
    const r = await c.env.DB.prepare('UPDATE checkin_links SET label = ?, kind = ?, event_id = ?, fields = ?, opens_at = ?, expires_at = ? WHERE slug = ?')
      .bind(v.label, v.kind, v.eventId, v.fields, v.opens, v.expires, slug).run();
    if (!r.meta.changes) return c.json({ error: 'Not found' }, 404);
    await audit(c.env, actor(c), 'checkin.link-edit', `${v.label} (${v.kind}, until ${v.expires} UTC)`, clientIp(c), c.get('user').id);
    return c.json({ ok: true });
  }
  await c.env.DB.prepare('UPDATE checkin_links SET active = ? WHERE slug = ?').bind(b.active ? 1 : 0, slug).run();
  await audit(c.env, actor(c), b.active ? 'checkin.link-enable' : 'checkin.link-disable', slug.slice(0, 6) + '...', clientIp(c), c.get('user').id);
  return c.json({ ok: true });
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
