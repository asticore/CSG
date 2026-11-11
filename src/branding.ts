import { Hono } from 'hono';
import type { AppEnv, Env } from './types';
import { actor, audit, clientIp } from './util';

const KEY = 'branding/logo';
const MAX = 2 * 1024 * 1024;

export function imageType(b: Uint8Array): string | null {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  const a = (o: number, n: number) => String.fromCharCode(...b.slice(o, o + n));
  if (a(0, 4) === 'RIFF' && a(8, 4) === 'WEBP') return 'image/webp';
  return null; // no SVG: it can carry script
}

/** Public: the logo shown on the portal, login page and guest form. Uploaded logo wins over the bundled default. */
export async function serveLogo(env: Env, req: Request): Promise<Response> {
  const o = await env.FILES.get(KEY);
  if (o) return new Response(o.body, { headers: { 'content-type': o.httpMetadata?.contentType || 'image/jpeg', etag: o.httpEtag } });
  return env.ASSETS.fetch(new Request(new URL('/brand/logo-default.jpg', req.url)));
}

/** Admin ('settings' page): upload or reset the logo. */
export const branding = new Hono<AppEnv>();
branding.post('/logo', async (c) => {
  let f: FormData;
  try { f = await c.req.formData(); } catch { return c.json({ error: 'Invalid form.' }, 400); }
  const file = f.get('logo');
  if (!(file instanceof File) || !file.size) return c.json({ error: 'Choose an image.' }, 400);
  if (file.size > MAX) return c.json({ error: 'Logo must be 2 MB or smaller.' }, 400);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const type = imageType(bytes);
  if (!type) return c.json({ error: 'Use a PNG, JPEG or WebP image.' }, 400);
  await c.env.FILES.put(KEY, bytes, { httpMetadata: { contentType: type } });
  await audit(c.env, actor(c), 'branding.logo', `${type} ${bytes.length} bytes`, clientIp(c), c.get('user').id);
  return c.json({ ok: true });
});
branding.delete('/logo', async (c) => {
  await c.env.FILES.delete(KEY);
  await audit(c.env, actor(c), 'branding.logo-reset', '', clientIp(c), c.get('user').id);
  return c.json({ ok: true });
});
