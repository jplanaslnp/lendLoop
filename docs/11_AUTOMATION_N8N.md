# 11 — n8n Automation Architecture

## Hosting
n8n Community Edition, self-hosted with Docker on a VPS. n8n Cloud is not allowed. Infrastructure (Docker Compose, PostgreSQL for n8n persistence, HTTPS, webhook exposure, restart policy, health checks, secrets, backup and recovery) is specified in `docs/17_N8N_SELF_HOSTING.md`.

**Status:** the Convex side of Phase 10 is running on Convex **development** and now sends **real email to genuine members, directly from Convex without n8n** (`docs/18_EMAIL_AND_PRIVACY.md`). The flow below is the **mock mode** fallback. It was tested with fake data, including failures, retries and recovery. Nothing is configured in production. See `n8n/README.md` and `docs/DECISIONS.md` (Phase 10). Overdue reminders (Workflow B) are Phase 11.

## Principles
- Convex is the source of truth.
- n8n orchestrates external side effects only.
- No direct browser-to-n8n calls.
- Payloads contain the minimum fields required.
- All writes back to Convex are authenticated and idempotent.
- Failed executions must be visible.

## Workflow A — Borrow request/status notification

### Trigger
A borrow request is created or changes status in Convex.

### Flow
1. `convex/lib/history.ts` saves the status change, its history event and its `automationEvents` row in one transaction.
2. One shared wake-up, about 1 second later, runs `automation:processBatch`. It locks up to 10 due events, schedules one `automationSender:run` for the whole batch and sets the next wake-up. The sender makes one signed request to n8n per event (5 at a time, 10 seconds each). There's never one job per event, and an hourly cron is only a backup.
3. n8n checks a short-lived access token (JWT), the HMAC over the exact raw body, and the exact fields, environment, purpose and timestamp. It answers `202`, which only means it received the request.
4. n8n sends a signed **claim** to Convex. Convex allows each attempt once, after checking the request, its history, listing, status and recipient again. It answers `mock` or `stop`, never with content or personal data. In real-email mode, n8n is never contacted and its claims are refused.
5. n8n runs the mock step and sends a signed **result**: `SENT`, `TEMPORARY`, `REJECTED` or `UNKNOWN`.
6. Convex decides about retries, duplicates, outdated notices and unclear results. n8n holds no business rules and never retries by itself.

### Request body
```json
{
  "v": 1,
  "environment": "development",
  "purpose": "dispatch",
  "eventId": "Convex document ID",
  "attempt": 1,
  "timestamp": 1764579600000
}
```
Claims use the same fields with `purpose: "claim"`. Results use `purpose: "result"` and add `outcome`. No recipient, status, names or content is sent.

## Workflow B — Daily overdue reminders

**Status:** on in development since 2026-12-01. The daily runs from 2026-12-02 to 2026-12-07 were checked: one reminder per overdue loan per day, one attempt each, written back as `SENT`. For step 5, the project owner chose real email on 2026-12-01: n8n asks Convex to send each reminder, and Convex emails it through Resend, so n8n never gets addresses or content. See `docs/DECISIONS.md` (Phase 11).

### Trigger
n8n Schedule Trigger, once daily at a configured time and timezone.

### Flow
1. Schedule Trigger starts workflow.
2. HTTP Request calls a protected Convex overdue endpoint.
3. Convex returns only overdue loans eligible for a reminder and a deterministic reminder key.
4. n8n iterates through results.
5. Send one reminder per eligible borrower/loan.
6. Write result back to Convex using reminder key.
7. Convex records status only once for that reminder key.
8. Workflow records errors and continues with remaining items where safe.

### Idempotency
Use deterministic key, for example:
`overdue:<loanId>:<YYYY-MM-DD>:<reminderType>`

Before sending, check whether that reminder key is already marked sent. Write-back must be idempotent. Consider the delivery ambiguity where a provider accepted a message but the workflow timed out before write-back; use provider idempotency support where available, otherwise document at-least-once delivery risk.

## HMAC contract
Agree one canonical signing format and implement the same algorithm in both systems.

Agreed format (tested with the development n8n; test it again after n8n updates):
- `X-LendLoop-Signature`: lowercase hex HMAC-SHA256 over the **exact raw body**. The timestamp, event ID, purpose and environment are inside the body, so they are signed too. The key is the secret's UTF-8 bytes.
- Convex to n8n only: `Authorization: Bearer <JWT>` (HS256, valid for 5 minutes). It lets n8n refuse unknown callers before a run starts, and doesn't replace the HMAC. The JWT secret itself is never sent.

Requirements:
- Verify raw body bytes/text exactly as signed.
- Constant-time signature comparison.
- Reject missing headers, malformed signatures and stale timestamps.
- Use separate secrets for each direction or endpoint where practical.
- Add replay/idempotency protection using event ID.
- Never store secret in workflow JSON. n8n reads them from encrypted credentials (JWT Auth and Crypto), never from `$env`. See "HMAC secrets in n8n 2.x" in `docs/17_N8N_SELF_HOSTING.md`.

## Failure handling
- Configure retry with bounded attempts and backoff.
- Add n8n Error Trigger workflow or equivalent error path.
- Persist failed event status in Convex.
- Do not silently drop an event.
- Avoid infinite retry loops.
- Keep a manual replay procedure documented.
- Redact payloads from execution logs where they may contain personal data.

## Exported workflow files
Store sanitized exports in:
- `n8n/workflows/request-notification.json`
- `n8n/workflows/overdue-reminders.json`
- `n8n/workflows/error-handler.json` (if separate)

Before committing exports:
- remove credentials;
- remove secret values;
- remove environment-specific URLs where possible or replace with documented placeholders;
- verify no tokens or personal data remain.

## Runtime environments
Development uses the development/demo instance on the VPS, and production will be a separate, isolated instance. Local Docker Compose is optional, for offline workflow editing. During the automation phase, add a sanitized Docker Compose definition to the repository (`n8n/docker-compose.yml`, n8n + PostgreSQL, plus the HTTPS reverse proxy for a VPS), with persistent volumes, `restart: unless-stopped` and health checks. The editor is never a public surface: protect it with the n8n owner account and restrict it further on the VPS (IP allow-list, SSH tunnel or VPN). Only the webhook paths are publicly reachable, over HTTPS. If n8n is run locally, keep its data in a local volume, protect the editor with local-only credentials, and never expose it publicly without TLS and authentication. Details and the backup/recovery procedure: `docs/17_N8N_SELF_HOSTING.md`.

## Bonus UI
Done in Phase 12: the loan detail panel shows when the latest overdue reminder was sent (“Reminder sent 2 days ago”, or “Reminder sent to Bruno today” for the owner). `borrowRequests.mine` and `loans.incoming` return `lastReminderAt` from `automationReminders` (`convex/lib/reminderActivity.ts`): only the time of the latest `sent` reminder, only to the loan's borrower and owner. The browser never calls n8n.
