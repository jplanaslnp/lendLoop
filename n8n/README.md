# LendLoop n8n workflows

Sanitized exports for the **development** n8n instance (Phases 10 and 11). They have **no email step and no email credential**. **The two Phase 10 workflows are only used in mock mode.** Their real emails are sent by Convex without contacting n8n (`docs/18_EMAIL_AND_PRIVACY.md`). Both are imported. The Phase 11 workflow is **published, and reminders are on** in development since 2026-12-01 (see "Overdue reminders" below). The main workflow is published and connected to Convex **development**. The error handler is published and linked to both workflows (2026-12-07).

Convex decides whether an event may run, and handles retries and duplicates. n8n checks the request, asks Convex for permission (a claim), runs the mock step and reports the result. Use **fake data only**.

| File | Purpose |
|---|---|
| `workflows/request-notification.json` | Receives an event, claims it, runs the mock step and reports the result |
| `workflows/overdue-reminders.json` | Once a day, gets the reminders that are due, asks Convex to send each one and saves the result |
| `workflows/error-handler.json` | Error Trigger. Logs a mock alert that keeps only the workflow name and execution ID, and sends nothing. Its successful runs are saved: that list is the alert log |

Never commit server addresses, URLs, versions that identify the server, security findings, credentials or real data. Keep those in private notes.

## What has been checked

**Done:** the HMAC test below, replay protection, all 11 notification kinds, and failures, retries and recovery, with fake data (`docs/DECISIONS.md`, Phase 10). n8n listed no saved runs.

**Not checked:** n8n's database, server and proxy logs, and backups (part of item 7 below). Repeat the HMAC test after an n8n update, or on any new instance **before connecting it**.

Server hardening, backup improvements and outside monitoring are postponed. They don't block the development mock connection, but they haven't been verified, and they're required before production or real data. The optional `check-server-readonly.sh` prints server settings and counts without changing anything or printing secrets. Keep its output private.

## Setup

1. Import the workflows. They must stay inactive. **Pasting a workflow into the editor drops its settings**, so n8n would save run data by default. Set step 5 by hand.
2. In `Webhook`, replace the path placeholder with a long random value (at least 20 letters, digits, `_` or `-`). Never use the `/webhook-test/` URL for real deliveries.
3. In `Settings`, replace both `.invalid` URLs with the Convex **development** endpoints. Never use production.
4. Create these credentials in n8n and select them in the nodes. Use a different random value of at least 32 bytes for each. Never put a value in a node, note, expression or chat.

| Node | Credential type | Value |
|---|---|---|
| `Webhook` | JWT Auth: passphrase, HS256 | Same as Convex `N8N_WEBHOOK_TOKEN` |
| `Expected Signature` | Crypto: HMAC secret | Same as Convex `LENDLOOP_CONVEX_TO_N8N_HMAC_SECRET` |
| `Blind Expected`, `Blind Received` | Crypto: HMAC secret | A separate value used only in n8n |
| `Sign Claim`, `Sign Result` | Crypto: HMAC secret | Same as Convex `LENDLOOP_N8N_TO_CONVEX_HMAC_SECRET` |

Convex also needs `N8N_WEBHOOK_URL` and `AUTOMATION_HEALTH_TOKEN`. Its four secrets must all be different. `N8N_WEBHOOK_TOKEN` is never sent: Convex uses it to sign an access token (JWT) that expires after 5 minutes.

5. **Before publishing**, open the workflow settings and check that all four save settings are off (failed, successful and manual runs, and progress), and that the timeout is 5 minutes. The error handler is the exception: it saves **successful** runs (its alert log) and nothing else.
6. Publish the error handler first (n8n only offers published workflows), then set **Error workflow** to `LendLoop error handler` in both workflows. The exports leave this setting out because it holds an instance-specific workflow ID.
7. Don't enable environment access for nodes. These workflows don't need it.

`mockOutcome` in `Settings` is `SENT`. For drills it can be `TEMPORARY`, `REJECTED` or `UNKNOWN`. Publish the change, then set it back to `SENT` and publish again.

## Overdue reminders (Phase 11)
Every day at 09:00 `Europe/Madrid` time, summer and winter (the workflow's own setting, not the instance's), the workflow makes signed requests to three Convex endpoints: `/automation/reminders/due`, `/send` and `/result`. It only handles reminder keys (a loan ID and a date) and fixed outcomes. Convex checks each loan and sends the email. Network errors are retried up to 3 times, which is safe because Convex sends each key at most once. If a reminder fails, the others continue, then the run is marked as failed.

**Never press "Execute workflow" while reminders are on: it sends real emails.** Setup:
1. Import it, and leave it inactive.
2. In `Settings`, replace the three `.invalid` addresses with the Convex **development** ones.
3. In `Sign Due`, `Sign Send` and `Sign Result`, choose the existing n8n-to-Convex HMAC credential. No new secret is needed.
4. Importing from a URL drops the settings and lets n8n choose credentials. Before the first run, check all three credentials, the save settings and the timeout (step 5 above), then reload the page and check the settings again. Set **Error workflow** to `LendLoop error handler` (step 6 above). Set the **time zone** to `Europe/Madrid` too, because it is also lost on import.

