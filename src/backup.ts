import type { Env } from './types';

const KEEP = 30;

export async function runBackup(env: Env): Promise<string> {
  const q = async (sql: string) => (await env.DB.prepare(sql).all()).results;
  const snapshot = {
    takenAt: new Date().toISOString(),
    settings: await q('SELECT key, value FROM settings'),
    facilities: await q('SELECT * FROM facilities'),
    staff: await q('SELECT * FROM staff'),
    shifts: await q('SELECT * FROM shifts'),
    // Login accounts without any password material.
    users: await q('SELECT id, name, email, role, banned, createdAt FROM "user"'),
    audit_log: await q('SELECT * FROM audit_log ORDER BY id DESC LIMIT 1000'),
  };
  const key = `backups/${snapshot.takenAt.slice(0, 19).replace(/[:]/g, '-')}.json`;
  await env.FILES.put(key, JSON.stringify(snapshot), { httpMetadata: { contentType: 'application/json' } });
  const all: R2Object[] = [];
  let cursor: string | undefined;
  do {
    const l = await env.FILES.list({ prefix: 'backups/', cursor });
    all.push(...l.objects);
    cursor = l.truncated ? l.cursor : undefined;
  } while (cursor);
  all.sort((a, b) => a.key.localeCompare(b.key));
  const old = all.slice(0, Math.max(0, all.length - KEEP)).map((o) => o.key);
  if (old.length) await env.FILES.delete(old);
  return key;
}
