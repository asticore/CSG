export interface Env {
  DB: D1Database;
  FILES: R2Bucket;
  ASSETS: Fetcher;
  /** Workers rate limiter (wrangler.jsonc "ratelimits"): burst limit on sign-in and setup. Optional so local tools without it still run. */
  AUTH_LIMIT?: RateLimit;
  BASE_URL: string;
  /** The only email allowed to run first-time setup. */
  ADMIN_EMAIL: string;
  /** wrangler secret - signs sessions and cookies. */
  BETTER_AUTH_SECRET: string;
  /** wrangler secret - one-time token that allows creating the very first admin. */
  SETUP_TOKEN?: string;
}

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: string;
  banned?: boolean | null;
  mustChangePassword?: boolean | null;
  /** Administrator with the owner's powers. */
  superAdmin?: boolean | number | null;
  /** Two-step sign-in is switched on for this login. */
  twoFactorEnabled?: boolean | number | null;
  /** An administrator made two-step sign-in compulsory for this login. */
  mfaRequired?: boolean | number | null;
}

export type AppEnv = { Bindings: Env; Variables: { user: AuthUser; pages: Set<string>; owner: boolean; impersonatedBy: string | null; event: { id: string; name: string }; link: { slug: string; label: string; kind: string; event_id: string | null; layout: import("./forms").Layout; submit_status: string } } };
