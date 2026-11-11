# Task: send emails from the portal

Status: **not started**. Waiting on Matt (Cloudflare setup and a from-address, see "Owner steps").
Researched: 2026-11-11.

## Goal

Let the portal send its own emails, so we stop reading out temporary passwords and people get
receipts, reminders and updates without anyone sending them by hand.

## Chosen option: Cloudflare Email Service

The portal already runs on Cloudflare Workers, and australianjews.com already uses Cloudflare DNS,
so Cloudflare's own sending service is the simplest fit.

- No new company, account or API key. The Worker gets one binding and sends with one call.
- When the domain is onboarded, Cloudflare adds the SPF, DKIM and DMARC records itself, on a
  separate `cf-bounce` subdomain, so existing mail for australianjews.com is not touched.
- Cost: included in Workers Paid ($5 USD/month), which covers 3,000 emails a month, then
  $0.35 per 1,000.
- Caveats: sending is still labelled **beta**, and new accounts start with a low daily cap that
  rises as good mail is sent. Fine for portal email; not suited to a large mass mail-out.

### Alternatives considered

| Option | Why not (for now) |
| --- | --- |
| Resend | Easiest outside service. Free for 3,000/month but capped at 100/day, about $20/month after. Needs a new account, an API key and DNS records added by hand. **Backup pick** if the Cloudflare beta causes trouble. |
| Postmark | Best deliverability reputation, but from about $15/month. More than we need. |
| Amazon SES | Cheapest per email, but needs an AWS account and a request to lift the sandbox limits. Most setup work. |
| MailChannels | The free deal for Cloudflare Workers ended in 2024; now a paid service. Skip. |

Prices for Resend, Postmark and SES are approximate (from memory and comparison sites).

## Owner steps (Matt, about 10 minutes)

1. Cloudflare dashboard: check the account is on **Workers Paid**, or upgrade.
2. Compute -> Email Service -> Email Sending -> **Onboard Domain** -> pick `australianjews.com`.
   Cloudflare adds the DNS records.
3. Choose the from-address, for example `portal@australianjews.com`. It does not need a real inbox.

## Build steps (Claude)

1. Add the binding to `wrangler.jsonc`:
   `"send_email": [{ "name": "EMAIL", "remote": true }]`, and `EMAIL` to the Worker's env type.
2. Small `sendEmail()` helper around `env.EMAIL.send({ to, from, subject, html, text })`, with a
   plain-text version of every email and a log line on failure (sending must never break the
   request that triggered it).
3. Features, in this order (one PR each):
   1. **Login invites:** "set your password" link instead of a temporary password.
   2. **Password resets:** "Forgot password" on the sign-in page, using Better Auth's
      `sendResetPassword` hook in `src/auth.ts` (`emailAndPassword` is already enabled, and
      `revokeSessionsOnPasswordReset` is already on).
   3. **Pre-check form confirmations:** receipt when a guest submits a form, optionally with the QR code.
   4. **Status updates:** email when someone's status changes (approved, or action needed).
   5. **Roster reminders:** reminder the day before a shift, sent from the nightly cron that already
      runs (`"crons": ["0 16 * * *"]` in `wrangler.jsonc`).
4. Tests: mock the `EMAIL` binding in the vitest suite and check who gets what.

## Open questions

- [ ] Is the account on Workers Paid already?
- [ ] Which from-address (and display name, e.g. "CSG Portal")?
- [ ] Reply-to: should replies go to a real inbox (e.g. an ops address)?
- [ ] Which emails to turn on first? Proposed: invites and password resets.
- [ ] Should guest emails (pre-check confirmations, status updates) be on by default, or per form?

## Sources

- Cloudflare Email Service pricing: https://developers.cloudflare.com/email-service/platform/pricing/
- Limits: https://developers.cloudflare.com/email-service/platform/limits/
- Domain setup: https://developers.cloudflare.com/email-service/configuration/domains/
- Resend free tier: https://resend.com/blog/new-free-tier
