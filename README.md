# CSG Portal

Private volunteer / staff portal for CSG QLD (roster, volunteers, facilities, hours, reviews).
Runs on Cloudflare Workers at **https://csg.australianjews.com**.

| Piece | What |
|---|---|
| Frontend | `public/` - static app (`app.js`, `login.js`, check-in modules in `checkin/`), no build step |
| API | `src/` - Hono Worker (`worker.ts`), Better Auth for sign-in |
| Database | Cloudflare D1 `csg` - schema in `migrations/` |
| Files / backups | Cloudflare R2 bucket `csg` (nightly JSON backups, last 30 kept) |
| Deploy | GitHub Actions on push to `main` (`.github/workflows/deploy.yml`) |

## Who can do what
* Access is by **access roles** (Admin -> Access roles). A role is a set of pages plus optional powers: access roles, Field Library, backups and "Sign in as". A person can hold several roles and gets everything any of them gives.
* **Owner** (the `ADMIN_EMAIL` login) - everything. Only the owner can change the owner login.
* **Super admin** (built-in role) - everything, including all powers. Only the owner or a super admin can give or remove it, put powers into a role, or change a super admin's login.
* **Administrator** and **Volunteer** (built-in roles) - what every administrator / volunteer login could open before roles existed. Anyone with no role assigned falls back to one of these. Admin roles can hold admin-only pages; volunteer roles only team pages.
* Someone with the access roles power can also tick extra pages for one person under People -> **Access**.
* There is **no public sign-up**. A person and their login are one record in **Admin -> People**: adding someone saves their details and issues their login with the roles you pick, with a one-time temporary password. They must set their own password at first sign-in.
* Menus: **R&A** (check-in admin, events), **Protectors** (events and shifts, gate), **Admin** (People, Access roles, Reports, Hours, Reviews, Training, Settings). Each item still needs its page.
* **CSG roles** are the positions people hold in CSG (CSG head, Duty officer, SOC officers, Protectors ...). They are separate from access roles: they never change what someone can open. A person can hold several (People -> Edit), and Settings can change the list.
* **Reporting lines**: each person can report to one or more people (People -> Edit -> Reports to). People -> Reporting lines shows the tree.
* **Training**: everyone who signs in completes the modules meant for them; only super admins (and the owner) create and edit modules. Modules can show pictures (stored in R2 under `training/`) and video links, and can be aimed at CSG roles, access roles, login type, volunteer type, profile tags or event roles.
* **Merge duplicates** (super admins): People -> Merge duplicates combines two records for one person. Shifts, clock-ins, event roles, training completions and reporting lines move to the kept record; if both had a login, the kept login stays with its own access roles and the other is deleted.

Each person's details are a `staff` record (contact, emergency contact, tags, custom fields you define in Settings, licences, availability) linked to their login.

## Security
* Cloudflare custom domain only (`workers.dev` and preview URLs are off). Nothing - not even JS/CSS - is served without a valid session except the login page.
* Better Auth sessions: HttpOnly + Secure + SameSite=Lax cookies, 7-day sliding expiry, no cookie cache (disabling a login or changing a role takes effect immediately).
* Passwords: PBKDF2-SHA256, 12+ characters with upper/lower/number; temporary passwords are random and forced to change.
* Sign-in throttling: 5/min per IP (Better Auth, stored in D1), then a 15-minute lockout after 8 failures for an email from one IP, 40 for an email from anywhere, or 40 from one IP. (A stranger cannot lock you out of your own account with a few guesses.)
* **Two-step sign-in** (authenticator-app codes + 10 one-time backup codes, Better Auth `two-factor` plugin, migration 0021). **Required** for the owner and every super admin: until they turn it on they can only reach the setup screen (`MFA_SETUP_REQUIRED`). Optional for everyone else (Account -> Two-step sign-in), and an administrator can make it compulsory for any one login (People -> Access -> Require two-step). Lost phone: People -> Access -> **Reset two-step** switches it off and signs that login out everywhere (owner/super admins can only be reset by an owner-level admin; the password is not changed). Guard rails: a challenge dies after 5 wrong codes, the account locks for 15 minutes after 8 in a row, plus per-IP (20) and per-login (10) failure limits and an edge burst limit; "trust this device" is disabled; the secret and backup codes are stored encrypted. Known, accepted: a code can be reused inside its own 30 s window.
* Only `sign-in/email`, `sign-out` and five `two-factor/*` routes (verify-totp, verify-backup-code, enable, disable, generate-backup-codes) of Better Auth's API are reachable; everything else (sign-up, change-email, admin plugin routes, session listing) returns 404. The session token is never returned in a response body, only in the HttpOnly cookie.
* Request-size caps (4 MB for data saves, 20 KB elsewhere), per-user limit on volunteer profile edits, generic error responses, and spreadsheet-formula neutralising in CSV exports (a volunteer cannot plant `=cmd` in their phone number).
* `.github/CODEOWNERS` lists the owner for auth, deploy workflow and secrets handling. It only blocks changes once branch protection with "Require review from Code Owners" is turned on for `main`, which is currently off (private repo, single collaborator).
* Same-origin checks on every write, strict CSP (no inline scripts, no third-party scripts - Leaflet is vendored), HSTS, `X-Frame-Options: DENY`, `nosniff`.
* **Not indexed**: `robots.txt` disallows everything, `X-Robots-Tag: noindex...` on every response, `<meta name="robots">` on pages, and the site is unreachable without a login anyway.
* Every sign-in, failed sign-in, data save and admin action is written to `audit_log` (Logins -> Activity log).
* Admin API routes verify the role server-side on each request; volunteers can only read/update their own linked record.

