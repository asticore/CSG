import type { AuthUser, Env } from './types';

/**
 * Registry of portal pages. To add a feature that only some people can see:
 *  1. add it here (new pages start owner-only because they have no rows in page_access),
 *  2. guard its API routes with needPage('<key>') in worker.ts and its script in PAGE_ASSETS,
 *  3. add the tab to TABS in public/app.js.
 * The owner then chooses who can see it in Settings -> Page permissions.
 */
export const PAGES = [
  { key: 'roster', label: 'Roster' },
  { key: 'oneoff', label: 'Extra Shifts' },
  { key: 'staff', label: 'Volunteers (contact details, notes)' },
  { key: 'fac', label: 'Facilities' },
  { key: 'map', label: 'Map' },
  { key: 'hours', label: 'Hours' },
  { key: 'reviews', label: 'Reviews' },
  { key: 'users', label: 'Logins and activity log' },
  { key: 'settings', label: 'Settings' },
  { key: 'labs', label: 'Private (Labs)' },
  { key: 'checkin', label: 'Event check-in: admin console' },
  // `team: true` pages can also be given to non-admin logins (e.g. volunteers on the gate).
  { key: 'gate', label: 'Event check-in: on-the-ground team', team: true },
] as const;
export const TEAM_PAGES: Set<string> = new Set(PAGES.filter((p) => 'team' in p && p.team).map((p) => p.key));

export const PAGE_KEYS: Set<string> = new Set(PAGES.map((p) => p.key));

/** The owner is the account whose email is ADMIN_EMAIL. Always has every page; only they can change permissions. */
export const isOwner = (env: Env, u: AuthUser) => u.role === 'admin' && u.email.toLowerCase() === env.ADMIN_EMAIL.toLowerCase();
export const isOwnerEmail = (env: Env, email: string) => email.toLowerCase() === env.ADMIN_EMAIL.toLowerCase();

export async function pagesFor(env: Env, u: AuthUser): Promise<Set<string>> {
  if (isOwner(env, u)) return new Set(PAGE_KEYS);
  const r = await env.DB.prepare(`SELECT DISTINCT page FROM page_access WHERE subject = ? OR subject = ?`).bind(`role:${u.role}`, `user:${u.id}`).all<{ page: string }>();
  // Non-admin logins can only ever hold team pages, whatever the table says.
  return new Set(r.results.map((x) => x.page).filter((k) => PAGE_KEYS.has(k) && (u.role === 'admin' || TEAM_PAGES.has(k))));
}
