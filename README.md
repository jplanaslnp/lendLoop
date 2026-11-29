# LendLoop

LendLoop is a neighbourhood tool-sharing web application. Neighbours can list tools, request to borrow them for a date range, approve incoming requests and manage loan returns.

## Product promise
**Borrow what you need. Lend what you don’t.**

## Technology
- Next.js 16 (App Router) + React + TypeScript
- Clerk for authentication and identity
- Convex for database, backend functions and reactive application data
- n8n Community Edition, self-hosted via Docker on a VPS, for notification and overdue-reminder workflows (n8n Cloud is not used)
- Tailwind CSS for styling
- Vercel (recommended) for the Next.js deployment
- Convex Cloud for the backend deployment

See `docs/03_TECH_STACK.md`, `docs/04_ARCHITECTURE.md` and, for n8n hosting (Docker Compose, PostgreSQL for n8n's own data, HTTPS, HMAC, backups), `docs/17_N8N_SELF_HOSTING.md`. Self-hosting avoids any n8n Cloud trial or subscription; the VPS, domain, backup storage and any email delivery service still have their own costs.

## Documentation
The `docs/` directory is the project specification and development guide. Start with `CLAUDE.md`, then read `docs/13_DEVELOPMENT_PLAN.md` to understand the implementation phases.

## Local setup
Do not commit `.env.local`, Clerk secret keys, Convex deployment secrets, HMAC secrets or n8n credentials.

### Prerequisites
- Node.js 24 LTS (pinned in `.nvmrc`; run `nvm use`). Node 25 is not supported by the test tooling.
- pnpm 10.32.1 (pinned in `package.json` `packageManager`; `corepack enable` selects it automatically).

### First run
```bash
nvm use
pnpm install
cp .env.example .env.local   # then add the Clerk development keys
npx convex dev               # terminal 1: links the Convex dev deployment, writes NEXT_PUBLIC_CONVEX_URL
pnpm dev                     # terminal 2: http://localhost:3000
```

The Convex deployment needs `CLERK_JWT_ISSUER_DOMAIN` (your Clerk Frontend API URL) in its own environment variables, and Clerk's Convex integration must be active so session tokens carry `aud: "convex"`.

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
Set it to your production site on the production deployment when you deploy. Unpublished photos are deleted after 24 hours by a daily Convex cron.

For end-to-end tests, install the Playwright browser once:
```bash
pnpm exec playwright install chromium
```
### Loans and history
Requests, approvals, pickups and returns are Convex mutations (`convex/borrowRequests.ts`, `convex/loans.ts`); every status change is recorded in the append-only `requestEvents` table. An hourly Convex cron marks loans overdue. Requests created before Phase 8 can be given their history once with `npx convex run loans:backfillHistory` (idempotent; changes no statuses).

### Admin dashboard
`/admin` (Overview, Listings, Loans, Users / Trusted Lenders, Audit Log) is for accounts with the `admin` role; every admin query and mutation checks the role in Convex. Roles can't be set from the app: an operator with deploy access assigns them with the internal function, after the person has signed in once (find their `users` document ID in the Convex dashboard):
```bash
npx convex run admin:setRole '{"userId":"<users document id>","role":"admin","reason":"First admin"}'
```
Each role change is recorded in the admin audit log as an operator action. Use `"role":"user"` to remove the role.

The signed-in e2e tests use Clerk **development** test users (`+clerk_test` emails, code 424242), read from your local environment only: `E2E_CLERK_USER_EMAIL` / `E2E_CLERK_USER_PASSWORD` (borrower) and, for the borrowing tests, a second user `E2E_CLERK_OWNER_EMAIL` / `E2E_CLERK_OWNER_PASSWORD` (owner; used by `tests/e2e/borrowing.spec.ts`, `tests/e2e/lifecycle.spec.ts` and `tests/e2e/admin.spec.ts`), plus a third user `E2E_CLERK_ADMIN_EMAIL` / `E2E_CLERK_ADMIN_PASSWORD` who has been given the admin role on the development deployment with `admin:setRole` (`tests/e2e/admin.spec.ts`). Tests whose variables are missing are skipped. Never commit these values.

### Scripts
| Command | Purpose |
| --- | --- |
| `pnpm dev` | Start the Next.js development server |
| `pnpm build` / `pnpm start` | Production build / serve the production build |
| `pnpm typecheck` | Generate Next.js route types and run `tsc --noEmit` |
| `pnpm lint` | ESLint (zero warnings allowed) |
| `pnpm format` / `pnpm format:check` | Prettier write / verify |
| `pnpm test` | Vitest unit/component tests (`tests/unit`) and Convex function tests (`tests/convex`) |
| `pnpm test:e2e` | Playwright end-to-end tests (`tests/e2e`, desktop + mobile Chromium) |
| `pnpm check` | typecheck + lint + format check + unit tests |

CI (`.github/workflows/ci.yml`) runs the same checks plus the production build and Playwright tests.

### Design reference
`design/` holds the original Claude Design export and is an immutable visual reference. It is excluded from TypeScript, ESLint, Prettier and Tailwind scanning, and is never imported by the app. The original export is recoverable from the `design-baseline` Git tag.

Expected local services:
1. Next.js development server.
2. Convex development deployment (`npx convex dev`).
3. Clerk development application.

n8n isn't a required local service. A self-hosted development/demo instance runs on a VPS, connected to Convex development. It's only used for **mock** notifications. Convex sends real email to genuine development members without n8n (`docs/18_EMAIL_AND_PRIVACY.md`). There is no production instance. Local Docker Compose is optional, for offline workflow editing. See "Current status" in `docs/17_N8N_SELF_HOSTING.md`.

## Project status
The repository is expected to be built phase by phase. Do not claim a feature is implemented until it exists in code and its tests pass.

## Production note
Before production, configure separate development and production Clerk/Convex/n8n environments (n8n self-hosted on a VPS, see `docs/17_N8N_SELF_HOSTING.md`), domain restrictions, backups/retention policies, monitoring, webhook authentication, rate limiting and tested recovery procedures. See `docs/15_ENVIRONMENT_AND_DEPLOYMENT.md` and `docs/16_PRODUCTION_CHECKLIST.md`.
