import { v } from "convex/values";

import type { Doc } from "./_generated/dataModel";
import {
  internalMutation,
  internalQuery,
  type QueryCtx,
} from "./_generated/server";
import { LOCK_MS } from "./lib/automationRules";
import { requestWake } from "./lib/automationWake";
import {
  canRemind,
  outcomeOf,
  OVERDUE_SCAN,
  parseReminderKey,
  readReminderStart,
  reminderDateFor,
  reminderKeyFor,
  REMINDERS_PER_RUN,
} from "./lib/reminderRules";

/**
 * Daily overdue reminders (Phase 11). n8n's daily workflow drives them
 * through the signed endpoints in convex/reminderHttp.ts:
 *
 *   listDue -> (n8n, per reminder) reserve + send -> recordReport
 *
 * Convex decides who is eligible and sends the email itself, so n8n only
 * sees reminder keys (a loan ID and a date) and fixed outcomes. Each email is
 * a normal outbox event. Phase 10 therefore handles its claim, frozen
 * content, limits, retries, Resend updates and failures, and keeps the
 * reminder's status up to date (convex/lib/automationState.ts).
 */
export const outcomeValidator = v.union(
  v.literal("SENT"),
  v.literal("SKIPPED"),
  v.literal("FAILED"),
  v.literal("RETRYING"),
);

function findReminder(ctx: QueryCtx, reminderKey: string) {
  return ctx.db
    .query("automationReminders")
    .withIndex("by_reminderKey", (q) => q.eq("reminderKey", reminderKey))
    .first();
}

/** Eligible overdue loans, most recently due first. */
export async function remindableLoans(
  ctx: QueryCtx,
  startAt: number,
  now: number,
): Promise<Doc<"borrowRequests">[]> {
  const overdue = await ctx.db
    .query("borrowRequests")
    .withIndex("by_status_and_dueAt", (q) =>
      q.eq("status", "overdue").gte("dueAt", startAt).lte("dueAt", now),
    )
    .order("desc")
    .take(OVERDUE_SCAN);
  const loans = [];
  for (const loan of overdue) {
    const listing = await ctx.db.get(loan.listingId);
    if (canRemind(loan, listing, startAt, now)) loans.push(loan);
  }
  return loans;
}

/**
 * Today's reminders that haven't been started, or null while reminders are
 * off. `now` comes from the endpoint, so an old answer is never reused.
 */
export const listDue = internalQuery({
  args: { now: v.number() },
  returns: v.union(v.null(), v.array(v.string())),
  handler: async (ctx, { now }) => {
    const startAt = readReminderStart(now);
    if (startAt === null) return null;
    const keys: string[] = [];
    for (const loan of await remindableLoans(ctx, startAt, now)) {
      if (keys.length === REMINDERS_PER_RUN) break;
      const key = reminderKeyFor(loan._id, reminderDateFor(loan, now));
      if (!(await findReminder(ctx, key))) keys.push(key);
    }
    return keys;
  },
});

/**
 * Starts one reminder, once. The first call saves it with its outbox event,
 * already locked for attempt 1, so the normal delivery can't pick it up too.
 * Any repeat only returns the current outcome and sends nothing. If sending
 * never happens, the lock expires and Phase 10 retries it.
 *
 * The key only names a loan and a day. The loan, date and borrower all come
 * from the database, and two calls at once can't both save the same key.
 */
export const reserve = internalMutation({
  args: { reminderKey: v.string() },
  returns: v.union(
    v.literal("refused"),
    v.object({ outcome: outcomeValidator }),
    v.object({ eventId: v.id("automationEvents"), attempt: v.number() }),
  ),
  handler: async (ctx, { reminderKey }) => {
    const now = Date.now();
    const existing = await findReminder(ctx, reminderKey);
    if (existing) return { outcome: outcomeOf(existing.status) };

    const startAt = readReminderStart(now);
    const parsed = parseReminderKey(reminderKey);
    const requestId = parsed
      ? ctx.db.normalizeId("borrowRequests", parsed.requestId)
      : null;
    const request = requestId ? await ctx.db.get(requestId) : null;
    if (startAt === null || !request) return "refused";
    const reminderDate = reminderDateFor(request, now);
    const listing = await ctx.db.get(request.listingId);
    // A request has only a few history events.
    const history = await ctx.db
      .query("requestEvents")
      .withIndex("by_request", (q) => q.eq("requestId", request._id))
      .order("desc")
      .collect();
    const becameOverdue = history.find((event) => event.to === "overdue");
    if (
      reminderKey !== reminderKeyFor(request._id, reminderDate) ||
      !canRemind(request, listing, startAt, now) ||
      !becameOverdue
    ) {
      return "refused";
    }

    const attempt = 1;
    const reminderId = await ctx.db.insert("automationReminders", {
      reminderKey,
      requestId: request._id,
      borrowerId: request.borrowerId,
      reminderDate,
      status: "pending",
      attemptCount: attempt,
      createdAt: now,
      updatedAt: now,
    });
    const leaseExpiresAt = now + LOCK_MS;
    const eventId = await ctx.db.insert("automationEvents", {
      eventKey: reminderKey,
      eventType: "overdue_reminder",
      kind: "overdue_reminder",
      requestId: request._id,
      requestEventId: becameOverdue._id,
      reminderId,
      recipientRole: "borrower",
      recipientUserId: request.borrowerId,
      status: "processing",
      attemptCount: attempt,
      leaseExpiresAt,
      createdAt: now,
      updatedAt: now,
    });
    await requestWake(ctx, leaseExpiresAt);
    return { eventId, attempt };
  },
});

/** The outcome Convex recorded for a reminder, or null if it doesn't exist. */
export const outcome = internalQuery({
  args: { reminderKey: v.string() },
  returns: v.union(v.null(), outcomeValidator),
  handler: async (ctx, { reminderKey }) => {
    const reminder = await findReminder(ctx, reminderKey);
    return reminder ? outcomeOf(reminder.status) : null;
  },
});

/**
 * Records n8n's result, even while reminders are off. Convex already knows
 * what happened, so a report can't change the status, and one that
 * contradicts it is refused. Repeats change nothing. `RETRYING` can arrive
 * after Convex has finished, and a final outcome can replace it.
 */
export const recordReport = internalMutation({
  args: { reminderKey: v.string(), outcome: outcomeValidator },
  returns: v.union(
    v.literal("recorded"),
    v.literal("unchanged"),
    v.literal("refused"),
  ),
  handler: async (ctx, args) => {
    const reminder = await findReminder(ctx, args.reminderKey);
    if (
      !reminder ||
      (args.outcome !== "RETRYING" &&
        args.outcome !== outcomeOf(reminder.status))
    ) {
      return "refused";
    }
    if (
      reminder.reportedOutcome === args.outcome ||
      (reminder.reportedOutcome !== undefined && args.outcome === "RETRYING")
    ) {
      return "unchanged";
    }
    const now = Date.now();
    await ctx.db.patch(reminder._id, {
      reportedOutcome: args.outcome,
      reportedAt: now,
      updatedAt: now,
    });
    return "recorded";
  },
});
