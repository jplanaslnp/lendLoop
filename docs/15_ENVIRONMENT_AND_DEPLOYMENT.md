# 15 — Environment and Deployment

## Environments
Maintain separate development and production environments for:
- Clerk;
- Convex;
- n8n;
- Next.js deployment.

Never point local development at production data by default.

For n8n, development and production must be two independent self-hosted instances. Only the development/demo instance exists, and it's connected only to Convex development. Each instance has its own subdomain, Compose project, database, credentials, HMAC secrets and webhook endpoints. The dev instance may talk only to the Convex dev deployment and production only to the Convex production deployment; workflows move from dev to production only through the reviewed exports in `n8n/workflows/`. See `docs/17_N8N_SELF_HOSTING.md`, "Development and production separation".

## Environment variables
Create `.env.example` with names and placeholders only. Exact variable names must follow the selected SDK versions and deployment configuration.

Expected categories:
- `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`
- `CLERK_SECRET_KEY` (server only)
- `NEXT_PUBLIC_CONVEX_URL`
- `CONVEX_DEPLOY_KEY` (deployment/CI only; never browser)
- Convex deployment only (Phase 10; delivery stays off until all are valid): `AUTOMATION_ENABLED`, `AUTOMATION_ENV`, `AUTOMATION_START_AT`, `NOTIFICATION_MODE` (`mock` or `resend`), `N8N_WEBHOOK_URL`, `N8N_WEBHOOK_TOKEN`, `LENDLOOP_CONVEX_TO_N8N_HMAC_SECRET`, `LENDLOOP_N8N_TO_CONVEX_HMAC_SECRET` and `AUTOMATION_HEALTH_TOKEN`. The last four are secrets: at least 32 bytes each, and all different. `APP_PUBLIC_URL` is optional in mock mode. Real email settings: `docs/18_EMAIL_AND_PRIVACY.md`
- notification provider credentials (stored in n8n credentials where possible)
- `NEXT_PUBLIC_APP_URL` where required

Do not assume all secrets belong in the Next.js environment. Prefer n8n credentials for provider credentials and Convex environment variables for backend-only secrets.

The n8n instance has its own server-side `.env` next to its Compose file (never committed; `n8n/.env.example` holds names only): `N8N_ENCRYPTION_KEY`, the `DB_POSTGRESDB_*` / `POSTGRES_*` database settings, `N8N_HOST`, `N8N_PROTOCOL`, `WEBHOOK_URL`, `GENERIC_TIMEZONE` and `TZ`. The HMAC and JWT secrets are n8n credentials, not container variables. See `docs/17_N8N_SELF_HOSTING.md`.

## Local development
Expected:
1. Install dependencies with pnpm.
2. Configure Clerk development keys.
3. Configure Convex development deployment.
4. Run `npx convex dev` in its own terminal.
5. Run `pnpm dev`.
6. For automation work (Phase 10 onwards), use the development/demo n8n instance on the VPS. Local Docker Compose is optional, for offline workflow editing.

## n8n Docker Compose (self-hosted)
n8n is always self-hosted: n8n Community Edition with Docker Compose on a VPS, with isolated development and production instances. n8n Cloud is not allowed. The development/demo instance is running; its Compose file isn't in the repository. Add a sanitized `n8n/docker-compose.yml` to the repository in the automation phase with n8n, PostgreSQL (n8n persistence only) and, on the VPS, an HTTPS reverse proxy; persistent volumes; `restart: unless-stopped`; health checks; every image (n8n, PostgreSQL, proxy) pinned to an exact version. If n8n is run locally, use local-only credentials, protect the editor with them, and never expose it publicly without TLS and authentication. Do not commit actual credentials. Document the supported n8n version and update it deliberately. Full requirements, the VPS baseline and the backup/recovery procedure: `docs/17_N8N_SELF_HOSTING.md`.

## Deployment recommendation
- Next.js: Vercel.
- Convex: Convex Cloud.
- Clerk: Clerk hosted service.
- n8n: n8n Community Edition, self-hosted with Docker Compose on a VPS: HTTPS reverse proxy, PostgreSQL for n8n's own data, persistent volumes, automatic restart, health checks, restricted editor, backups and monitoring. n8n Cloud is not used (no trial, no subscription).

## Costs
The architecture doesn't depend on an n8n Cloud trial or subscription; n8n Community Edition is free to self-host. Costs that remain: the VPS, the domain, off-site backup storage, any external email/notification delivery service, and the Vercel, Convex and Clerk plans in use. Each has its own pricing and free-tier limits.

## CI/CD
GitHub Actions should run:
- install with frozen lockfile;
- typecheck;
- lint;
- unit/integration tests;
- production build.

Deployment secrets must be stored in the CI platform, not repository files.

## Production safeguards
- Separate production Clerk and Convex projects.
- Restrict admin bootstrap.
- Verify all webhook URLs and signatures.
- Back up workflow definitions (sanitized exports in `n8n/workflows/`), the n8n PostgreSQL database (`pg_dump`), the `n8n_data` volume and, separately, `N8N_ENCRYPTION_KEY`; rehearse the restore procedure in `docs/17_N8N_SELF_HOSTING.md`.
- Configure domain, HTTPS and allowed origins.
- Establish monitoring and alerting.
- Test rollback and restore procedures.
