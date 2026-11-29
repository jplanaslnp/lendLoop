import type { Doc } from "../_generated/dataModel";

/**
 * Delivery limits and decisions for outbox events (Phase 10). Pure
 * functions: convex/automation.ts applies them inside its transactions.
 */
type AutomationEvent = Doc<"automationEvents">;
export type AutomationCode = NonNullable<AutomationEvent["lastErrorCode"]>;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Expired locks handled, and due events started, per run. */
export const BATCH_SIZE = 10;
export const LOCK_MS = 10 * MINUTE;
export const MAX_ATTEMPTS = 20;
/** How long an event that was never claimed can be delivered. */
export const UNCLAIMED_WINDOW_MS = 72 * HOUR;
/**
 * How long after its first claim an event can be claimed again. Below the
 * provider's 24-hour duplicate protection, with room for a slow run.
 */
export const CLAIMED_WINDOW_MS = 23 * HOUR;
export const RETENTION_MS = 90 * DAY;
/**
 * Real email limits over 24 hours, counted by first claim (retries are the
 * same email). Both are below Resend's free limit of 100 emails a day.
 */
export const EMAIL_DAILY_LIMIT = 50;
export const EMAIL_RECIPIENT_LIMIT = 20;
export const EMAIL_LIMIT_WINDOW_MS = DAY;
/** Delivery problems within a day that make the health check fail. */
export const PROBLEM_LIMIT = 3;
/** Short, so emails are quick; it still groups changes made together. */
export const WAKE_DELAY_MS = 1_000;
/** Emails sent at the same time; Resend allows 10 requests a second. */
export const EMAIL_CONCURRENCY = 2;
/** Requests to n8n at the same time, and the time limit of each one. */
export const SEND_CONCURRENCY = 5;
export const SEND_TIMEOUT_MS = 10_000;
/** When the health check reports an unfinished event or a stuck lock. */
export const LATE_MS = 30 * MINUTE;
export const STUCK_LOCK_MS = 5 * MINUTE;

/** Delay after attempt 1, 2, 3, 4 and 5; then LATER_RETRY_MS. */
const RETRY_DELAYS_MS = [
  1 * MINUTE,
  5 * MINUTE,
  15 * MINUTE,
  1 * HOUR,
  3 * HOUR,
];
const LATER_RETRY_MS = 6 * HOUR;
const JITTER = 0.2;

/** The delay after `attempt` (1-based); `random` is in [0, 1). */
export function retryDelay(attempt: number, random: number): number {
  return withJitter(RETRY_DELAYS_MS[attempt - 1] ?? LATER_RETRY_MS, random);
}

function withJitter(delay: number, random: number): number {
  return Math.round(delay * (1 - JITTER + 2 * JITTER * random));
}

export type DispatchFailure = "DISPATCH_FAILED" | "SETUP_ERROR";

/**
 * What an answer from n8n means, or null when it accepted the request
 * (only 202). Busy or failing servers are retried normally. Anything else,
 * including a redirect (which some runtimes report as status 0), needs an
 * operator.
 */
export function dispatchFailureFor(status: number): DispatchFailure | null {
  if (status === 202) return null;
  return status === 408 || status === 429 || (status >= 500 && status <= 599)
    ? "DISPATCH_FAILED"
    : "SETUP_ERROR";
}

/** No attempt may start, and no claim succeed, from this instant on. */
export function deliveryDeadline(
  event: Pick<AutomationEvent, "createdAt" | "firstClaimedAt">,
): number {
  return event.firstClaimedAt === undefined
    ? event.createdAt + UNCLAIMED_WINDOW_MS
    : event.firstClaimedAt + CLAIMED_WINDOW_MS;
}

/** Why no further attempt is allowed, or null. */
export function attemptLimit(
  event: Pick<AutomationEvent, "createdAt" | "firstClaimedAt" | "attemptCount">,
  at: number,
): "EXPIRED" | "ATTEMPTS_USED" | null {
  if (at >= deliveryDeadline(event)) return "EXPIRED";
  return event.attemptCount >= MAX_ATTEMPTS ? "ATTEMPTS_USED" : null;
}

/**
 * When to try again, or why the event has to stop instead. `slow` (see
 * `isSlowRetry`) always waits about 6 hours.
 */
export function planRetry(
  event: Pick<AutomationEvent, "createdAt" | "firstClaimedAt" | "attemptCount">,
  now: number,
  random: number,
  slow = false,
): { at: number } | { limit: "EXPIRED" | "ATTEMPTS_USED" } {
  const at =
    now +
    (slow
      ? withJitter(LATER_RETRY_MS, random)
      : retryDelay(event.attemptCount, random));
  const limit = attemptLimit(event, at);
  return limit ? { limit } : { at };
}

export type Closing = { status: "skipped" | "failed"; code: AutomationCode };

/**
 * How an event ends without a confirmed send. If any attempt may have been
 * sent, it is always `failed / UNCERTAIN`, never `skipped`.
 */
export function closingFor(
  event: Pick<AutomationEvent, "mayHaveSent">,
  wanted: Closing,
): Closing {
  return event.mayHaveSent ? { status: "failed", code: "UNCERTAIN" } : wanted;
}

export type RetryCode =
  | "TEMPORARY"
  | "UNKNOWN"
  | "LOCK_EXPIRED"
  | "LOOKUP_FAILED"
  | "DAILY_LIMIT"
  | "PROVIDER_LIMIT"
  | DispatchFailure;

/** Retries that wait about 6 hours: a quick one can't help. */
export function isSlowRetry(code: RetryCode): boolean {
  return (
    code === "SETUP_ERROR" ||
    code === "DAILY_LIMIT" ||
    code === "PROVIDER_LIMIT"
  );
}

/** Whether a (possibly late) `SENT` may still decide this event. */
export function sentCanResolve(
  event: Pick<AutomationEvent, "status" | "lastErrorCode" | "acknowledgedAt">,
): boolean {
  if (event.status === "pending" || event.status === "processing") return true;
  return (
    event.status === "failed" &&
    event.lastErrorCode === "UNCERTAIN" &&
    event.acknowledgedAt === undefined
  );
}
