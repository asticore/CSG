import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import worker from '../src/worker';
import { hashPassword } from '../src/password';
import type { Env } from '../src/types';
import { buildApp, OWNER_EMAIL, reset, startEnv } from './helpers';
import { totp } from './totp.mjs';

/* These tests drive the real worker (Better Auth, cookies, the allow-list, lockouts) against the local D1. */

let env: Env, dispose: () => Promise<void>, call: ReturnType<typeof buildApp>;
const PW = 'Correct-Horse-Battery-9';
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
let ipN = 0;
const freshIp = () => `10.1.${Math.floor(++ipN / 250)}.${ipN % 250}`;

beforeAll(async () => {
  const s = await startEnv();
  env = { ...s.env, BETTER_AUTH_SECRET: 'test-secret-test-secret-test-secret-1234', BASE_URL: 'http://localhost:8787' } as Env;
  delete (env as any).AUTH_LIMIT; // the edge burst limiter is exercised by the pentest battery, not here
  dispose = s.dispose;
  call = buildApp(env);
});
afterAll(() => dispose());

beforeEach(async () => {
  await reset(env);
  await env.DB.batch([env.DB.prepare('DELETE FROM login_attempt'), env.DB.prepare('DELETE FROM "rateLimit"')]);
  const hash = await hashPassword(PW);
  const t = new Date().toISOString();
  await env.DB.batch(
    ['owner', 'admin', 'vol'].flatMap((id) => [
      env.DB.prepare(`INSERT INTO account (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt") VALUES (?, ?, 'credential', ?, ?, ?, ?)`).bind('acc-' + id, id, id, hash, t, t),
    ]),
  );
});

