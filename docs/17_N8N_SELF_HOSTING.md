# 17 — n8n Self-Hosting (Docker on a VPS)

## Decision
LendLoop's workflow automation runs on **n8n Community Edition, self-hosted with Docker on a VPS**. n8n Cloud is **not allowed**, in any environment. The architecture must not depend on an n8n Cloud trial (for example the 14-day trial) or on a recurring n8n Cloud subscription.

Recorded in `docs/DECISIONS.md` ("Architecture decision: n8n self-hosted with Docker").

**Convex stays the source of truth** for all LendLoop application data: listings, requests, loans, users, automation events and reminder status. n8n stores only its own data: workflow definitions, credentials and execution history. Nothing in n8n is authoritative for LendLoop state, and losing n8n data must never lose application data.

## Current status (recorded 2026-11-29)
One n8n instance is running on a VPS. It is a **development/demo instance only**. It's connected to Convex **development**, but only used in mock mode. Convex now sends real email without contacting n8n (`docs/18_EMAIL_AND_PRIVACY.md`). There is no production instance.

The project owner provisioned and verified this setup manually. The rest of this document is the **target specification**: don't treat a requirement there as done unless it has been verified. **Additional security verification is pending.**

This repository is public, so the provider, server type and location, hostname, URL, server paths, volume names, exact versions and security status must be kept in private operations notes, not here.

### Verified setup (summary)
| Area | Verified state |
|---|---|
| VPS | one small cloud VPS (4 GB RAM) with a public IPv4 address |
| Host | Ubuntu LTS |
| Docker | Docker Engine running, Compose plugin installed, `docker run hello-world` succeeded |
| Compose services | n8n Community Edition (2.x), PostgreSQL and Caddy |
| URL | dedicated development/demo subdomain with a DNS A record; Caddy handles HTTPS on ports 80 and 443 |
| Volumes | four persistent volumes: n8n data, PostgreSQL data, Caddy data and Caddy configuration |
| Restart policy | `restart=unless-stopped` on all three containers |
| n8n | initial setup completed |

### Not done
- External backups and a tested restore.
- An automated PostgreSQL backup schedule.
- A backup strategy for the workflows and credentials.
- Checking n8n's database, server and proxy logs, and backups for request data. Temporary storage of expiring signatures is approved for development mock tests only, with conditions (`docs/DECISIONS.md`, Phase 10).
- Outside monitoring of the health endpoints.
- The production n8n instance, its domain and credentials, and production deployment.

### In the repository (Phase 12)
`n8n/docker-compose.yml` (n8n + PostgreSQL, plus a Caddy proxy under the `server` profile), `n8n/docker-compose.local.yml` (local override, `127.0.0.1:5678`), `n8n/Caddyfile` and `n8n/.env.example`. They follow the requirements below and were validated with `docker compose config`; they haven't been started from this repository. The development/demo instance predates these files and isn't yet aligned with them (limits, health checks, editor allow-list).

## Stack
| Part | Choice |
|---|---|
| Workflow engine | n8n Community Edition, official Docker image (`n8nio/n8n` / `docker.n8n.io/n8nio/n8n`), pinned to an exact version tag, never `latest` |
| Container runtime | Docker Engine and Docker Compose (v2 plugin) |
| Host | One Linux VPS (current Ubuntu LTS or Debian stable) |
| n8n persistence | PostgreSQL (official `postgres` image, pinned to an exact version), in its own container; see "Persistence decision" |
| HTTPS | Reverse proxy container with automatic Let's Encrypt certificates (Caddy recommended; Traefik or Nginx with certbot are acceptable) |
| Workflow source | Sanitized workflow JSON exports in this repository (`n8n/workflows/`) |

Community Edition features only. Paid features are not available and must not be relied on: n8n "Variables" (`$vars`), external secret stores, Git source control, SSO/LDAP and log streaming.

