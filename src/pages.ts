import type { AuthUser, Env } from './types';

/**
 * Registry of portal pages. To add a feature that only some people can see:
 *  1. add it here (new pages start owner-only because they have no rows in page_access),
 *  2. guard its API routes with needPage('<key>') in worker.ts and its script in PAGE_ASSETS,
 *  3. add the tab to TABS in public/app.js.
 * The owner then chooses who can see it in Settings -> Page permissions.
 */
export const PAGES = [
  // `team: true` pages can also be given to non-admin logins (volunteers). Logins, Settings and
  // Training (manage) are admin-only because they control accounts and permissions.
  { key: 'roster', label: 'Roster', team: true },
  { key: 'oneoff', label: 'Extra Shifts', team: true },
  { key: 'staff', label: 'Volunteers (contact details, notes)', team: true },
  { key: 'fac', label: 'Facilities', team: true },
  { key: 'map', label: 'Map', team: true },
  { key: 'hours', label: 'Hours', team: true },
  { key: 'reviews', label: 'Reviews', team: true },
  { key: 'users', label: 'Logins and activity log' },
  { key: 'settings', label: 'Settings' },
  { key: 'labs', label: 'Private (Labs)', team: true },
  { key: 'checkin', label: 'Event check-in: admin console', team: true },
  { key: 'events', label: 'Events and shifts (create, assign roles)', team: true },
  { key: 'gate', label: 'Event check-in: gate (on-the-ground team)', team: true },
  { key: 'profile', label: 'My profile', team: true },
  { key: 'training', label: 'Training (complete modules)', team: true },
  { key: 'training_admin', label: 'Training (manage modules, see progress)' },
] as const;
export const TEAM_PAGES: Set<string> = new Set(PAGES.filter((p) => 'team' in p && p.team).map((p) => p.key));

export const PAGE_KEYS: Set<string> = new Set(PAGES.map((p) => p.key));

/** The owner is the account whose email is ADMIN_EMAIL. Only the owner can change the owner's own login. */
export const isOwner = (env: Env, u: AuthUser) => u.role === 'admin' && u.email.toLowerCase() === env.ADMIN_EMAIL.toLowerCase();
export const isOwnerEmail = (env: Env, email: string) => email.toLowerCase() === env.ADMIN_EMAIL.toLowerCase();
/**
 * Owner-level powers: the owner plus any administrator marked as a super admin. They always have every page and can
 * change page permissions, the Field Library, backups and grant super admin to others.
 */
export const isSuper = (env: Env, u: AuthUser) => u.role === 'admin' && (isOwner(env, u) || !!u.superAdmin);

export async function pagesFor(env: Env, u: AuthUser): Promise<Set<string>> {
  if (isSuper(env, u)) return new Set(PAGE_KEYS);
  const r = await env.DB.prepare(`SELECT DISTINCT page FROM page_access WHERE subject = ? OR subject = ?`).bind(`role:${u.role}`, `user:${u.id}`).all<{ page: string }>();
  // Non-admin logins can only ever hold team pages, whatever the table says.
  return new Set(r.results.map((x) => x.page).filter((k) => PAGE_KEYS.has(k) && (u.role === 'admin' || TEAM_PAGES.has(k))));
}
