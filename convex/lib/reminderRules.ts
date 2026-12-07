import type { Doc, Id } from "../_generated/dataModel";

import {
  deploymentEnv,
  parseStart,
  readAutomationConfig,
  type AutomationEnv,
} from "./automationConfig";
import { dayNumber, todayIn } from "./requestRules";

/**
 * Daily overdue reminders (Phase 11): settings and decisions. Pure functions
 * apart from reading the deployment's settings.
 */

/**
 * Reminders offered to n8n per run. Below the daily email limit, so they
 * leave room for the Phase 10 notifications.
 */
export const REMINDERS_PER_RUN = 25;
/** Overdue loans read to find them. */
export const OVERDUE_SCAN = 200;
/** A day between runs, plus time for a slow one. */
export const REMINDER_LATE_MS = 26 * 3_600_000;

export type ReminderEnv = AutomationEnv & {
  OVERDUE_REMINDERS_START_AT?: string;
};

/**
 * Off until `OVERDUE_REMINDERS_START_AT` is set. Loans due before it never
 * get a reminder, so turning this on can't email anyone about old loans. Set
 * it once, to the current time, and never move it earlier. Reminders are
 * real email only, so every Phase 10 email setting must be valid too.
 */
export function readReminderStart(
  now: number,
  env: ReminderEnv = {
    ...deploymentEnv(),
    OVERDUE_REMINDERS_START_AT: process.env.OVERDUE_REMINDERS_START_AT,
  },
): number | null {
  const config = readAutomationConfig(now, env);
  const ownStart = parseStart(env.OVERDUE_REMINDERS_START_AT, now);
  return config.enabled && config.mode === "resend" && ownStart !== null
    ? Math.max(config.startAt, ownStart)
    : null;
}

/** One key per loan, calendar day and reminder type. */
export function reminderKeyFor(
  requestId: Id<"borrowRequests">,
  reminderDate: string,
): string {
  return `overdue:${requestId}:${reminderDate}:borrower`;
}

const KEY = /^overdue:([A-Za-z0-9_]{1,64}):(\d{4}-\d{2}-\d{2}):borrower$/;

export function parseReminderKey(
  key: string,
): { requestId: string; reminderDate: string } | null {
  const match = KEY.exec(key);
  if (!match) return null;
  const [, requestId, reminderDate] = match as unknown as [
    string,
    string,
    string,
  ];
  return dayNumber(reminderDate) === null ? null : { requestId, reminderDate };
}

/** Today in the borrower's time zone, like every loan date. */
export function reminderDateFor(
  request: Pick<Doc<"borrowRequests">, "timeZone">,
  now: number,
): string {
  return todayIn(request.timeZone ?? "UTC", now);
}

/** Whether a loan may get a reminder now. Only picked-up loans become overdue. */
export function canRemind(
  request: Pick<Doc<"borrowRequests">, "status" | "dueAt">,
  listing: Pick<Doc<"listings">, "status" | "seedKey"> | null,
  startAt: number,
  now: number,
): boolean {
  return (
    request.status === "overdue" &&
    request.dueAt !== undefined &&
    request.dueAt >= startAt &&
    request.dueAt <= now &&
    listing !== null &&
    listing.status === "active" &&
    listing.seedKey === undefined
  );
}

export const REMINDER_OUTCOMES = [
  "SENT",
  "SKIPPED",
  "FAILED",
  "RETRYING",
] as const;
export type ReminderOutcome = (typeof REMINDER_OUTCOMES)[number];

/** What n8n is told. `RETRYING` covers anything that hasn't ended yet. */
export function outcomeOf(
  status: Doc<"automationReminders">["status"],
): ReminderOutcome {
  switch (status) {
    case "sent":
      return "SENT";
    case "skipped":
      return "SKIPPED";
    case "failed":
      return "FAILED";
    case "pending":
      return "RETRYING";
  }
}
