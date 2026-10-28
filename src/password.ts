// PBKDF2-SHA256 via WebCrypto. Better Auth's default (scrypt in JS) is too CPU-heavy for Workers;
// 100,000 iterations is the maximum Workers allow for PBKDF2.
const ITER = 100_000;
const enc = new TextEncoder();

const b64 = (u8: Uint8Array) => btoa(String.fromCharCode(...u8));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function derive(password: string, salt: Uint8Array, iter: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', enc.encode(password.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, key, 256);
  return new Uint8Array(bits);
}

export function safeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const h = await derive(password, salt, ITER);
  return `pbkdf2$${ITER}$${b64(salt)}$${b64(h)}`;
}

export async function verifyPassword({ hash, password }: { hash: string; password: string }): Promise<boolean> {
  const [alg, iter, salt, want] = hash.split('$');
  if (alg !== 'pbkdf2' || !iter || !salt || !want) return false;
  const got = await derive(password, unb64(salt), Math.min(+iter, ITER));
  return safeEqual(got, unb64(want));
}

/** Random password from an unambiguous alphabet (no 0/O/1/l/I). ~96 bits. */
export function tempPassword(len = 16): string {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const out: string[] = [];
  const lim = 256 - (256 % chars.length);
  while (out.length < len) {
    for (const b of crypto.getRandomValues(new Uint8Array(len * 2))) {
      if (b < lim && out.length < len) out.push(chars[b % chars.length]);
    }
  }
  return out.join('');
}

export function checkPasswordStrength(pw: string): string | null {
  if (pw.length < 12) return 'Password must be at least 12 characters.';
  if (pw.length > 128) return 'Password is too long.';
  if (!/[a-z]/.test(pw) || !/[A-Z]/.test(pw) || !/[0-9]/.test(pw)) return 'Use upper case, lower case and a number.';
  if (/^(.)\1+$/.test(pw) || /password|qwerty|123456/i.test(pw)) return 'That password is too easy to guess.';
  return null;
}