## Persistence decision (PostgreSQL)
- **Decision:** every server instance of n8n (development/demo and production) uses PostgreSQL (`DB_TYPE=postgresdb`) instead of its default SQLite file.
- **Why:**
  - n8n recommends PostgreSQL for production.
  - It behaves better under concurrent executions and heavy execution-history writes.
  - It can be backed up consistently while running, with `pg_dump`.
  - It survives n8n container upgrades independently.
- **Scope:** this PostgreSQL instance belongs to n8n only. It holds no LendLoop application data, and the app never reads from or writes to it. It is **not** a second application database. The rule "no separate PostgreSQL for the MVP" in `docs/03_TECH_STACK.md` is about application data and still holds.
- **Local (optional):** running n8n locally isn't required. When used, it runs the same Compose definition, with PostgreSQL, for parity with the servers. A plain SQLite volume is acceptable only for throwaway experiments.
- **Status:** approved. The development/demo instance includes a PostgreSQL container (see "Current status"). No production instance exists.

## Architecture
```
Internet ──443──▶ reverse proxy (TLS) ──▶ n8n :5678 ──▶ PostgreSQL :5432
                        │                    │
                        │                    └── HTTPS ──▶ Convex HTTP endpoints (signed write-back)
                        └── only /webhook/* public; editor restricted

Convex (cloud) ── signed HTTPS POST ──▶ https://<n8n-domain>/webhook/<path>
```
- **Exposed ports:**
  - Only the reverse proxy publishes ports, 80 (redirect and ACME) and 443.
  - n8n (5678) and PostgreSQL (5432) are reachable only on the internal Docker network, never on a host port.
- **Webhook URL:** `WEBHOOK_URL` is set to the public HTTPS base URL, so n8n generates correct webhook URLs behind the proxy.
- **Editor UI:** it is not a public surface. Protect it with n8n's owner account (strong password, plus 2FA where the edition supports it), and also with one of:
  - an IP allow-list at the proxy
  - an SSH tunnel (`ssh -L 5678:…`) or a VPN
  - a separate, access-restricted hostname
- **Local editor (if n8n is run locally):** protect it with local-only credentials, and never expose it publicly without TLS and authentication.

## Compose requirements (Phase 10 deliverable)
The development/demo instance already runs from a Compose file on the VPS, but that file isn't in the repository. In Phase 10, a sanitized version is added as `n8n/docker-compose.yml` (documented in `n8n/README.md`) and checked against the requirements below.

### Services
`proxy`, `n8n` and `postgres` on one private network. Every image is pinned to an exact version.

### Persistent volumes
| Volume | Mounted at | Holds |
|---|---|---|
| `n8n_data` | `/home/node/.n8n` | instance settings and the encryption key file |
| `postgres_data` | `/var/lib/postgresql/data` | workflows, credentials (encrypted), executions |
| `proxy_data` (Caddy: `caddy_data`, plus `caddy_config`) | proxy data directory | TLS certificates and ACME account |

### Automatic restart
`restart: unless-stopped` on every service. The VPS enables the Docker service at boot.

### Health checks
| Service | Check |
|---|---|
| PostgreSQL | `pg_isready` |
| n8n | HTTP `GET /healthz` returns 200 |
| proxy | the proxy's own health endpoint or a TCP check |

`n8n` starts only after PostgreSQL is healthy (`depends_on: condition: service_healthy`). An external uptime monitor also checks the public `https://<n8n-domain>/healthz`.

### Resource limits and logs
Memory limits per container, and Docker log rotation (`max-size` / `max-file`) so logs can't fill the disk.

### Execution data pruning
`EXECUTIONS_DATA_PRUNE=true` with a bounded `EXECUTIONS_DATA_MAX_AGE`. Execution history may contain personal data, so it is kept only as long as needed for debugging.

### Hardening
- `N8N_DIAGNOSTICS_ENABLED=false` (no telemetry).
- `N8N_SECURE_COOKIE=true`.
- `N8N_PROTOCOL=https`.
- Correct `N8N_HOST`, `WEBHOOK_URL`, `GENERIC_TIMEZONE` and `TZ`.