### Turn on, stop and go back
**Turn on reminders only after the project owner's explicit approval** (`docs/DECISIONS.md`, Phase 11). Development only:
1. Run `automation:status`: automation `ON`, mode `resend`, `canDeliver` true, no open failures and `remindersStartAt` null.
2. In n8n, reload the workflow. Check the three addresses, the three credentials, the four save settings, the 5-minute limit, the time zone and the 09:00 schedule.
3. In Convex, set `OVERDUE_REMINDERS_START_AT` to the **current** UTC time. Never use an earlier time. Run `automation:status` again and check `remindersStartAt`. Nothing is sent yet.
4. Publish the workflow. **Don't press "Execute workflow"**: once reminders are on, it sends real emails.
5. After the next 09:00 run, check that n8n's count of failed production runs hasn't gone up. The executions list stays empty, because runs aren't saved. Then check `automation:status` and the rows in `automationReminders`. If no loan has become overdue since the start time, there's nothing to send.

**Stop:** unpublish the workflow. That stops new reminders, but Convex can still retry ones already started. To stop those too, write down `OVERDUE_REMINDERS_START_AT`, then remove it: they're skipped on their next try. An email already accepted by Resend can't be recalled. Phase 10 emails keep working.

**Resume:** set **the same** start time again, then publish. A later time excludes loans due before it.

## What n8n stores

These points come from reading the source of the n8n version in use. Only the run list was checked on the real instance: it was empty.

- **Finished runs:** the main workflows save no run data. A failed request to Convex doesn't throw (`continueRegularOutput`), so its request and signature never reach the error workflow. The reminders workflow then stops at `Fail Run` with a fixed message.
- **While a run is active, and shortly after:** n8n creates a database row at the start that can include the webhook's headers and body. These hold the access token, the request signature and the event ID, but never a secret, personal data or notification content. After a production run ends, n8n marks the row for deletion. The next cleanup removes it (every 15 minutes by default). A crash can leave it for longer, and a database backup could include it.
- **Limits of that data:** the token and the signed timestamp stop being accepted after 5 minutes (n8n's and Convex's clocks must be correct), and Convex accepts each claim only once. This isn't the same as never storing a signature, and workflow settings can't remove that temporary row. **The project owner approved this for development mock tests only (2026-11-29)**, with these conditions: fake data only, no real email, no production use, no reusable secrets in run data, logs or backups, and the shortest safe retention. Replay protection and one-time claims must also be verified. The approval doesn't relax any other rule.
- **Manual runs:** n8n keeps them for a while even when saving is off. **Don't test with real requests in the editor.** Use fake data and throwaway credentials only.
- **Error workflow:** linked to both workflows. n8n passes it error metadata only: the message, the failing node's name and settings, a stack trace, and the workflow name and execution ID. It gets no input items. A throwaway failing workflow on the development instance confirmed this. The handler saves its successful runs as the alert log, and only these metadata fields are in them. Never let an HTTP step throw (keep `continueRegularOutput`), or its error could carry the request.
- **Outside the workflow:** server logs, the reverse proxy and backups have their own settings. Make sure none of them record request headers or bodies.

## HMAC test (before connecting an instance)

Use a separate temporary workflow with fake data and throwaway credentials. It must not call Convex. Check that:

1. `Expected Signature` matches a signature calculated independently over the **exact raw bytes**, including non-English text.
2. Changed spaces or bytes, the wrong secret, and missing, malformed or uppercase signatures are rejected.
3. Missing, expired or wrongly signed access tokens are refused before a run starts.
4. Wrong fields, environment, purpose or attempt are rejected. So are old or future timestamps, and oversized requests.
5. Every expression evaluates as expected. The binary data is gone after `Expected Signature`, and later steps don't need it.
6. Text signed by the outgoing Crypto nodes is sent **byte for byte**, and redirects aren't followed.
7. Sending the same valid request twice never gets a second claim (check this with Convex once connected). After a success, a rejection, a timeout and a failed node, look for the headers, signature and event ID in the run list, the database and the logs. Repeat this after the next cleanup. Don't copy the values into notes.
8. Failed HTTP steps don't throw, so the error workflow only gets fixed messages from `Fail Run`, never a request or signature.

If any check fails, stop and review the design. Don't enable environment access or weaken a check to make it pass.

## Pause and recover

- **Pause:** set `AUTOMATION_ENABLED=false` in Convex. New claims are refused, and valid results for claimed attempts are still recorded. **Don't change `AUTOMATION_START_AT`.** To resume, turn it back on and run `automation:processBatch`. If it was paused for more than 72 hours, also see `docs/18_EMAIL_AND_PRIVACY.md`.
- **Unpublish the n8n workflow** if requests must stop arriving. Convex keeps the events.
- **After fixing a setup error:** run `automation:retrySetupErrors` until it returns `0`. Time and attempt limits still apply.
- **Uncertain events:** check what happened before acknowledging or replaying them. A replay needs a fixed reason and, if the event was ever claimed, acceptance of the duplicate risk.
- **Rotate a secret:** pause, let active runs finish, replace both copies, test one fake event, then resume.
- **After restoring a backup:** keep everything paused. Check the credentials, URLs, inactive workflows and save settings first.

Deploy access allows all operator functions, so keep it limited.

## Exporting changes

1. Export an inactive workflow and remove credentials, webhook IDs, instance details, pinned data, real URLs and test data.
2. Check that the save settings are still off and that no email step was added.
3. Review the full diff and run the export tests (`tests/unit/n8nWorkflows.test.ts`) when they are approved.

## Docker Compose

`docker-compose.yml` runs n8n Community Edition with PostgreSQL. On a server, `--profile server` adds Caddy (HTTPS, only `/webhook/*` and `/healthz` public, editor limited to `EDITOR_ALLOWED_IPS`). `docker-compose.local.yml` binds n8n to `127.0.0.1:5678` without a proxy, for local editing. Copy `.env.example` to `.env` (mode 600 on a server) and never commit it.

```bash
docker compose -f docker-compose.yml -f docker-compose.local.yml up -d   # local
docker compose --profile server up -d                                    # VPS
```
