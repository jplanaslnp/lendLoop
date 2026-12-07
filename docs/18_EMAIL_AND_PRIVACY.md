# 18 — Transactional Email and Privacy

## Status (2026-11-30)
**Real email is on in development, for genuine members** (`NOTIFICATION_MODE=resend`, `EMAIL_AUDIENCE=members`), as the project owner authorized. All genuine accounts are on development. Production has no users, hosting or Clerk environment, and nothing is set up there.

- **Who gets email:** members whose primary address Clerk has verified. Clerk test accounts (`+clerk_test`), reserved domains such as `example.com`, demo profiles, and banned or disabled accounts are skipped.
- **Checked live, sent only to the project owner:** real steps in the app sent request, approval, ready, pickup, return, return-confirmed and cancellation emails from the verified domain. All eight were delivered on the first attempt. After the fix described below, LendLoop marked emails as sent about 2 seconds after each action. Notices to test accounts were skipped. In a real loan between members, the other person gets their own emails. For the owner's side of each loan, temporary test code used the app's own status changes.
- **Checked earlier, through n8n (no longer used for email):** Resend's real signed webhooks, duplicates, an outage and a lost Resend answer. Samples of all 11 kinds were delivered. The same send, retry and webhook code is still used, and the direct path has its own tests.
- **Not tested live:** bounces, complaints and suppressions (Resend's test addresses weren't approved), the limits and most provider errors. They're tested with fakes.
- **"Delivered" means the recipient's mail server accepted the email.** It can still be in spam or another tab. **On 2026-11-30, Gmail put these emails in spam.** Resend's only warning was that the `localhost` link didn't match the sending domain. Sending from this subdomain is also new. Emails now have no link until the app has a public HTTPS address, and no hidden preview text. Whether this gets them into the inbox hasn't been confirmed. SPF and DKIM are set up, and the parent domain's DMARC policy (`p=none`) covers it.
- **No links yet:** the app isn't hosted, so emails have no link. Once it is, set `APP_PUBLIC_URL` to its HTTPS address. It should be on the same domain as the sender, because spam filters check whether they match.
- **Production:** still needs the project owner's explicit approval, its own setup, and a code change (the code only accepts development).

## How it works
1. A loan change saves its notification in the same transaction and asks for the **one shared wake-up** (`convex/lib/automationWake.ts`), about 1 second later. There is never one job per event. After each batch, the next wake-up is set for the next due event or lock expiry. An hourly cron is only a backup: about 720 calls a month when idle.
2. `automation:processBatch` locks up to 10 due events and schedules one `emailDelivery:sendBatch` for them. **n8n isn't contacted**, its claims are refused, and it can't report results. It's only used in mock mode.
3. Convex asks Clerk for the member's **current, verified primary address**. Missing, unverified, banned or not-allowed recipients are skipped. If Clerk can't answer, Convex tries again later.
4. Convex checks everything again, applies the limits, then saves the claim and the exact email **before** calling Resend.
5. Convex records Resend's answer. Signed webhooks (`POST /resend/webhook`) then add delivery updates.

**Quick steps:** a loan can move on before a notice is sent, for example when the owner approves it and marks it ready seconds later. The notice is still sent unless:
- the **recipient** has acted since, so they already know;
- the request has since been declined or cancelled, so the notice would be misleading; or
- the loan has moved on and the notice is more than 10 minutes old, so an outage doesn't send a burst of old news.

Until this was fixed on 2026-11-30, any status change before the email went out caused it to be skipped (`SUPERSEDED`), so real approval emails were lost. The fix was checked live: both emails arrived when the request was approved and marked ready in the same transaction. Creating a listing doesn't notify anyone.

## Duplicates and unclear results
- **Same request every time:** each event has one idempotency key (`lendloop-event-<event ID>`) and one frozen email. Resend keeps a key for 24 hours, so Convex stops retrying 23 hours after the first claim.
- **Unclear results:** timeouts, network errors, unexpected answers and 5xx errors may have been sent. Convex **retries them automatically, with the same key and email**. If it's still unclear, the event ends as `failed / UNCERTAIN`. A webhook can also settle it.
- **No changes partway:** after the first claim, a new address (`RECIPIENT_CHANGED`) or another delivery mode (`MODE_CHANGED`) ends the event. It is never sent to the new address.
- **Replays:** a replay is a **new email with a new key**. Check Resend's log first.
- **Before changing the Resend account:** pause, and wait until no real-email event is open. Keys don't carry over.