## Environment variables and secret management
- **Where values live:**
  - Real values live only in a server-side `.env` file next to the Compose file on the VPS, owned by the deploy user with mode `600`. Locally they live in an equivalent gitignored file.
  - The repository contains only `n8n/.env.example` with names and placeholders.
- **n8n variables:**
  - `N8N_ENCRYPTION_KEY`: encrypts stored credentials. Generate it once per environment, never change it casually, and **back it up separately from the database**. Without it, backed-up credentials can't be decrypted.
  - `DB_TYPE=postgresdb`, `DB_POSTGRESDB_HOST`, `DB_POSTGRESDB_PORT`, `DB_POSTGRESDB_DATABASE`, `DB_POSTGRESDB_USER`, `DB_POSTGRESDB_PASSWORD`, plus the matching `POSTGRES_*` variables for the database container.
  - `N8N_HOST`, `N8N_PROTOCOL`, `WEBHOOK_URL`, `GENERIC_TIMEZONE`, `TZ`.
  - The HMAC secrets (`LENDLOOP_CONVEX_TO_N8N_HMAC_SECRET` and `LENDLOOP_N8N_TO_CONVEX_HMAC_SECRET`) and the JWT secret (`N8N_WEBHOOK_TOKEN`) are Convex variables, not n8n container variables. Workflows read them from n8n credentials; see "HMAC secrets in n8n 2.x" below.
- **HMAC secrets in n8n 2.x (tested on the development instance):** n8n 2.x blocks `$env` by default, including in expressions. The workflows read their secrets from encrypted **Crypto** and **JWT Auth** credentials instead.
  - Keep environment access blocked. If the HMAC test ever fails (for example after an n8n update), review the design instead of turning access on.
  - Exported workflow JSON never contains a secret value or a credential reference.
- **Convex side:** the matching HMAC secrets and the n8n webhook URL are Convex environment variables (`npx convex env set …`), separate for dev and production. They never go in the Next.js browser bundle.
- **Notification providers:** credentials (for example an email API key) are stored as n8n credentials, encrypted with `N8N_ENCRYPTION_KEY`.
- **Separation and rotation:**
  - Use separate secrets per environment and per direction.
  - Rotate on exposure.
  - Never print secrets in logs or screenshots, and never commit them.

## Secure webhook endpoints and HMAC
Both directions follow the contract in `docs/11_AUTOMATION_N8N.md` (HMAC contract).

### Convex → n8n
- **Signing:** the request is HTTPS only. `X-LendLoop-Signature` is HMAC-SHA256 over the exact raw body, which includes the timestamp, event ID, environment and purpose. A JWT that expires after 5 minutes is checked before a run starts.
- **Checks in the workflow:** before accepting, the workflow checks the signature over the raw bytes (comparing through a second HMAC key), then the exact fields, environment, purpose and a recent timestamp. Convex prevents duplicates: it allows each attempt to be claimed once.
- **Rejection:** a failed check is rejected before any side effect.

### n8n → Convex
Write-backs call protected Convex HTTP actions. They are signed with a different secret and checked in Convex the same way, and the write is idempotent by event ID or reminder key.

### Webhook paths and proxy limits
- Webhook paths are long and unguessable, and still never relied on as the only protection.
- Production webhooks use the production path, not the test-webhook path.
- The proxy enforces a request-size limit and can rate-limit `/webhook/*`.

### Sensitive data
No personal data beyond the minimum in payloads (`docs/10_SECURITY.md`), and no secrets in query strings.

## VPS baseline
- **Login:** SSH key-only, with root login and password authentication disabled.
- **Updates:** a non-root deploy user, with automatic security updates enabled.
- **Firewall:** allows only 22 (optionally IP-restricted), 80 and 443.
- **DNS:** a dedicated subdomain per environment, one for development/demo (in use), and a separate one, not chosen yet, for production.
- **Server time:** NTP-synced, so HMAC timestamp checks work.

