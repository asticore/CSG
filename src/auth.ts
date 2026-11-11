import { betterAuth } from 'better-auth';
import { admin } from 'better-auth/plugins';
import { D1Dialect } from 'kysely-d1';
import type { Env } from './types';
import { hashPassword, verifyPassword } from './password';

export function createAuth(env: Env) {
  const secure = env.BASE_URL.startsWith('https://');
  return betterAuth({
    appName: 'CSG Portal',
    baseURL: env.BASE_URL,
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: [env.BASE_URL],
    database: { dialect: new D1Dialect({ database: env.DB }), type: 'sqlite' },
    emailAndPassword: {
      enabled: true,
      disableSignUp: true, // accounts are only created by an admin from inside the portal
      minPasswordLength: 12,
      maxPasswordLength: 128,
      autoSignIn: false,
      revokeSessionsOnPasswordReset: true,
      password: { hash: hashPassword, verify: verifyPassword },
    },
    user: {
      additionalFields: {
        mustChangePassword: { type: 'boolean', required: false, defaultValue: false, input: false },
        superAdmin: { type: 'boolean', required: false, defaultValue: false, input: false },
      },
    },
    session: {
      expiresIn: 60 * 60 * 24 * 7, // 7 days
      updateAge: 60 * 60 * 24, // slide once a day
      // No cookie cache: a ban / role change / password reset takes effect on the very next request.
    },
    rateLimit: {
      enabled: true,
      window: 60,
      max: 120,
      storage: 'database',
      customRules: {
        '/sign-in/email': { window: 60, max: 5 },
        '/change-password': { window: 60, max: 5 },
      },
    },
    advanced: {
      useSecureCookies: secure,
      ipAddress: { ipAddressHeaders: ['cf-connecting-ip'] },
      defaultCookieAttributes: { httpOnly: true, secure, sameSite: 'lax', path: '/' },
    },
    plugins: [admin({ defaultRole: 'user', adminRoles: ['admin'], allowImpersonatingAdmins: true, impersonationSessionDuration: 60 * 60, bannedUserMessage: 'This login has been disabled. Contact an administrator.' })],
  });
}

export type Auth = ReturnType<typeof createAuth>;