## Observability stays OFF

Workers observability (logs, traces) is deliberately disabled in `wrangler.jsonc` (`observability.enabled: false`, with logs and traces off). Do not turn it on, and keep the explicit block there so a deploy never falls back to a default. If the dashboard shows it on, redeploy from main.

## First-time setup (once)
1. **GitHub secrets** (repo -> Settings -> Secrets and variables -> Actions):
   * `CLOUDFLARE_API_TOKEN` - create at dash.cloudflare.com/profile/api-tokens from the *Edit Cloudflare Workers* template, then add **D1: Edit**, **Workers R2 Storage: Edit** and **Zone: DNS: Edit** + **Workers Routes: Edit** for the `australianjews.com` zone.
   * `CLOUDFLARE_ACCOUNT_ID` - shown on the Workers & Pages overview page.
   * `BETTER_AUTH_SECRET` - a random 32+ character string: `openssl rand -base64 48`
   * `SETUP_TOKEN` - another random string (24+ chars) used once to create the first admin.
2. Merge to `main` (or run the *Deploy* workflow). It applies the migrations, deploys the Worker, attaches `csg.australianjews.com` (DNS + certificate are created automatically because the domain is in your Cloudflare account) and uploads the secrets.
3. Open **https://csg.australianjews.com/setup**, enter the setup token and create the first admin. The page 404s forever once any user exists. You can then delete the `SETUP_TOKEN` secret.
4. Sign in -> **Volunteers** -> import your CSV / add people -> **Logins** -> *Create logins for N volunteers with an email*.

Optional extra layer: put **Cloudflare Access** (Zero Trust) in front of `csg.australianjews.com` for a second factor/one-time-PIN before the login page is even reachable.

## Working on it (for collaborators)
```bash
npm install
cp .dev.vars.example .dev.vars   # local secrets
npm run dev                      # applies migrations to a local D1 and serves http://localhost:8787
npm test                         # tests against a throwaway local D1 built from migrations/ (also run in CI)
```
Create the first local admin at http://localhost:8787/setup with email `admin@example.com` (token from `.dev.vars`). In production, setup only accepts the `ADMIN_EMAIL` set in `wrangler.jsonc`.

### Adding a table / changing the schema
```bash
npm run db:new add_my_table      # creates migrations/0003_add_my_table.sql
```
Write plain SQL in that file (`CREATE TABLE ...`), commit, open a PR, merge to `main`. **The deploy workflow runs `wrangler d1 migrations apply csg --remote` automatically**, so the new table appears in production with the deploy. Rules:
* Never edit or delete an existing migration (CI enforces this) - add a new one.
* Prefer additive changes (new tables / nullable columns). Test with `npm run db:migrate:local`.
* Most new *fields* on volunteers, facilities or shifts need no migration at all - each record keeps its full JSON in `data`.

### Sharing the repo
Repo -> Settings -> Collaborators -> add them with **Write** access. Before you do, protect `main` (Settings -> Branches -> require a pull request, the `check` status check and review from Code Owners): it is off while you are the only collaborator. Collaborators never need Cloudflare access: only the GitHub secrets deploy.