| Resend's answer | Result |
|---|---|
| 200 with an ID | Sent |
| 429 rate limit | Retried soon |
| 429 quota | Retried in about 6 hours |
| 401, 403, 404, 405 | Setup error: retried in about 6 hours; the health check fails |
| 400, 422 | Failed (`REJECTED`) |
| 409, same key with other content | Failed (`UNCERTAIN`), never retried |
| Other 409s, 5xx, timeout, anything else | Unclear: retried with the same request |

## Delivery problems and limits
- **Webhooks:** the signature (Svix format) is checked over the exact body, with a 5-minute limit. Updates for other apps or environments are ignored. Late, repeated or out-of-order updates never move a status backwards.
- **Blocked addresses:** a permanent bounce, a complaint or a Resend suppression blocks the address. Only a keyed hash (HMAC) is stored. Temporary bounces don't block it.
- **Limits over 24 hours:** 50 emails in total (later ones wait) and 20 per member (later ones are skipped). Both are below Resend's free limit of 100 a day. They must be reviewed before production.
- **Health:** `GET /automation/health` also returns 503 after a complaint, or three delivery problems, in the last 24 hours. Outside monitoring isn't set up.

## Settings (Convex only)
| Name | Use |
|---|---|
| `NOTIFICATION_MODE` | `mock` (default) or `resend` |
| `EMAIL_START_AT` | UTC time when real email was turned on. Older events are never emailed |
| `EMAIL_AUDIENCE` | `test` (default): only `EMAIL_TEST_RECIPIENTS`. `members`: genuine members with a verified address |
| `EMAIL_TEST_RECIPIENTS` | 1–5 full addresses, separated by commas. No wildcards. Required for `test` and for samples |
| `APP_PUBLIC_URL` | The app's address. Emails only link to it if it's HTTPS |
| `EMAIL_FROM` | `Name <address>`. `members` needs our own verified domain. Otherwise the default is Resend's shared test sender, which can only email the account's owner and tracks opens |
| `OVERDUE_REMINDERS_START_AT` | UTC time when overdue reminders (Phase 11) were turned on. Without it, they're off. Loans due earlier never get one. Never move it earlier |
| `RESEND_API_KEY` (secret) | "Sending access" only |
| `RESEND_WEBHOOK_SECRET` (secret) | The webhook's signing secret. The webhook must use the deployment's exact `.convex.site` address, **including any region**. Without it, every update gets a 404 |
| `CLERK_SECRET_KEY` (secret) | Development key only (`sk_test_…`). It has broad access |
| `EMAIL_HASH_SECRET` (secret) | At least 32 random bytes. Changing it makes existing blocks stop working |

Anything missing or invalid turns delivery off. It never falls back to another mode.

## Operations
Run these with deploy access (`npx convex run …`):
- **Turn on real email (development):** check that nothing is open. Set `EMAIL_START_AT` to the current time, **so old events are never emailed**. Then set `NOTIFICATION_MODE=resend` and run `automation:processBatch`. Run `automation:closeBacklog` until it returns 0.
- **Email only the test addresses:** set `EMAIL_AUDIENCE=test`.
- **Go back to mock:** set `NOTIFICATION_MODE=mock`. First wait for open real-email events to finish, or they end as `MODE_CHANGED` or `UNCERTAIN`.
- **Pause:** set `AUTOMATION_ENABLED=false`. Events stay saved. The only idle calls are the hourly backup, which stops before using the database, and the daily cleanup. After turning it back on, run `automation:processBatch`.
- **After more than 72 hours paused:** older unclaimed events expire as failures. Clear them with `automation:acknowledgeExpired` until it returns 0. Claimed or unclear events still need a person to check them.
- **Overdue reminders:** to stop only these, unpublish their n8n workflow and remove `OVERDUE_REMINDERS_START_AT`, but write the time down first. To resume, set **the same time again**, because a later one excludes loans due before it. Don't turn them on before the checks in `docs/DECISIONS.md` (Phase 11).
- **Send samples:** `emailTest:sendSamples '{"run":"check-1","kinds":["request_created"]}'`. They use made-up details, and by default go to the first test address. `simulate` sends to one of Resend's test addresses instead.
- **Unblock an address:** `emailTest:unsuppress '{"email":"…"}'`. Do this only when the member asks and the problem is fixed. Resend has its own block list too.
- **Check state:** `automation:status` shows the mode, the next wake-up, failures and recent delivery problems. It never shows addresses.

