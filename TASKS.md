# CSG Portal - task list

Open items to come back to. Tick them off (`[x]`) in the PR that finishes them.

## Security follow-ups (owner action needed)
- [ ] Rotate `BETTER_AUTH_SECRET`: run `openssl rand -base64 48` locally, paste into GitHub secret `BETTER_AUTH_SECRET`, re-run the Deploy workflow (everyone signs in again).
- [ ] Delete the `SETUP_TOKEN` GitHub secret (first admin already exists).
- [ ] Protect `main` (GitHub -> Settings -> Branches): require a pull request and review from code owners.
- [ ] Cloudflare Access in front of `csg.australianjews.com` (email one-time PIN) - Claude can do this once a working Cloudflare API token is saved on the `csg` cloud environment (needs Access: Apps and Policies Edit).
- [ ] Cloudflare rate-limit rule on `/api/auth/*` (needs Zone WAF Edit on the same token).
- [ ] Revoke the Cloudflare API token used by Claude once the above are done.

## Product
- [ ] Event check-in system (public form, gate team, admin console) - in progress.
- [ ] Optional: authenticator-app two-factor sign-in for admins (only if Cloudflare Access is not used).

## Done
- [x] Portal live at https://csg.australianjews.com with Better Auth, D1, R2 backups.
- [x] Security review and hardening (PR #4).
- [x] Owner-controlled page permissions (PR #9).
