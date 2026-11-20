# CSG Portal - task list

Open items to come back to. Tick them off (`[x]`) in the PR that finishes them.

## Security follow-ups (owner action needed)
- [x] ~~Rotate `BETTER_AUTH_SECRET`~~ Skipped on purpose (owner decision, 2026-11-11). Rotate it only if it may have leaked: new value from `openssl rand -base64 48` into the GitHub secret, then re-run Deploy (everyone signs in again).
- [x] Delete `SETUP_TOKEN` (done 2026-11-11). If a copy still shows in the Worker (Cloudflare -> Workers & Pages -> csg -> Settings -> Variables and Secrets), delete it there too; it is harmless either way because `/setup` is closed once any user exists.
- [x] ~~Protect `main`~~ Skipped on purpose (owner decision, 2026-11-11): private repo, single collaborator. Turn it on before adding a collaborator (GitHub -> Settings -> Branches: require a pull request, the `check` status check and code-owner review).
- [x] ~~Cloudflare Access in front of `csg.australianjews.com`~~ Skipped on purpose (owner decision, 2026-11-11). Portal sign-in, the per-account lockout and the `AUTH_LIMIT` burst limit protect it. If you add it later: email one-time PIN, every login's email on the allow list (Free plan: 50 people), and a Bypass app for the public form paths (`f/*`, `api/public/form/*`, `checkin/form.js`, `checkin/checkin.css`, `checkin/lucide.min.js`, `theme.js`, `favicon.svg`, `brand/logo`).
- [x] Rate limit on sign-in: Workers rate limiter `AUTH_LIMIT` (5 POSTs per IP per 10 s on `/api/auth/sign-in/email` and `/api/setup`), in front of the per-account lockout. An extra Cloudflare WAF rule is optional.
- [x] No Cloudflare API token was made for Claude, so there is nothing to revoke. (Never revoke the `CLOUDFLARE_API_TOKEN` that Deploy uses.)

## Product
- [ ] Event check-in: grant access in Settings -> Page permissions ("Event check-in: admin console" for admins, "on-the-ground team" for gate staff, incl. volunteer logins). Both start owner-only.
- [ ] Event check-in: create a form link (Event check-in -> Form Links), test it on a phone, then share it. Disable/delete it after the event.
- [ ] Event check-in: import the pre-approved guest list (CSV/XLSX: First Name, Last Name, Email, Phone, Status).
- [ ] Event check-in: decide whether event name / date / terms text should be editable in the admin console (currently fixed in public/checkin/form.html).
- [ ] Event check-in: optional Cloudflare Turnstile (bot check) on the public form - needs a Turnstile site key from the Cloudflare dashboard.
- [x] Replace SheetJS 0.18.5 (admin import only; npm build has known advisories): replaced by a small in-house .xlsx/.csv reader, `public/checkin/sheet-reader.js`.
- [ ] After the event: export the roster, then delete guest records and ID photos you no longer need (privacy).
- [ ] Optional: authenticator-app two-factor sign-in for admins (only if Cloudflare Access is not used).

- [ ] Training: review the starter "Gate check-in basics" module and add your own modules (People -> Training (manage)).
- [ ] Volunteers: create logins for everyone (People -> Logins -> Create logins for volunteers with an email). They start with Gate, My profile and Training only.
- [ ] Optional: require training completion before a volunteer can use the Gate page.

- [ ] Events: create your first event (Event -> Events -> + New event) and assign duty officer, shift supervisor, SOC and R&A heads, and team.

- [ ] Email from the portal (invites, password resets, confirmations, reminders): plan and owner steps in [docs/tasks/send-emails.md](docs/tasks/send-emails.md). Waiting on Workers Paid, domain onboarding and a from-address.

## Done
- [x] Standalone form links (migration 0020): create a link (random URL + QR) ahead of time with no form, build forms on the Forms tab, assign or reassign a form to a link any time. The link's start/finish dates and on/off switch decide when it works, whichever form it shows. A link with no form shows a friendly "not available yet" page. Existing links were migrated with their URLs unchanged.
- [x] Attendee tags (migration 0019): tag library in Check-in -> Tag Library (super admins, or anyone given the 'Tag Library' permission, add, rename and delete tags, grouped by category such as Shule / Organisation); everyone on the check-in console adds or removes tags per attendee (Inspect) or in bulk, and filters the list by tag. Starter tags: QJBD, BATAR, AUJS. Add your shules in the Tag Library.
- [x] Protectors -> Sweeps & incidents (/sweeps, migration 0018): sweep admins ('protect_admin') start a sweep for an event, sent to all or chosen protectors rostered on it; protectors report back (all clear / found something + notes); minor incident reports with admin review. Give 'Protectors: start sweeps...' to the roles that should run sweeps (Admin -> Access roles).
- [x] Decided (Matt, 2026-11-11): keep screening separate from status. Status decides entry at the gate; screening shows who the team has actually checked, which matters now forms can auto-approve (PR #25).
- [x] Bulk status change on Attendees, per-form status on submit, waiting page rechecks every 30 seconds (PR #25).
- [x] Events with roles, run sheet, R&A lists and situational analysis; gate per event (6-hour window); clock in/out; roster year overview.
- [x] One portal for everyone: check-in admin and gate as tabs, dropdown menus, volunteer profile + training, owner "Sign in as".
- [x] Event check-in system: public form at expiring /f/<random> links, gate page (/gate), admin console (/checkin).
- [x] Portal live at https://csg.australianjews.com with Better Auth, D1, R2 backups.
- [x] Security review and hardening (PR #4).
- [x] Owner-controlled page permissions (PR #9).