## GDPR and privacy review
This is a technical review, **not legal advice**. A qualified person must confirm the points marked "decide" before production.

### Data used
| Data | Where | How long |
|---|---|---|
| Event IDs, recipient ID, delivery status and Resend's email ID | Convex | 90 days after it ends (failures: 90 days after they're handled) |
| Never-claimed events left by a long pause | Convex | Deleted once they're 90 days old |
| Address and email content | Convex, only while the email is open | Deleted when the event ends (retries stop at 23 hours). During a pause, kept until delivery runs again |
| Blocked address, as a keyed hash | Convex | Until removed (decide) |
| Address, content, delivery logs and webhook data | Resend | 30 days on Resend's standard plans |
| Event ID and expiring signatures (mock mode only) | n8n, temporarily | Until n8n's cleanup. Its database, logs and backups **haven't been checked** |

LendLoop never uses its own stored address (`users.email`) to send email. Content is limited to the item name, dates, status and one link. Names, messages, pickup notes and street addresses are never included. A keyed hash is still personal data, because it can be linked to a person.

### Findings
1. **US storage (decide):** Resend stores email data **in the US, whatever the sending region**. An EU region only changes where email is sent from. Its data processing agreement includes the EU's standard contractual clauses. Review it and Resend's subprocessors, and keep a transfer assessment.
2. **Legal basis (decide):** these are service messages about a member's own loans, so the contract or legitimate interests probably apply. Record the choice. Don't add marketing: it has different rules.
3. **Privacy notice (required):** name Resend, Clerk, Convex and the hosting providers. Explain the purposes, retention and US transfers. Terms acceptance still isn't recorded (`docs/DECISIONS.md`).
4. **Tracking:** LendLoop's emails have no images or tracking links. During testing, Resend's shared test sender recorded an **open**. Members get email from the verified domain, which has open and click tracking off.
5. **Member rights (required):** there is no tested process for access or erasure. Deleting a Clerk account stops email but doesn't erase LendLoop's data. Agree how to handle members with loan history. Deleting a single email at Resend requires contacting its support.
6. **Item names:** members write them, so they could contain personal data. Link-like names are replaced, but names aren't otherwise checked.
7. **Retention (decide):** confirm 90 days, and how long to keep blocked hashes. Removing a complaint could email someone who objected.
8. **Access:** a Clerk secret key can read and change every account. Limit deploy access, require multi-factor sign-in for the Resend, Clerk and Convex accounts, and plan key rotation.
9. **Records (required):** add email to the processing records, sign or review each provider's agreement, agree a breach process, and check whether a DPIA is needed. At this scale it probably isn't, but that must be confirmed.
10. **n8n:** it isn't used for real email, so this only matters in mock mode. Its temporary storage of event IDs and expiring signatures is approved only for development tests: mock tests with fake data and, since 2026-11-30, email tests to the project owner's own address. They must be kept for as short a time as possible. Finish the postponed server checks before using it with real data.

### Before production
The project owner has approved email to development members. The GDPR items marked "required" or "decide" above are still open and matter for members in development too, especially the privacy notice.

- [ ] The project owner's explicit approval, plus the items above.
- [ ] A verified sending domain with tracking off, separate production keys and webhook, and reviewed DMARC. Explain any DNS change first.
- [ ] Production limits, outside monitoring and someone responsible for alerts.
- [ ] The production code change, reviewed, with live bounce and complaint tests.
- [ ] A support contact, and a decision on notification preferences.
