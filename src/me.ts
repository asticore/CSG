import { Hono } from 'hono';
import type { AppEnv } from './types';
import type { Auth } from './auth';
import { actor, audit, bumpRev, clearThrottle, clientIp, str, throttled } from './util';
import { checkPasswordStrength } from './password';

export function meRoutes(getAuth: (env: AppEnv['Bindings']) => Auth) {
  const me = new Hono<AppEnv>();

  async function myStaff(c: any) {
    return c.env.DB.prepare('SELECT id, data FROM staff WHERE user_id = ?').bind(c.get('user').id).first() as Promise<{ id: string; data: string } | null>;
  }

  me.get('/', async (c) => {
    const u = c.get('user');
    const row = await myStaff(c);
    if (!row) return c.json({ user: { name: u.name, email: u.email, role: u.role }, profile: null, shifts: [], settings: null });
    const p = JSON.parse(row.data);
    const today = new Date(Date.now() + 10 * 3600_000).toISOString().slice(0, 10); // Brisbane date
    const [sh, fac, set] = await Promise.all([
      c.env.DB.prepare("SELECT data FROM shifts WHERE staff_id = ? AND date >= date(?, '-60 days') ORDER BY date").bind(row.id, today).all<{ data: string }>(),
      c.env.DB.prepare('SELECT id, name, data FROM facilities').all<{ id: string; name: string; data: string }>(),
      c.env.DB.prepare("SELECT value FROM settings WHERE key = 'main'").first<{ value: string }>(),
    ]);
    const settings = set ? JSON.parse(set.value) : {};
    const types = Object.fromEntries((settings.shiftTypes || []).map((t: any) => [t.id, { name: t.name, start: t.start, end: t.end }]));
    const facs = Object.fromEntries(fac.results.map((f) => [f.id, { name: f.name, address: JSON.parse(f.data).address || '' }]));
    return c.json({
      user: { name: u.name, email: u.email, role: u.role },
      today,
      profile: {
        name: p.name, preferredName: p.preferredName || '', phone: p.phone || '', email: p.email || '', suburb: p.suburb || '', postcode: p.postcode || '',
        address: p.address || '', emergency: p.emergency || { name: '', phone: '', relation: '' }, tags: p.tags || [], skills: p.skills || [], expiry: p.expiry || {},
        joined: p.joined || '', type: p.type || '', custom: p.custom || {},
      },
      customFields: (settings.profileFields || []).filter((f: any) => f.visible !== false),
      shifts: sh.results.map((r) => JSON.parse(r.data)).map((s: any) => ({
        id: s.id, date: s.date, status: s.status || 'Planned',
        shift: types[s.shiftId] || { name: 'Shift', start: '', end: '' }, facility: facs[s.facilityId] || { name: '', address: '' },
      })),
    });
  });

  // Volunteers may only edit their own contact / emergency details.
  me.patch('/profile', async (c) => {
    const row = await myStaff(c);
    if (!row) return c.json({ error: 'No volunteer profile is linked to this login.' }, 404);
    if (await throttled(c.env, `prof:${c.get('user').id}`, 30, 600)) return c.json({ error: 'Too many updates. Wait a few minutes.' }, 429);
    const b: any = await c.req.json().catch(() => null);
    if (!b || typeof b !== 'object') return c.json({ error: 'Invalid body' }, 400);
    const p = JSON.parse(row.data);
    if ('phone' in b) p.phone = str(b.phone, 40);
    if ('preferredName' in b) p.preferredName = str(b.preferredName, 80);
    if ('address' in b) p.address = str(b.address, 200);
    if ('postcode' in b) p.postcode = str(b.postcode, 4).replace(/\D/g, '');
    if (b.emergency && typeof b.emergency === 'object') p.emergency = { name: str(b.emergency.name, 100), phone: str(b.emergency.phone, 40), relation: str(b.emergency.relation, 60) };
    await c.env.DB.prepare("UPDATE staff SET phone = ?, data = ?, updated_at = datetime('now') WHERE id = ?").bind(p.phone || '', JSON.stringify(p), row.id).run();
    await bumpRev(c.env);
    await audit(c.env, actor(c), 'profile.update', row.id, clientIp(c), c.get('user').id);
    return c.json({ ok: true });
  });

  return me;
}

export function passwordRoute(getAuth: (env: AppEnv['Bindings']) => Auth) {
  const r = new Hono<AppEnv>();
  r.post('/', async (c) => {
    const u = c.get('user');
    const b: any = await c.req.json().catch(() => null);
    const cur = typeof b?.currentPassword === 'string' ? b.currentPassword : '';
    const next = typeof b?.newPassword === 'string' ? b.newPassword : '';
    if (await throttled(c.env, `pw:${u.id}`, 5, 900, false)) return c.json({ error: 'Too many attempts. Try again in 15 minutes.' }, 429);
    const weak = checkPasswordStrength(next);
    if (weak) return c.json({ error: weak }, 400);
    if (next === cur) return c.json({ error: 'Choose a different password to the current one.' }, 400);
    try {
      const auth = getAuth(c.env);
      await auth.api.changePassword({ headers: c.req.raw.headers, body: { currentPassword: cur, newPassword: next, revokeOtherSessions: false } });
      // Sign out every other device but keep this one (revokeOtherSessions would swap our cookie).
      const cur_ = await auth.api.getSession({ headers: c.req.raw.headers });
      if (cur_) await c.env.DB.prepare('DELETE FROM session WHERE "userId" = ? AND token != ?').bind(u.id, cur_.session.token).run();
    } catch {
      await throttled(c.env, `pw:${u.id}`, 5, 900, true);
      return c.json({ error: 'Current password is incorrect.' }, 400);
    }
    await clearThrottle(c.env, `pw:${u.id}`);
    await c.env.DB.prepare('UPDATE "user" SET "mustChangePassword" = 0 WHERE id = ?').bind(u.id).run();
    await audit(c.env, u.email, 'password.change', '', clientIp(c), u.id);
    return c.json({ ok: true });
  });
  return r;
}
