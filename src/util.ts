import type { Context } from 'hono';
import type { AppEnv, Env } from './types';

export const clientIp = (c: Context) => c.req.header('cf-connecting-ip') || '';

export async function audit(env: Env, actor: string | null, action: string, detail = '', ip = '', userId: string | null = null) {
  try {
    await env.DB.prepare('INSERT INTO audit_log (user_id, actor, action, detail, ip) VALUES (?, ?, ?, ?, ?)')
      .bind(userId, actor, action, detail.slice(0, 500), ip)
      .run();
  } catch (e) {
    console.error('audit failed', e);
  }
}

/** Records a hit under `key` and returns true if more than `max` hits happened within `windowSec`. */
export async function throttled(env: Env, key: string, max: number, windowSec: number, record = true): Promise<boolean> {
  const now = Date.now();
  const since = now - windowSec * 1000;
  const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM login_attempt WHERE email = ? AND ts > ? AND ok = 0').bind(key, since).first<{ n: number }>();
  if (record && (row?.n ?? 0) < max) {
    await env.DB.prepare('INSERT INTO login_attempt (email, ok, ts) VALUES (?, 0, ?)').bind(key, now).run();
  }
  return (row?.n ?? 0) >= max;
}

export async function clearThrottle(env: Env, key: string) {
  await env.DB.prepare('DELETE FROM login_attempt WHERE email = ?').bind(key).run();
}

export const str = (v: unknown, max = 200): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
export const isEmail = (s: string) => s.length <= 254 && /^[^\s@<>()"',;:\\]+@[^\s@<>()"',;:\\]+\.[^\s@<>()"',;:\\]{2,}$/.test(s);
export const nowIso = () => new Date().toISOString();

export function actor(c: Context<AppEnv>) {
  const u = c.get('user');
  return `${u.email}`;
}

export async function bumpRev(env: Env): Promise<number> {
  await env.DB.prepare("UPDATE app_meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'rev'").run();
  return getRev(env);
}
export async function getRev(env: Env): Promise<number> {
  const r = await env.DB.prepare("SELECT value FROM app_meta WHERE key = 'rev'").first<{ value: string }>();
  return r ? +r.value : 0;
}
