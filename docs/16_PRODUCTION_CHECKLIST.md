# 16 — Production Checklist and Production Note

## Application
- [ ] Next.js production build succeeds.
- [ ] Responsive layouts checked on desktop and mobile.
- [ ] Public Explore returns only approved public fields.
- [ ] Authenticated routes/actions protected.
- [ ] All user permissions enforced in Convex.
- [ ] Admin permissions enforced and audited.
- [ ] Listing and loan lifecycle tested.
- [ ] Date overlap concurrency tested.
- [ ] Empty/loading/error states handled.
- [ ] Accessibility basics checked.

## Clerk and Convex
- [ ] Separate production Clerk instance/configuration.
- [ ] Separate production Convex deployment.
- [ ] Clerk JWT integration verified in production.
- [ ] Admin role bootstrap secured.
- [ ] Convex functions validated and indexed.
- [ ] No privileged secrets in browser bundle.

## n8n
These items are for the **production** instance, which doesn't exist yet. The running development/demo instance doesn't complete any of them; its status is in `docs/17_N8N_SELF_HOSTING.md`, "Current status".

- [ ] Production n8n instance, isolated from development/demo, with its own domain, credentials and secrets.
- [ ] n8n Community Edition self-hosted with Docker Compose on the VPS (no n8n Cloud).
- [ ] Every image pinned to an exact version (n8n, PostgreSQL, proxy).
- [ ] PostgreSQL used for n8n persistence, reachable only on the internal Docker network.
- [ ] Persistent volumes for n8n data, PostgreSQL and TLS certificates.
- [ ] `restart: unless-stopped` and health checks on every container; Docker enabled at boot.
- [ ] HTTPS with valid certificates; only ports 80/443 (and restricted SSH) open.
- [ ] Editor UI restricted (owner account plus IP allow-list, SSH tunnel or VPN); only webhook paths public.
- [ ] Server `.env` mode 600, not in Git; `N8N_ENCRYPTION_KEY` stored separately in a vault.
- [ ] Daily off-VPS backups (`pg_dump`, `n8n_data`) and a rehearsed restore.
- [ ] External uptime check on `/healthz`.
- [ ] Request notification workflow imported and enabled.
- [ ] Overdue reminder workflow imported and enabled.
- [ ] Error workflow configured.
- [ ] HMAC verified in both directions.
- [ ] Idempotency tested under retries.
- [ ] Workflow exports contain no credentials/secrets.
- [ ] Failed executions visible and actionable.

## Operations
- [ ] HTTPS and custom domain.
- [ ] Environment variables set per environment.
- [ ] Backups/retention plan.
- [ ] Monitoring and alerting.
- [ ] Rate limiting/abuse controls.
- [ ] Privacy policy and terms reviewed.
- [ ] Data retention/deletion policy defined.
- [ ] Incident and secret-rotation procedure.

## Email
- [ ] Every item in `docs/18_EMAIL_AND_PRIVACY.md`, "Before production".

## Short production-readiness note
The MVP architecture is suitable for a small-to-medium evaluation deployment. Before real production use, I would add a formal operational review of Convex access patterns and limits, stronger abuse/rate controls, provider delivery guarantees, structured monitoring/alerting, automated backup/restore exercises, privacy/legal review, and a documented incident response process. n8n is self-hosted (Community Edition, Docker on a VPS), so the team owns its patching, backups, monitoring and recovery; I would validate VPS sizing and webhook throughput under expected load, and consider a dedicated notification provider with delivery tracking if notifications become business-critical.