/* ---- tiny browser: cookie jar + the worker's fetch ---- */
class Browser {
  jar = new Map<string, string>();
  ip = freshIp();
  async req(method: string, path: string, body?: unknown): Promise<{ status: number; json: any; headers: Headers }> {
    const headers: Record<string, string> = { origin: 'http://localhost:8787', 'cf-connecting-ip': this.ip, 'content-type': 'application/json' };
    if (this.jar.size) headers.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await worker.fetch(new Request('http://localhost:8787' + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env, ctx);
    for (const sc of res.headers.getSetCookie()) {
      const [pair, ...attrs] = sc.split(';');
      const i = pair.indexOf('=');
      const name = pair.slice(0, i), val = pair.slice(i + 1);
      if (/max-age=0/i.test(attrs.join(';')) || val === '') this.jar.delete(name);
      else this.jar.set(name, val);
    }
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { json = { text }; }
    return { status: res.status, json, headers: res.headers };
  }
  signIn = (email: string, password = PW) => this.req('POST', '/api/auth/sign-in/email', { email, password });
  mfa = (path: string, body: unknown) => this.req('POST', '/api/auth/two-factor/' + path, body);
  hasSession = async () => (await this.req('GET', '/api/session')).status === 200;
}

const wrong = (secret: string) => { const good = totp(secret); return good === '000000' ? '000001' : '000000'; };

/** Sign in as `email` and turn two-step sign-in on. Returns the secret and backup codes. */
async function enrol(email: string) {
  const b = new Browser();
  expect((await b.signIn(email)).status).toBe(200);
  const en = await b.mfa('enable', { password: PW });
  expect(en.status).toBe(200);
  const secret = new URL(en.json.totpURI).searchParams.get('secret')!;
  const ok = await b.mfa('verify-totp', { code: totp(secret) });
  expect(ok.status).toBe(200);
  return { secret, backupCodes: en.json.backupCodes as string[], browser: b };
}

describe('required for owner and super admins', () => {
  it('an owner without two-step sign-in can only reach the setup screen', async () => {
    const b = new Browser();
    expect((await b.signIn(OWNER_EMAIL)).status).toBe(200);
    const s = await b.req('GET', '/api/session');
    expect(s.json.mfa).toEqual({ enabled: false, required: true, setupRequired: true });
    expect(s.json.pages).toEqual([]);
    const users = await b.req('GET', '/api/admin/users');
    expect(users.status).toBe(403);
    expect(users.json.code).toBe('MFA_SETUP_REQUIRED');
    expect((await b.req('GET', '/api/data')).status).toBe(403);
  });

  it('a super admin is held the same way; an ordinary admin and volunteer are not', async () => {
    await env.DB.prepare(`UPDATE "user" SET "superAdmin" = 1 WHERE id = 'admin'`).run();
    const sa = new Browser();
    await sa.signIn('admin@example.com');
    expect((await sa.req('GET', '/api/session')).json.mfa.setupRequired).toBe(true);
    const v = new Browser();
    await v.signIn('vol@example.com');
    const s = await v.req('GET', '/api/session');
    expect(s.json.mfa).toEqual({ enabled: false, required: false, setupRequired: false });
    expect(s.json.pages.length).toBeGreaterThan(0);
  });

  it('after enrolling, the held login gets its pages back', async () => {
    const { browser } = await enrol(OWNER_EMAIL);
    const s = await browser.req('GET', '/api/session');
    expect(s.json.mfa).toEqual({ enabled: true, required: true, setupRequired: false });
    expect(s.json.pages.length).toBeGreaterThan(5);
    expect((await browser.req('GET', '/api/admin/users')).status).toBe(200);
  });

  it('an administrator can require it for one ordinary login', async () => {
    expect((await call('POST', '/api/admin/users/vol/mfa-require', 'owner', { body: { required: true } })).status).toBe(200);
    const b = new Browser();
    await b.signIn('vol@example.com');
    expect((await b.req('GET', '/api/session')).json.mfa.setupRequired).toBe(true);
    expect((await b.req('GET', '/api/me')).json.code).toBe('MFA_SETUP_REQUIRED');
    await call('POST', '/api/admin/users/vol/mfa-require', 'owner', { body: { required: false } });
    expect((await b.req('GET', '/api/session')).json.mfa.setupRequired).toBe(false);
  });
});

describe('enrolment', () => {
  it('needs the current password, and the secret only counts once a code from the app is entered', async () => {
    const b = new Browser();
    await b.signIn('vol@example.com');
    expect((await b.mfa('enable', { password: 'not-the-password' })).status).toBe(400);
    const en = await b.mfa('enable', { password: PW });
    expect(en.status).toBe(200);
    expect(en.json.totpURI).toMatch(/^otpauth:\/\/totp\//);
    expect(en.json.backupCodes).toHaveLength(10);
    expect(en.headers.get('cache-control')).toBe('no-store');
    // Not confirmed yet: sign-in is still password only.
    expect((await new Browser().signIn('vol@example.com')).json.twoFactorRedirect).toBeUndefined();
    const secret = new URL(en.json.totpURI).searchParams.get('secret')!;
    expect((await b.mfa('verify-totp', { code: wrong(secret) })).status).toBe(401);
    expect((await b.mfa('verify-totp', { code: totp(secret) })).status).toBe(200);
    expect((await new Browser().signIn('vol@example.com')).json.twoFactorRedirect).toBe(true);
  });

  it('the secret and backup codes are stored encrypted, not in the clear', async () => {
    const { secret, backupCodes } = await enrol('vol@example.com');
    const row = await env.DB.prepare(`SELECT secret, "backupCodes" FROM "twoFactor" WHERE "userId" = 'vol'`).first<{ secret: string; backupCodes: string }>();
    expect(row!.secret).not.toContain(secret);
    expect(row!.backupCodes).not.toContain(backupCodes[0]);
  });

  it('cannot be enrolled twice, and not while signed in as someone else', async () => {
    const { browser } = await enrol('vol@example.com');
    expect((await browser.mfa('enable', { password: PW })).status).toBe(400);
    const o = await enrol(OWNER_EMAIL);
    const imp = await o.browser.req('POST', '/api/impersonate', { userId: 'admin' });
    expect(imp.status).toBe(200);
    const r = await o.browser.mfa('disable', { password: PW });
    expect(r.status).toBe(403);
  });
});

describe('signing in with the second step', () => {
  it('gives no session after the password alone', async () => {
    await enrol('vol@example.com');
    const b = new Browser();
    const r = await b.signIn('vol@example.com');
    expect(r.status).toBe(200);
    expect(r.json.twoFactorRedirect).toBe(true);
    expect(r.json.token).toBeUndefined();
    expect(await b.hasSession()).toBe(false);
    expect((await b.req('GET', '/api/me')).status).toBe(401);
    expect((await b.req('GET', '/api/data')).status).toBe(401);
  });

  it('a wrong code gives no session, the right code does, and the session token never reaches page JavaScript', async () => {
    const { secret } = await enrol('vol@example.com');
    const b = new Browser();
    await b.signIn('vol@example.com');
    expect((await b.mfa('verify-totp', { code: wrong(secret) })).status).toBe(401);
    expect(await b.hasSession()).toBe(false);
    const ok = await b.mfa('verify-totp', { code: totp(secret) });
    expect(ok.status).toBe(200);
    expect(JSON.stringify(ok.json)).not.toMatch(/"token"/);
    expect(await b.hasSession()).toBe(true);
  });

  it('the code check cannot be skipped: no challenge cookie, a made-up cookie, or a stolen password plus guesses', async () => {
    const { secret } = await enrol('vol@example.com');
    const none = await new Browser().mfa('verify-totp', { code: totp(secret) });
    expect(none.status).toBe(401);
    expect(none.json.code).toBe('INVALID_TWO_FACTOR_COOKIE');
    const forged = new Browser();
    forged.jar.set('better-auth.two_factor', 'forged.value');
    expect((await forged.mfa('verify-totp', { code: totp(secret) })).status).toBe(401);
    expect(await forged.hasSession()).toBe(false);
  });

  it('a challenge from one login cannot be finished with another login\'s code', async () => {
    const a = await enrol('vol@example.com');
    const o = await enrol('admin@example.com');
    const b = new Browser();
    await b.signIn('vol@example.com');
    expect((await b.mfa('verify-totp', { code: totp(o.secret) })).status).toBe(401);
    expect(await b.hasSession()).toBe(false);
    expect((await b.mfa('verify-totp', { code: totp(a.secret) })).status).toBe(200);
  });

  it('never remembers the device: trustDevice is ignored and a trust cookie does not skip the second step', async () => {
    const { secret } = await enrol('vol@example.com');
    const b = new Browser();
    await b.signIn('vol@example.com');
    const ok = await b.mfa('verify-totp', { code: totp(secret), trustDevice: true });
    expect(ok.status).toBe(200);
    expect([...b.jar.keys()].some((k) => k.includes('trust_device'))).toBe(false);
    const again = await b.signIn('vol@example.com'); // same browser, with whatever cookies it holds
    expect(again.json.twoFactorRedirect).toBe(true);
  });

  it('codes are checked as exact strings (no arrays, numbers, objects, empty or padded values)', async () => {
    const { secret } = await enrol('vol@example.com');
    for (const code of [[totp(secret)], { $ne: '' }, null, '', ' ', 123456, totp(secret) + '0', '000000'.slice(1)]) {
      const b = new Browser();
      await b.signIn('vol@example.com');
      const r = await b.mfa('verify-totp', { code });
      expect([400, 401]).toContain(r.status);
      expect(await b.hasSession()).toBe(false);
    }
    const b = new Browser();
    await b.signIn('vol@example.com');
    expect((await b.mfa('verify-totp', 'not json')).status).toBe(400);
  });

  it('only the allow-listed two-factor endpoints exist', async () => {
    const b = (await enrol('vol@example.com')).browser;
    for (const p of ['get-totp-uri', 'send-otp', 'verify-otp', 'view-backup-codes']) expect((await b.mfa(p, { password: PW })).status).toBe(404);
    expect((await b.req('GET', '/api/auth/two-factor/enable')).status).toBe(404);
  });
});

describe('guessing codes', () => {
  it('five wrong codes kill the challenge: even the right code then fails until the password is entered again', async () => {
    const { secret } = await enrol('vol@example.com');
    const b = new Browser();
    await b.signIn('vol@example.com');
    const bad = wrong(secret);
    const seen: number[] = [];
    for (let i = 0; i < 6; i++) seen.push((await b.mfa('verify-totp', { code: bad })).status);
    expect(seen.slice(0, 5)).toEqual([401, 401, 401, 401, 401]);
    expect(seen[5]).not.toBe(200);
    expect((await b.mfa('verify-totp', { code: totp(secret) })).status).not.toBe(200);
    expect(await b.hasSession()).toBe(false);
  });

  it('eight wrong codes in a row, across fresh sign-ins, lock the account even against the right code', async () => {
    const { secret } = await enrol('vol@example.com');
    const bad = wrong(secret);
    for (let round = 0; round < 2; round++) {
      const b = new Browser();
      await b.signIn('vol@example.com');
      for (let i = 0; i < 4; i++) await b.mfa('verify-totp', { code: bad });
    }
    const b = new Browser();
    await b.signIn('vol@example.com');
    const r = await b.mfa('verify-totp', { code: totp(secret) });
    expect(r.status).toBe(429);
    expect(await b.hasSession()).toBe(false);
  });

  it('the same IP is cut off after 20 wrong codes, whichever login it is aimed at', async () => {
    const { secret } = await enrol('vol@example.com');
    const bad = wrong(secret);
    const ip = freshIp();
    let last = 0;
    for (let i = 0; i < 24; i++) {
      const b = new Browser();
      b.ip = ip;
      await env.DB.prepare('DELETE FROM "rateLimit"').run(); // Better Auth's own per-minute limiter would otherwise answer first
      await b.signIn('vol@example.com');
      last = (await b.mfa('verify-totp', { code: bad })).status;
    }
    expect(last).toBe(429);
  });

  it('a failed code is written to the activity log without the code', async () => {
    const { secret } = await enrol('vol@example.com');
    const b = new Browser();
    await b.signIn('vol@example.com');
    const bad = wrong(secret);
    await b.mfa('verify-totp', { code: bad });
    const rows = (await env.DB.prepare(`SELECT action, detail FROM audit_log ORDER BY id`).all<{ action: string; detail: string }>()).results;
    expect(rows.some((r) => r.action === 'mfa.fail')).toBe(true);
    expect(JSON.stringify(rows)).not.toContain(bad);
  });
});

describe('backup codes', () => {
  it('each one works once; reusing it fails', async () => {
    const { backupCodes } = await enrol('vol@example.com');
    const b = new Browser();
    await b.signIn('vol@example.com');
    const ok = await b.mfa('verify-backup-code', { code: backupCodes[0] });
    expect(ok.status).toBe(200);
    expect(JSON.stringify(ok.json)).not.toMatch(/"token"/);
    expect(await b.hasSession()).toBe(true);
    const b2 = new Browser();
    await b2.signIn('vol@example.com');
    expect((await b2.mfa('verify-backup-code', { code: backupCodes[0] })).status).toBe(401);
    expect(await b2.hasSession()).toBe(false);
    // a different, unused code still works
    expect((await b2.mfa('verify-backup-code', { code: backupCodes[1] })).status).toBe(200);
  });

  it('are not guessable in bulk (shared lockout with the app code)', async () => {
    await enrol('vol@example.com');
    let last = 0;
    for (let round = 0; round < 3; round++) {
      const b = new Browser();
      await b.signIn('vol@example.com');
      for (let i = 0; i < 4; i++) last = (await b.mfa('verify-backup-code', { code: `aaaaa-0000${i}` })).status;
    }
    expect(last).not.toBe(200);
    const b = new Browser();
    await b.signIn('vol@example.com');
    expect((await b.mfa('verify-backup-code', { code: 'bbbbb-11111' })).status).toBe(429);
  });

  it('making a new set needs the password and retires the old codes', async () => {
    const { browser, backupCodes } = await enrol('vol@example.com');
    expect((await browser.mfa('generate-backup-codes', { password: 'nope' })).status).not.toBe(200);
    const r = await browser.mfa('generate-backup-codes', { password: PW });
    expect(r.status).toBe(200);
    expect(r.json.backupCodes).toHaveLength(10);
    const b = new Browser();
    await b.signIn('vol@example.com');
    expect((await b.mfa('verify-backup-code', { code: backupCodes[0] })).status).toBe(401);
    expect((await b.mfa('verify-backup-code', { code: r.json.backupCodes[0] })).status).toBe(200);
  });
});

describe('turning it off and lost phones', () => {
  it('a required login that turns it off is held at setup again straight away', async () => {
    const { browser } = await enrol(OWNER_EMAIL);
    expect((await browser.mfa('disable', { password: 'nope' })).status).not.toBe(200);
    expect((await browser.mfa('disable', { password: PW })).status).toBe(200);
    const s = await browser.req('GET', '/api/session');
    expect(s.json.mfa.setupRequired).toBe(true);
    expect(s.json.pages).toEqual([]);
  });

  it('an admin reset switches it off, signs the login out everywhere and kills a half-finished sign-in', async () => {
    const { secret } = await enrol('vol@example.com');
    const live = new Browser();
    await live.signIn('vol@example.com');
    await live.mfa('verify-totp', { code: totp(secret) });
    expect(await live.hasSession()).toBe(true);
    const pending = new Browser();
    await pending.signIn('vol@example.com'); // password done, code not yet entered
    const r = await call('POST', '/api/admin/users/vol/mfa-reset', 'owner');
    expect(r.status).toBe(200);
    expect(await env.DB.prepare(`SELECT COUNT(*) AS n FROM "twoFactor" WHERE "userId" = 'vol'`).first<{ n: number }>()).toEqual({ n: 0 });
    expect((await env.DB.prepare(`SELECT "twoFactorEnabled" AS t FROM "user" WHERE id = 'vol'`).first<{ t: number }>())!.t).toBe(0);
    expect((await env.DB.prepare(`SELECT COUNT(*) AS n FROM session WHERE "userId" = 'vol'`).first<{ n: number }>())!.n).toBe(0);
    expect(await live.hasSession()).toBe(false);
    // The old challenge cannot be finished any more, even with the right code.
    expect((await pending.mfa('verify-totp', { code: totp(secret) })).status).toBe(401);
    expect(await pending.hasSession()).toBe(false);
    // And the audit log says who did it.
    const a = await env.DB.prepare(`SELECT actor, detail FROM audit_log WHERE action = 'user.mfa-reset'`).first<{ actor: string; detail: string }>();
    expect(a).toEqual({ actor: OWNER_EMAIL, detail: 'vol@example.com' });
  });

  it('a reset does not change the password, so it is not a way in on its own', async () => {
    await enrol('vol@example.com');
    await call('POST', '/api/admin/users/vol/mfa-reset', 'owner');
    const b = new Browser();
    expect((await b.signIn('vol@example.com', 'wrong-password-123')).status).toBe(401);
    expect((await b.signIn('vol@example.com')).status).toBe(200);
  });

  it('a super admin must set it up again after a reset', async () => {
    await enrol(OWNER_EMAIL);
    expect((await call('POST', '/api/admin/users/admin/mfa-reset', 'owner')).status).toBe(200); // other login, no row: harmless
    const own = await call('POST', '/api/admin/users/owner/mfa-reset', 'owner');
    expect(own.status).toBe(400); // your own: use the Account screen
    await env.DB.prepare(`UPDATE "user" SET "superAdmin" = 1 WHERE id = 'admin'`).run();
    await enrol('admin@example.com');
    await call('POST', '/api/admin/users/admin/mfa-reset', 'owner');
    const b = new Browser();
    await b.signIn('admin@example.com');
    expect((await b.req('GET', '/api/session')).json.mfa.setupRequired).toBe(true);
  });
});

describe('who may reset or require it', () => {
  beforeEach(async () => {
    await env.DB.prepare(`INSERT OR IGNORE INTO page_access (page, subject) VALUES ('users', 'user:admin')`).run();
    await env.DB.prepare(`UPDATE access_roles SET pages = '["users"]' WHERE id = 'administrator'`).run();
  });

  it('an ordinary logins admin can reset a volunteer, but not a super admin or the owner', async () => {
    await env.DB.prepare(`INSERT INTO "user" (id, name, email, role, "superAdmin", "createdAt", "updatedAt") VALUES ('sa', 'sa', 'sa@example.com', 'admin', 1, ?, ?)`).bind(new Date().toISOString(), new Date().toISOString()).run();
    expect((await call('POST', '/api/admin/users/vol/mfa-reset', 'admin')).status).toBe(200);
    expect((await call('POST', '/api/admin/users/sa/mfa-reset', 'admin')).status).toBe(403);
    expect((await call('POST', '/api/admin/users/owner/mfa-reset', 'admin')).status).toBe(403);
    expect((await call('POST', '/api/admin/users/sa/mfa-require', 'admin', { body: { required: false } })).status).toBe(403);
  });

  it('a volunteer login cannot reach either endpoint', async () => {
    expect((await call('POST', '/api/admin/users/vol2/mfa-reset', 'vol')).status).toBe(403);
    expect((await call('POST', '/api/admin/users/vol2/mfa-require', 'vol', { body: { required: true } })).status).toBe(403);
  });

  it('the people list shows who has it on and who is required, owner and super admins always required', async () => {
    await enrol('vol@example.com');
    const r = await call('GET', '/api/admin/users', 'owner');
    const by = Object.fromEntries(r.json.users.map((u: any) => [u.id, u]));
    expect(by.vol).toMatchObject({ twoFactor: true, mfaRequired: false });
    expect(by.owner).toMatchObject({ twoFactor: false, mfaRequired: true });
    expect(by.admin).toMatchObject({ twoFactor: false, mfaRequired: false });
    expect(JSON.stringify(r.json)).not.toMatch(/secret|backupCodes/);
  });
});
