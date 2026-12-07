# LendLoop

LendLoop is a neighbourhood tool-sharing web application. Neighbours can list tools, request to borrow them for a date range, approve incoming requests and manage loan returns. Two n8n workflows handle request notifications and daily overdue reminders.

**Borrow what you need. Lend what you don’t.**

- [Technology](#technology)
- [Architecture](#architecture)
- [Automation with n8n](#automation-with-n8n)
- [Local setup](#local-setup)
- [Environment variables](#environment-variables)
- [Security and data-minimization decisions](#security-and-data-minimization-decisions)
- [Running in production: what I would change](#running-in-production-what-i-would-change)
- [Further documentation](#further-documentation)

## Technology
| Part | Choice |
|---|---|
| Web app | Next.js 16 (App Router), React, TypeScript (strict), Tailwind CSS |
| Identity | Clerk (sign-in, sessions; the app never stores passwords) |
| Data and backend | Convex: database, queries/mutations, HTTP endpoints, crons. The **only** source of truth |
| Automation | n8n Community Edition, self-hosted with Docker Compose (n8n Cloud is not used) |
| Email | Resend, called from Convex |
| Tests | Vitest (+ `convex-test`), Testing Library, Playwright |

## Architecture
```
 Browser ──(Clerk session JWT)──▶ Next.js app ──▶ Convex queries / mutations
                                                   │  every rule and permission
                                                   │  is enforced here
                                                   ▼
                                   ┌───────── Convex (source of truth) ─────────┐
                                   │ borrowRequests · requestEvents (history)   │
                                   │ automationEvents (outbox) · automation-    │
                                   │ Reminders · adminAuditLogs · ...           │
                                   └──┬──────────────────────────────▲──────────┘
     A. request created / status      │ signed POST (HMAC + 5-min JWT)│ signed claim / result
        changed → outbox row          ▼                               │ (separate HMAC secret)
                                   ┌──────────── n8n (self-hosted) ───┴─────────┐
     B. daily 09:00 Schedule ─────▶│ request-notification · overdue-reminders  │
                                   │ error-handler                              │
                                   └────────────────────────────────────────────┘
                                   Convex ──▶ Resend (email) ──▶ borrower / owner
```
- **The browser never talks to n8n.** All automation traffic is server-to-server between Convex and n8n over HTTPS, signed in both directions.
- **Convex owns state; n8n orchestrates.** n8n never decides whether something may be sent, never retries on its own business logic, and never stores application data.
- **No second database.** n8n's own PostgreSQL holds only n8n's workflows, encrypted credentials and short-lived execution data.
- Code is organised by feature: `src/features/*` (UI), `convex/*.ts` (public functions per domain), `convex/lib/*` (shared rules: lifecycle, HMAC, reminder rules, ...).

## Automation with n8n
Exported workflows are in [`n8n/workflows/`](n8n/workflows) (sanitized: no credentials, secrets, real URLs or data). Setup, operations and the HMAC test are in [`n8n/README.md`](n8n/README.md).

### A. Request notification (`request-notification.json`)
1. A request is created or changes status. In the **same Convex transaction** as the status change, an `automationEvents` row is written (transactional outbox). Nothing is lost if n8n is down.
2. A Convex scheduler sends each due event to the n8n Webhook: `POST` with `X-LendLoop-Signature` (HMAC-SHA256 of the raw body) and a 5-minute JWT. The body has only `v`, `environment`, `purpose`, `eventId`, `attempt` and `timestamp`. It has **no names, emails, statuses or content**.
3. n8n verifies the JWT, the HMAC over the exact raw bytes (constant-time, via a second HMAC), the exact fields, environment, purpose and timestamp freshness. Then it sends a signed **claim** to Convex.
4. Convex re-checks the request and allows each attempt **once**, then n8n runs the notification step and writes back a signed **result** (`SENT`, `TEMPORARY`, `REJECTED`, `UNKNOWN`).
5. Convex alone decides retries (bounded, with backoff), outdated notices and unclear results.

Notification channel: the exported workflow uses a **logged mock** step. In the development deployment, real emails for these events are sent by Convex through Resend (`NOTIFICATION_MODE=resend`) so that n8n never receives email addresses. See [`docs/18_EMAIL_AND_PRIVACY.md`](docs/18_EMAIL_AND_PRIVACY.md).

### B. Overdue reminders (`overdue-reminders.json`)
1. An n8n **Schedule Trigger** runs daily at 09:00 `Europe/Madrid`.
2. n8n makes a signed request to `POST /automation/reminders/due`. Convex returns only reminder keys for overdue loans that are eligible today: `overdue:<loanId>:<YYYY-MM-DD>:borrower`.
3. For each key, n8n makes a signed request to `/automation/reminders/send`. Convex reserves the key (unique per loan and day), re-checks the loan and emails the **borrower**.
4. n8n writes the outcome back to `/automation/reminders/result`. The write-back is idempotent by reminder key. A retried run never creates a second row or a second email.
5. HTTP steps retry up to 3 times on network errors. One failing reminder doesn't stop the others, and the run is then marked **failed** in n8n.

### Reliability and failure visibility
| Concern | How it's handled |
|---|---|
| Duplicates on retry | Outbox event IDs and reminder keys are unique. Each attempt can be claimed once. Write-backs are idempotent and repeated ones are no-ops. Covered by tests (`tests/convex/automation*.test.ts`, `tests/convex/reminders.test.ts`). |
| n8n down | Events stay `pending` in Convex and are retried with backoff for a bounded window, then become `failed`. They're never silently dropped. |
| Failures visible | `npx convex run automation:status` lists counts and open failures. `GET /automation/health` returns 503 while a failure is open, for an uptime monitor. Failed n8n runs show in n8n's failed-execution count. Failed runs also start the n8n error workflow (see below). |

**Error workflow (linked).** `error-handler.json` is an n8n Error Trigger workflow, published and set as the **Error workflow** of both workflows. When a run fails, it logs a mock alert that keeps only the workflow name and execution ID and sends nothing. In production this step would post to an on-call channel. The HTTP steps never throw (`continueRegularOutput`), so a failed request can't hand its signed body to the error workflow. Instead, the reminders workflow ends in `Fail Run`, which raises a fixed message ("A reminder step failed. Check automation:status in Convex."). That fixed message is what triggers the error workflow. A crash or a timeout in either workflow triggers it too. This was checked on the development instance with a throwaway failing workflow. The Error Trigger received only error metadata: the fixed message, the failing node's name and settings, a stack trace, and the workflow name and execution ID. It received no input items, signatures, tokens or loan IDs. The probe workflow was then deleted.
| Manual recovery | `automation:replay` and `automation:acknowledge` (operator-only, internal functions) with a required reason. |

### Bonus: activity on each loan
The loan detail panel shows **“Reminder sent 2 days ago”** (borrower) or **“Reminder sent to Bruno today”** (owner). The data comes from Convex (`lastReminderAt` on `borrowRequests.mine` / `loans.incoming`), never from n8n, and exposes only the time of the latest *sent* reminder to the loan's two parties.

## Local setup
Never commit `.env.local`, Clerk secret keys, Convex deployment secrets, HMAC secrets or n8n credentials.

### Prerequisites
- Node.js 24 LTS (pinned in `.nvmrc`; run `nvm use`). Node 25 is not supported by the test tooling.
- pnpm 10.32.1 (pinned in `package.json` `packageManager`; `corepack enable` selects it automatically).
- Docker with Compose v2 (only for running n8n).
- A Clerk development application and a Convex account.

### 1. App, Clerk and Convex
```bash
nvm use
pnpm install
cp .env.example .env.local   # then add the Clerk development keys
npx convex dev               # terminal 1: links the Convex dev deployment, writes NEXT_PUBLIC_CONVEX_URL
pnpm dev                     # terminal 2: http://localhost:3000
```
The Convex deployment needs `CLERK_JWT_ISSUER_DOMAIN` (your Clerk Frontend API URL) in its own environment variables, and Clerk's Convex integration must be active so session tokens carry `aud: "convex"`.

### 2. n8n (Docker Compose)
[`n8n/docker-compose.yml`](n8n/docker-compose.yml) runs n8n Community Edition with PostgreSQL (pinned images, health checks, restart policy, log rotation, memory limits, execution-data pruning). On a server, a Caddy proxy adds HTTPS and exposes only `/webhook/*` and `/healthz` publicly.
```bash
cd n8n
cp .env.example .env         # fill in POSTGRES_PASSWORD and N8N_ENCRYPTION_KEY (openssl rand -hex 32)
docker compose -f docker-compose.yml -f docker-compose.local.yml up -d   # local: http://localhost:5678
# on a VPS instead: chmod 600 .env && docker compose --profile server up -d
```
Then import the three workflows from `n8n/workflows/`, create the n8n credentials (JWT Auth and Crypto/HMAC) and set the Convex URLs, following [`n8n/README.md`](n8n/README.md) → Setup.

A cloud Convex deployment can't call `localhost`, so workflow A needs a publicly reachable n8n (the VPS profile, or a tunnel you control). Workflow B only makes outgoing calls and works from a local n8n. Development of this project used a separate development n8n instance on a VPS.

### 3. Connect Convex to n8n
Set the automation variables listed below on the Convex deployment (`npx convex env set NAME value`), using the same secrets as the n8n credentials. Automation stays off until all of them are valid. Check with:
```bash
npx convex run automation:status
```

### Development seed data
Explore starts empty until listings exist. To load the design's 13 demo tools (owned by fictional neighbours) into your **development** deployment:
```bash
npx convex env set LENDLOOP_DEV_SEED enabled   # once, dev deployment only
npx convex run seed:run                        # safe to repeat: updates, never duplicates
```
To remove the demo data again (only seed rows are deleted; real accounts are untouched):
```bash
npx convex run seed:clear
```
Never set `LENDLOOP_DEV_SEED` on a production deployment; without it both functions refuse to run. The end-to-end tests expect the seed data to be present.

### Photo uploads
Listing photos are uploaded to the Convex HTTP endpoint `POST /photos` (on the `.convex.site` URL). The deployment must allow the app's origin:
```bash
npx convex env set APP_ORIGINS "http://localhost:3000,http://localhost:3100"   # dev
```
Add your deployed site's origin too. Unpublished photos are deleted after 24 hours by a daily Convex cron.

### Loans and history
Requests, approvals, pickups and returns are Convex mutations (`convex/borrowRequests.ts`, `convex/loans.ts`); every status change is recorded in the append-only `requestEvents` table. An hourly Convex cron marks loans overdue. Requests created before Phase 8 can be given their history once with `npx convex run loans:backfillHistory` (idempotent; changes no statuses).

### Admin dashboard
`/admin` (Overview, Listings, Loans, Users / Trusted Lenders, Audit Log) is for accounts with the `admin` role; every admin query and mutation checks the role in Convex. Roles can't be set from the app: an operator with deploy access assigns them with the internal function, after the person has signed in once (find their `users` document ID in the Convex dashboard):
```bash
npx convex run admin:setRole '{"userId":"<users document id>","role":"admin","reason":"First admin"}'
```
Each role change is recorded in the admin audit log as an operator action. Use `"role":"user"` to remove the role.

### Tests and scripts
| Command | Purpose |
| --- | --- |
| `pnpm dev` | Start the Next.js development server |
| `pnpm build` / `pnpm start` | Production build / serve the production build |
| `pnpm typecheck` | Generate Next.js route types and run `tsc --noEmit` |
| `pnpm lint` | ESLint (zero warnings allowed) |
| `pnpm format` / `pnpm format:check` | Prettier write / verify |
| `pnpm test` | Vitest unit/component tests (`tests/unit`) and Convex function tests (`tests/convex`), including HMAC, replay and idempotency tests |
| `pnpm test:e2e` | Playwright end-to-end tests (`tests/e2e`, desktop + mobile Chromium; run once: `pnpm exec playwright install chromium`) |
| `pnpm check` | typecheck + lint + format check + unit tests |

CI (`.github/workflows/ci.yml`) runs the same checks plus the production build and Playwright tests.

The signed-in e2e tests use Clerk **development** test users (`+clerk_test` emails, code 424242), read from your local environment only: `E2E_CLERK_USER_EMAIL` / `E2E_CLERK_USER_PASSWORD` (borrower), `E2E_CLERK_OWNER_EMAIL` / `E2E_CLERK_OWNER_PASSWORD` (owner) and `E2E_CLERK_ADMIN_EMAIL` / `E2E_CLERK_ADMIN_PASSWORD` (given the admin role with `admin:setRole`). Tests whose variables are missing are skipped.

### Design reference
`design/` holds the original Claude Design export and is an immutable visual reference. It is excluded from TypeScript, ESLint, Prettier and Tailwind scanning, and is never imported by the app. The original export is recoverable from the `design-baseline` Git tag.

## Environment variables
Names only. Real values live in `.env.local` (gitignored), the Convex deployment's environment, and n8n credentials. Full commented list: [`.env.example`](.env.example) and [`n8n/.env.example`](n8n/.env.example).

**Next.js (`.env.local`)**
| Name | Purpose |
|---|---|
| `NEXT_PUBLIC_APP_URL` | Public base URL of the app |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | Clerk publishable key (browser-safe) |
| `CLERK_SECRET_KEY` | Clerk secret key (server only) |
| `NEXT_PUBLIC_CONVEX_URL`, `NEXT_PUBLIC_CONVEX_SITE_URL`, `CONVEX_DEPLOYMENT` | Written by `npx convex dev` |

**Convex deployment (`npx convex env set`)**: never in the browser bundle
| Name | Purpose |
|---|---|
| `CLERK_JWT_ISSUER_DOMAIN` | Validates Clerk session tokens |
| `APP_ORIGINS` | Origins allowed to upload photos |
| `AUTOMATION_ENABLED`, `AUTOMATION_ENV`, `AUTOMATION_START_AT` | Automation kill switch, environment label (checked in every signed payload), start time |
| `NOTIFICATION_MODE` | `mock` (via n8n) or `resend` (real email from Convex) |
| `N8N_WEBHOOK_URL` | Workflow A's webhook URL |
| `N8N_WEBHOOK_TOKEN` | Signs the 5-minute JWT sent to n8n (never sent itself) |
| `LENDLOOP_CONVEX_TO_N8N_HMAC_SECRET` | HMAC, Convex → n8n |
| `LENDLOOP_N8N_TO_CONVEX_HMAC_SECRET` | HMAC, n8n → Convex (a different secret) |
| `AUTOMATION_HEALTH_TOKEN` | Bearer token for `/automation/health` |
| `OVERDUE_REMINDERS_START_AT` | Reminders are off until set; loans due before it are ignored |
| `APP_PUBLIC_URL`, `EMAIL_*`, `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET` | Real email via Resend (see `docs/18_EMAIL_AND_PRIVACY.md`) |
| `LENDLOOP_DEV_SEED` | Development only: enables the demo seed |

**n8n (`n8n/.env`)**: `POSTGRES_*`, `N8N_ENCRYPTION_KEY`, `N8N_HOST`, `WEBHOOK_URL`, `GENERIC_TIMEZONE`, `EXECUTIONS_DATA_MAX_AGE`, `EDITOR_ALLOWED_IPS`. The HMAC and JWT secrets are **n8n credentials** (encrypted with `N8N_ENCRYPTION_KEY`), never container variables, `$env` lookups or workflow JSON.

## Security and data-minimization decisions
**Authorization lives in Convex, not the UI.**
- Every public function validates its arguments with Convex validators and derives the caller from the Clerk session. Client-supplied user IDs, roles, ownership, statuses and prices are never trusted.
- Privileged operations (role changes, replays, seed, overdue marking) are `internal` functions, callable only with deploy access.
- Admin actions are written to an append-only audit log in the same transaction.

**Integration security in both directions.**
- Every request between Convex and n8n carries an HMAC-SHA256 signature over the exact raw body. Each direction uses its own secret, and comparison is constant-time.
- The signed body includes the environment, purpose and a timestamp, so a dev request can't be replayed against prod and old requests are rejected.
- Convex → n8n also carries a 5-minute JWT, so n8n rejects unknown callers before a run starts.
- Replays are harmless: each attempt is claimed once, and write-backs are idempotent by event ID or reminder key.
- Secrets are only in Convex env vars and n8n credentials. The repo's workflow exports are checked by tests (`tests/unit/n8nWorkflows.test.ts`) to contain no credentials, secrets or real URLs.
- n8n's editor isn't public. The proxy only exposes `/webhook/*` and `/healthz`, and the editor is limited to an IP allow-list.

**Data minimization.**
- Logged-out visitors see listings without owner details. Members see short names ("Marc S.") and an approximate area. No exact address is stored, and the pickup note is shown only once a request is approved.
- **n8n never receives personal data**: payloads contain only opaque IDs, an attempt number and a timestamp. Emails are composed and sent by Convex, which asks Clerk for the verified address right before sending and doesn't store it.
- Execution history in n8n is off or pruned (`EXECUTIONS_DATA_*`), and the proxy doesn't log request headers or bodies (they hold signatures).
- Reminder activity shown in the app is just a timestamp, visible only to the loan's borrower and owner.

More detail: [`docs/10_SECURITY.md`](docs/10_SECURITY.md), [`docs/07_AUTH_AND_PERMISSIONS.md`](docs/07_AUTH_AND_PERMISSIONS.md), [`docs/18_EMAIL_AND_PRIVACY.md`](docs/18_EMAIL_AND_PRIVACY.md).

## Running in production: what I would change
What exists today is a **development** setup: Convex dev, Clerk dev, and a development n8n instance on a single VPS. Before running this for real users I would:

1. **Separate environments completely.** Production Clerk instance, production Convex deployment and its own n8n instance on its own host. Use new secrets everywhere, and promote workflows only through the reviewed JSON in this repo.
2. **Harden the n8n host.** SSH keys only, no password login, owner 2FA, the editor behind a VPN or IP allow-list, and the `docker-compose.yml` here with limits and health checks.
3. **Backups and restore.** Daily encrypted off-site `pg_dump` and `n8n_data` backups. Store `N8N_ENCRYPTION_KEY` in a vault, separate from backups. Rehearse a restore (procedure in `docs/17_N8N_SELF_HOSTING.md`).
4. **Monitoring and alerting.** External uptime checks on n8n `/healthz` and Convex `/automation/health`. Alert on failed n8n runs and open Convex automation failures instead of relying on someone running `automation:status`.
5. **Error workflow.** It is already linked to both workflows. Replace the logged mock alert with an on-call channel (Slack or email) that receives only the workflow name, execution ID and a link.
6. **Abuse and rate limits.** Rate-limit request creation and the public webhook path. Use a verified sending domain with SPF, DKIM and DMARC, and track bounces and complaints.
7. **Privacy and legal.** Privacy policy and terms, retention periods for request history and automation records, and a deletion process for accounts.
8. **Scale checks.** Load-test the outbox and the daily reminder batch, and review Convex indexes and limits for larger neighbourhoods.

The full checklist is in [`docs/16_PRODUCTION_CHECKLIST.md`](docs/16_PRODUCTION_CHECKLIST.md).

## Further documentation
`docs/` is the full specification and design record. Start with `CLAUDE.md`, then [`docs/13_DEVELOPMENT_PLAN.md`](docs/13_DEVELOPMENT_PLAN.md) (phases) and [`docs/DECISIONS.md`](docs/DECISIONS.md) (decisions and their reasons). n8n hosting: [`docs/17_N8N_SELF_HOSTING.md`](docs/17_N8N_SELF_HOSTING.md); automation design: [`docs/11_AUTOMATION_N8N.md`](docs/11_AUTOMATION_N8N.md).
