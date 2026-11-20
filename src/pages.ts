import type { AuthUser, Env } from './types';

/**
 * Registry of portal pages and permissions. To add a feature that only some people can see:
 *  1. add it here (new pages start in no role, so only super admins and the owner see it),
 *  2. guard its API routes with needPage('<key>') in worker.ts and its script in PAGE_ASSETS,
 *  3. add the tab to TABS (and a menu in NAV) in public/app.js.
 * A super admin then adds it to access roles in Settings -> Access roles.
 */
export const PAGES = [
  // `team: true` pages can also be in volunteer (non-admin) roles. `perm: true` entries are powers, not tabs.
  { key: 'roster', label: 'Roster', team: true },
  { key: 'oneoff', label: 'Extra Shifts', team: true },
  { key: 'staff', label: 'People: profiles (contact details, notes)', team: true },
  { key: 'users', label: 'People: logins (issue logins, give roles, reset passwords, activity log)' },
  { key: 'fac', label: 'Facilities', team: true },
  { key: 'map', label: 'Map', team: true },
  { key: 'hours', label: 'Hours', team: true },
  { key: 'reviews', label: 'Reviews', team: true },
  { key: 'settings', label: 'Settings' },
  { key: 'checkin', label: 'R&A: check-in admin console (form links, review, screening)', team: true },
  { key: 'events', label: 'Events: see every event and its details (read only)', team: true },
  { key: 'events_edit', label: 'Events: create, edit and delete events and assign roles (needs Events)', team: true },
  { key: 'gate', label: 'Protectors: gate (on-the-ground team)', team: true },
  { key: 'protect', label: 'Protectors: sweeps and incidents (answer sweeps sent to me, report minor incidents)', team: true },
  { key: 'protect_admin', label: 'Protectors: start sweeps, see every sweep result and incident report', team: true },
  { key: 'profile', label: 'My profile', team: true },
  // Everyone always has Training (complete modules); only super admins and the owner have Training (manage). Roles cannot change either.
  { key: 'training', label: 'Training (complete modules) - everyone', team: true, fixed: true },
  { key: 'training_admin', label: 'Training (create modules, see progress) - super admins only', fixed: true },
  { key: 'roles', label: 'Access roles: create and edit roles, give people extra pages', perm: true },
  { key: 'fields', label: 'Field Library: edit the shared form fields', perm: true },
  { key: 'tags', label: 'Tag Library: create, edit and delete the attendee tags everyone picks from', perm: true },
  { key: 'backups', label: 'Backups: download and run backups', perm: true },
  { key: 'impersonate', label: 'Sign in as: use the portal as another person', perm: true },
] as const;
export const TEAM_PAGES: Set<string> = new Set(PAGES.filter((p) => 'team' in p && p.team).map((p) => p.key));

export const PAGE_KEYS: Set<string> = new Set(PAGES.map((p) => p.key));
/** Pages no role or per-person grant controls (see pagesFor). */
export const FIXED_PAGES: Set<string> = new Set(PAGES.filter((p) => 'fixed' in p && p.fixed).map((p) => p.key));

/** The owner is the account whose email is ADMIN_EMAIL. Only the owner can change the owner's own login. */
export const isOwner = (env: Env, u: AuthUser) => u.role === 'admin' && u.email.toLowerCase() === env.ADMIN_EMAIL.toLowerCase();
export const isOwnerEmail = (env: Env, email: string) => email.toLowerCase() === env.ADMIN_EMAIL.toLowerCase();
/**
 * The owner plus anyone holding the Super admin role. They always have every page and permission, and only they can
 * give or take away Super admin or change another super admin's login.
 */
export const isSuper = (env: Env, u: AuthUser) => u.role === 'admin' && (isOwner(env, u) || !!u.superAdmin);

/**
 * Two-step sign-in is compulsory for the owner, super admins, and any login an administrator marks as required.
 * Such a login can only reach the enrolment screen until it has turned two-step sign-in on.
 */
export const mfaRequired = (env: Env, u: AuthUser) => isSuper(env, u) || !!u.mfaRequired;
export const mfaSetupPending = (env: Env, u: AuthUser) => mfaRequired(env, u) && !u.twoFactorEnabled;

/** Built-in role for someone with no roles assigned. */
export const fallbackRole = (u: { role: string; superAdmin?: unknown }) => (u.role !== 'admin' ? 'volunteer' : u.superAdmin ? 'super_admin' : 'administrator');

export const parseKeys = (json: string | null | undefined): string[] => {
  try { const a = JSON.parse(json || '[]'); return Array.isArray(a) ? a.filter((x) => typeof x === 'string') : []; } catch { return []; }
};

export async function pagesFor(env: Env, u: AuthUser): Promise<Set<string>> {
  if (isSuper(env, u)) return new Set(PAGE_KEYS);
  let roles = (await env.DB.prepare('SELECT r.pages FROM user_roles ur JOIN access_roles r ON r.id = ur.role_id WHERE ur.user_id = ?').bind(u.id).all<{ pages: string }>()).results;
  if (!roles.length) roles = (await env.DB.prepare('SELECT pages FROM access_roles WHERE id = ?').bind(fallbackRole(u)).all<{ pages: string }>()).results;
  const extra = (await env.DB.prepare('SELECT page FROM page_access WHERE subject = ?').bind(`user:${u.id}`).all<{ page: string }>()).results.map((x) => x.page);
  const keys = new Set<string>(extra);
  for (const r of roles) for (const k of parseKeys(r.pages)) (k === '*' ? [...PAGE_KEYS] : [k]).forEach((x) => keys.add(x));
  // Every login completes the training meant for them; creating modules stays with super admins (handled above).
  keys.delete('training_admin');
  keys.add('training');
  // Non-admin logins can only ever hold team pages, whatever the roles say.
  return new Set([...keys].filter((k) => PAGE_KEYS.has(k) && (u.role === 'admin' || TEAM_PAGES.has(k))));
}