## Backup and recovery
### What to back up
| Item | Method | Frequency |
|---|---|---|
| n8n database | `pg_dump` (custom format) from the PostgreSQL container | at least daily, and before every upgrade |
| `N8N_ENCRYPTION_KEY` and the server `.env` | stored in a password manager or secret vault, **not** next to the database dumps | on creation and on change |
| `n8n_data` volume | archive of the volume | daily, or at least before upgrades |
| Workflow definitions | sanitized JSON exports in the repository (`n8n/workflows/`) | on every workflow change (reviewed in Git) |

### Storage and retention
- Copy backups off the VPS to separate storage, encrypted, with a retention period (for example 14 daily and 8 weekly).
- Remember that backups contain execution data and encrypted credentials.

### Recovery procedure (to be scripted and rehearsed before production)
1. Provision a VPS with the baseline above, and install Docker and Compose.
2. Restore the server `.env`, with the **same** `N8N_ENCRYPTION_KEY`.
3. Start PostgreSQL only, then restore the latest `pg_dump`.
4. Start n8n and the proxy, then confirm `/healthz` and that the TLS certificate is issued.
5. If the database is lost or too old, import the workflows from `n8n/workflows/` (`n8n import:workflow`) and recreate the credentials from the vault.
6. Activate the workflows and confirm the webhook URLs match the Convex environment variables.
7. Send a signed test event, check that the write-back reached Convex, and check the error workflow.

### Why missed events can be replayed
While n8n is down, Convex keeps undelivered events in its outbox (`docs/11_AUTOMATION_N8N.md`). It retries them for a limited time (72 hours if unclaimed, 23 hours after the first claim). After that they become failures an operator can review and replay. n8n downtime may delay notifications, but must never lose events or application data.

## Upgrades
Pin the n8n version. Before upgrading:
1. Read the release notes and breaking changes.
2. Back up the database and `n8n_data`.
3. Upgrade the dev/staging instance first and run the workflow checks.
4. Then upgrade production.

To roll back, restore the backup taken just before the upgrade.

## Workflow JSON in the repository
- Exports live in `n8n/workflows/` (file names in `docs/11_AUTOMATION_N8N.md`) and are the reviewed source of the workflow definitions.
- Before committing, remove credentials, credential IDs where possible, secret values, instance-specific URLs (use placeholders) and any personal data from pinned or sample data. Review every export diff for secrets.
- Import on a new instance with the n8n CLI or UI, then attach credentials manually.

