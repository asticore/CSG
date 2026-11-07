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

// Step 1 + family: identity, ID photo, consent, family list. Returns the outcome for this person.
publicForm.post('/:slug/lookup', async (c) => {
  const env = c.env, ip = clientIp(c), slug = c.req.param('slug');
  if (await throttled(env, `pub:${ip}`, 12, 600)) return c.json({ error: 'Too many attempts from this device. Please wait 10 minutes.' }, 429);
  let f: FormData;
  try { f = await c.req.formData(); } catch { return c.json({ error: 'Invalid form.' }, 400); }
  if (str(f.get('website'), 100)) return c.json({ error: 'Invalid form.' }, 400); // honeypot

  const fname = name(f.get('fname')), lname = name(f.get('lname'));
  const email = str(f.get('email'), 254).toLowerCase(), phone = str(f.get('phone'), 30), pd = digits(phone);
  if (!fname || !lname) return c.json({ error: 'Enter your first and last name.' }, 400);
  if (!isEmail(email)) return c.json({ error: 'Enter a valid email address.' }, 400);
  if (pd.length < 8 || pd.length > 15) return c.json({ error: 'Enter a valid phone number.' }, 400);
  if (f.get('terms') !== '1' || f.get('truth') !== '1') return c.json({ error: 'Please accept the Conditions of Entry and confirm your details are accurate.' }, 400);

  let family: { fname: string; lname: string; rel: string }[] = [];
  try {
    const raw = JSON.parse(String(f.get('family') || '[]'));
    if (!Array.isArray(raw) || raw.length > 12) return c.json({ error: 'Up to 12 family members per submission.' }, 400);
    family = raw.map((m: any) => ({ fname: name(m?.fname), lname: name(m?.lname), rel: RELS.includes(m?.rel) ? m.rel : 'Relative' })).filter((m) => m.fname && m.lname);
  } catch { return c.json({ error: 'Invalid family list.' }, 400); }

  // Driver's licence: front AND back photos are required.
  const keys: Record<'front' | 'back', string> = { front: '', back: '' };
  const types: Record<'front' | 'back', string> = { front: '', back: '' };
  for (const side of ['front', 'back'] as const) {
    const file = f.get(`licence_${side}`);
    if (!(file instanceof File) || !file.size) return c.json({ error: `Please add a photo of the ${side} of your driver's licence.` }, 400);
    if (file.size > MAX_LICENCE) return c.json({ error: `The ${side} photo is too large (8 MB maximum).` }, 400);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const kind = imageType(bytes);
    if (!kind) return c.json({ error: `The ${side} of the licence must be a photo (JPEG, PNG, WebP or HEIC).` }, 400);
    keys[side] = `checkin/licence/${newId()}-${side}.${kind.ext}`;
    types[side] = kind.type;
  }
  // Store only after both files validated.
  for (const side of ['front', 'back'] as const) {
    const file = f.get(`licence_${side}`) as File;
    await env.FILES.put(keys[side], await file.arrayBuffer(), { httpMetadata: { contentType: types[side] } });
  }

  // Strict match: first AND last name, plus the same email or phone.
  const match = await env.DB.prepare(
    `SELECT * FROM guests WHERE lower(first_name) = ? AND lower(last_name) = ? AND (email = ? OR (phone_digits != '' AND phone_digits = ?)) ORDER BY is_primary DESC, created_at LIMIT 1`,
  ).bind(fname.toLowerCase(), lname.toLowerCase(), email, pd).first<Guest>();
  await env.DB.prepare('UPDATE checkin_links SET submissions = submissions + 1 WHERE slug = ?').bind(slug).run();

  if (!match) {
    const ref = randomSlug(32);
    await env.DB.prepare('INSERT INTO checkin_pending (ref, link_slug, data, license_r2_key, license_back_r2_key, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(ref, slug, JSON.stringify({ fname, lname, email, phone, pd, family }), keys.front, keys.back, Date.now() + 45 * 60_000).run();
    return c.json({ result: 'not_found', ref });
  }

  // Known guest: keep the newest ID photo, record consent.
  const old = [match.license_r2_key, (match as any).license_back_r2_key].filter(Boolean) as string[];
  await env.DB.prepare(`UPDATE guests SET license_r2_key = ?, license_back_r2_key = ?, terms_accepted_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`).bind(keys.front, keys.back, match.id).run();
  if (old.length) await env.FILES.delete(old);

  // Family members: reuse an existing linked person with the same name, otherwise create one with the primary's status.
  const members = [{ name: `${match.first_name} ${match.last_name}`, token: match.token, rel: 'Primary' }];
  for (const m of family) {
    const ex = await env.DB.prepare('SELECT token FROM guests WHERE parent_id = ? AND lower(first_name) = ? AND lower(last_name) = ?').bind(match.id, m.fname.toLowerCase(), m.lname.toLowerCase()).first<{ token: string }>();
    const token = ex ? ex.token : (await insertGuest(env, { first_name: m.fname, last_name: m.lname, email, phone, phone_digits: pd, status: match.status, is_primary: 0, parent_id: match.id, family_rel: m.rel, source: 'family', link_slug: slug, terms_accepted_at: new Date().toISOString() })).token;
    members.push({ name: `${m.fname} ${m.lname}`, token, rel: m.rel });
  }
  // Also show family linked earlier.
  const linked = await env.DB.prepare('SELECT first_name, last_name, token, family_rel FROM guests WHERE parent_id = ? ORDER BY created_at').bind(match.id).all<{ first_name: string; last_name: string; token: string; family_rel: string }>();
  for (const r of linked.results) if (!members.some((x) => x.token === r.token)) members.push({ name: `${r.first_name} ${r.last_name}`, token: r.token, rel: r.family_rel || 'Relative' });

  if (match.status === 'approved') return c.json({ result: 'approved', members });
  if (match.status === 'conditional') return c.json({ result: 'conditional', name: `${match.first_name} ${match.last_name}` });
  if (match.status === 'rejected') return c.json({ result: 'rejected' });
  return c.json({ result: 'pending' });
});

// Not found: the applicant adds review details. Ties to the earlier step through the short-lived ref.
publicForm.post('/:slug/apply', async (c) => {
  const env = c.env, ip = clientIp(c), slug = c.req.param('slug');
  if (await throttled(env, `pubapply:${ip}`, 6, 600)) return c.json({ error: 'Too many attempts from this device. Please wait 10 minutes.' }, 429);
  const b: any = await c.req.json().catch(() => null);
  if (!b || str(b.website, 100)) return c.json({ error: 'Invalid form.' }, 400);
  const ref = str(b.ref, 40);
  const p = await env.DB.prepare('SELECT * FROM checkin_pending WHERE ref = ? AND link_slug = ? AND expires_at > ?').bind(ref, slug, Date.now()).first<{ data: string; license_r2_key: string; license_back_r2_key: string | null }>();
  if (!p) return c.json({ error: 'This application has timed out. Please start again.' }, 400);
  const residence = str(b.residence, 120);
  if (!residence) return c.json({ error: 'Please enter your place of residence.' }, 400);
  const d = JSON.parse(p.data);
  const now = new Date().toISOString();
  const primary = await insertGuest(env, {
    first_name: d.fname, last_name: d.lname, email: d.email, phone: d.phone, phone_digits: d.pd, status: 'pending_review', is_primary: 1,
    social_handle: str(b.social, 80), residence, community: str(b.community, 120), verifier_first_name: name(b.verifier_fname), verifier_last_name: name(b.verifier_lname),
    accompanying: str(b.accompanying, 500), license_r2_key: p.license_r2_key, license_back_r2_key: p.license_back_r2_key, source: 'form', link_slug: slug, terms_accepted_at: now,
  });
  for (const m of d.family || []) {
    await insertGuest(env, { first_name: m.fname, last_name: m.lname, email: d.email, phone: d.phone, phone_digits: d.pd, status: 'pending_review', is_primary: 0, parent_id: primary.id, family_rel: m.rel, source: 'family', link_slug: slug, terms_accepted_at: now });
  }
  await env.DB.prepare('DELETE FROM checkin_pending WHERE ref = ?').bind(ref).run();
  await audit(env, `${d.email}`, 'checkin.apply', `${d.fname} ${d.lname}`, ip);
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

async function gateStats(env: Env) {
  const r = await env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM guests WHERE checked_in = 1) AS inside,
            (SELECT COUNT(*) FROM gate_logs WHERE action = 'CHECK IN') AS totalIn,
            (SELECT COUNT(*) FROM gate_logs WHERE action = 'CHECK OUT') AS totalOut`,
  ).first<{ inside: number; totalIn: number; totalOut: number }>();
  return r || { inside: 0, totalIn: 0, totalOut: 0 };
}
const recent = async (env: Env, limit: number) =>
  (await env.DB.prepare('SELECT id, timestamp, token, guest_name, action, status_at_time, operator_name FROM gate_logs ORDER BY id DESC LIMIT ?').bind(limit).all()).results;

gate.get('/stats', async (c) => c.json(await gateStats(c.env)));
gate.get('/recent', async (c) => c.json({ rows: await recent(c.env, 5) }));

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
  const log = (act: string) => env.DB.prepare('INSERT INTO gate_logs (guest_id, token, guest_name, action, status_at_time, operator_id, operator_name) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(g.id, code, full, act, g.status, u.id, u.name);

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
  if (b.family === true) stmts.push(c.env.DB.prepare(`UPDATE guests SET status = ?, updated_at = datetime('now') WHERE parent_id = ?`).bind(b.status, id));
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

checkinAdmin.get('/movements', async (c) => c.json({ rows: await recent(c.env, 1000) }));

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