## Environments
| Environment | Where | Talks to | Purpose |
|---|---|---|---|
| Development/demo (**running**) | the development/demo VPS, on its own subdomain | Convex **dev** deployment only (connected) | building, testing and demonstrating workflows end to end |
| Production (**doesn't exist**) | to be decided: its own VPS, or an isolated instance on the same VPS; own subdomain (for example `n8n.<domain>`) | Convex **production** deployment only | live notifications and reminders |
| Local (optional) | Docker Compose on the developer machine | nothing in the cloud | offline workflow editing and experiments |

- **Why the dev instance lives on the VPS:** the Convex dev deployment runs in the cloud and can't reach `localhost`. A dev instance with a public HTTPS subdomain lets Convex dev send signed webhooks to it, without an HTTPS tunnel. This was decided on 2026-11-29 (see `docs/DECISIONS.md`).
- **Approval:** the VPS and the development/demo instance are provisioned (see "Current status"). Creating the production instance, its domain and its credentials needs separate approval. The demo instance must never be promoted to production or connected to the Convex production deployment.

## Development and production separation
Development and production are **two independent n8n deployments** with nothing in common except, if they are on the same VPS, its hardware and reverse proxy. Only the development/demo instance exists. Where production runs is still to be decided.

### Isolation if both run on one VPS
- Each instance is its own Docker Compose project, in its own directory (for example `/opt/lendloop-n8n/dev` and `/opt/lendloop-n8n/prod`), with:
  - its own n8n container and PostgreSQL container
  - its own Docker network
  - its own volumes (`n8n_data`, `postgres_data`)
  - its own server `.env`
- **Shared proxy:** one reverse proxy routes each subdomain to its instance and issues a separate certificate for each. Neither n8n nor PostgreSQL publishes a host port, so the two instances can't reach each other's database.
- **Ports 80 and 443:** only one proxy on a VPS can use them. Caddy currently runs alongside the demo instance, so sharing this VPS means first moving it to its own Compose project, so that work on the demo instance can't take production offline.
- **Capacity:** the current VPS has 4 GB of RAM. Check that two n8n and PostgreSQL pairs fit, and set memory limits, before adding production to it.
- **Recommended alternative:** separate VPSes for dev and production give stronger isolation, at extra cost. The docs work for either setup.

### Workflows
- **Source of truth:** the reviewed exports in `n8n/workflows/` are the source for both instances.
- **Building:** workflows are built and changed on the **dev** instance only.
- **Promotion to production:**
  1. Export from dev and sanitize the export.
  2. Review it in Git.
  3. Import it into production.
  4. Attach the production credentials.
  5. Activate it.
- **Never in production:** nobody edits workflows directly there. An emergency fix made there is exported back to the repository immediately.
- **Exports carry no environment values.** Environment-specific values (webhook base URLs, Convex endpoint URLs, secrets) are supplied by each instance. URLs go in the workflow's `Settings` node, and secrets in n8n credentials.

### Credentials and secrets
| Item | Development | Production |
|---|---|---|
| `N8N_ENCRYPTION_KEY` | own value | own value |
| PostgreSQL user, password, database | own values | own values |
| Convex → n8n HMAC secret | own value | own value |
| n8n → Convex HMAC secret | own value | own value |
| Notification provider credentials | sandbox or test account, or the mock logger | live account |
| n8n owner account (editor login) | own account | own account; MFA where available |

- **No sharing:** no value is ever copied from one column to the other.
- **Backups:** dev credentials and secrets are backed up apart from production's, the same way.
- **Rotation:** rotating one environment's secret never requires touching the other.
- **Convex side:** the matching secrets and webhook URLs are set per deployment, with `npx convex env set …` for dev and `npx convex env set --prod …` for production.

### Webhook endpoints
- **Separate URLs:**
  - Development/demo: `https://<dev-n8n-domain>/webhook/<path>` (one LendLoop webhook exists)
  - Production: `https://n8n.<domain>/webhook/<path>`
- **Pointing:** the Convex dev deployment holds only the dev webhook URL and dev secrets, and the production deployment holds only production's. A mismatch fails closed, because each instance rejects signatures made with the other environment's secret.
- **Write-backs:** each instance holds only its own Convex deployment's HTTP endpoint URL. The dev instance can never write to production Convex, and the reverse.
- **Path values:** the dev and production webhook paths should use different random values, so a leaked dev URL reveals nothing about production.
- **Dev editor:** the dev editor is restricted like production's (IP allow-list, SSH tunnel or VPN). Only `/webhook/*` is public on either subdomain.

### Data
- **Test data only in dev.** Dev Convex also has the project owner's own account, so in mock mode, using it there can send event IDs to n8n. n8n never gets names, addresses or content.
- **Never in dev:** production executions, payloads and backups are never restored into dev.
- **Retention:** execution pruning applies to both instances. Dev may keep a shorter history.

## Costs
- **n8n:** Community Edition is free to self-host. There is no n8n Cloud trial and no n8n Cloud subscription.
- **Remaining costs:**
  - the VPS (and any snapshot or backup storage it offers)
  - the domain
  - off-site backup storage
  - any external email or notification delivery service (for example a transactional email provider), which may have its own pricing or free-tier limits
  - optional uptime monitoring
- **Operations:** the team owns updates, backups, monitoring and incident response for the n8n host.
- **Licence:** Community Edition is distributed under n8n's Sustainable Use License, which permits using it to automate LendLoop's own processes. Review the licence before any change in how n8n is offered (for example hosting it for third parties).
