import { ConvexError, v } from "convex/values";

import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import {
  canDeliver,
  deploymentEnv,
  readAutomationConfig,
  readStartAt,
} from "./lib/automationConfig";
import {
  attemptLimit,
  BATCH_SIZE,
  deliveryDeadline,
  EMAIL_LIMIT_WINDOW_MS,
  LATE_MS,
  LOCK_MS,
  PROBLEM_LIMIT,
  RETENTION_MS,
  sentCanResolve,
  STUCK_LOCK_MS,
  type AutomationCode,
} from "./lib/automationRules";
import {
  claimableEvent,
  close,
  deletePayload,
  findPayload,
  markClaimed,
  markSent,
  modeChanged,
  problemWith,
  retryOrClose,
  type AutomationEvent,
} from "./lib/automationState";
import { clearDueWake, requestWake } from "./lib/automationWake";
import { renderNotification } from "./lib/notificationTemplates";
import { readReminderStart, REMINDER_LATE_MS } from "./lib/reminderRules";
import { remindableLoans } from "./reminders";
import {
  automationCodeValidator,
  deliveryStatusValidator,
  notificationKindValidator,
  operatorReasonValidator,
} from "./schema";

/**
 * Outbox delivery state (Phase 10): batches, mock claims and results,
 * retries, health and operator recovery. Everything here is internal and
 * makes no requests. convex/automationSender.ts calls n8n in mock mode, and
 * convex/emailDelivery.ts sends real email without n8n.
 *
 *   pending ──start──> processing ──claim──> (result) ──> sent
 *      ^                   │                     │
 *      └────── retry ──────┴─────────────────────┴──> failed / skipped
 *
 * Every status change goes through `startAttempt`, an operator function or
 * convex/lib/automationState.ts, in one transaction.
 */
/** Locks a due event for its next attempt, or closes it at a limit. */
async function startAttempt(
  ctx: MutationCtx,
  event: AutomationEvent,
  startAt: number,
  now: number,
): Promise<number | null> {
  if (event.createdAt < startAt) {
    await close(
      ctx,
      event,
      { status: "skipped", code: "BEFORE_ACTIVATION" },
      now,
    );
    return null;
  }
  const limit = attemptLimit(event, now);
  if (limit) {
    await close(ctx, event, { status: "failed", code: limit }, now);
    return null;
  }
  const attempt = event.attemptCount + 1;
  await ctx.db.patch(event._id, {
    status: "processing",
    attemptCount: attempt,
    nextAttemptAt: undefined,
    leaseExpiresAt: now + LOCK_MS,
    updatedAt: now,
  });
  return attempt;
}

/**
 * Runs one batch of delivery. The shared wake-up (convex/lib/automationWake.ts)
 * starts it; an hourly cron does too, as a backup. While automation is off it
 * returns before any database query. Otherwise it reads small index ranges:
 * up to BATCH_SIZE expired locks and up to BATCH_SIZE due events. Then it
 * schedules one sender for the whole batch and the next wake-up, in the same
 * transaction. If the sender is lost, the locks expire and the events retry.
 *
 * After turning delivery on, run it once to pick up waiting events. The
 * lower bound `startAt` keeps events from before activation out of the
 * range, and `startAttempt` checks each event again.
 */
export const processBatch = internalMutation({
  args: {},
  returns: v.array(
    v.object({ eventId: v.id("automationEvents"), attempt: v.number() }),
  ),
  handler: async (ctx) => {
    const now = Date.now();
    const config = readAutomationConfig(now);
    if (!config.enabled) return [];
    await clearDueWake(ctx, now);

    const expired = await ctx.db
      .query("automationEvents")
      .withIndex("by_status_and_leaseExpiresAt", (q) =>
        q
          .eq("status", "processing")
          .gt("leaseExpiresAt", 0)
          .lte("leaseExpiresAt", now),
      )
      .take(BATCH_SIZE);
    for (const event of expired) {
      // A claimed attempt without a result may have been sent.
      const claimed = event.claimedAttempts?.includes(event.attemptCount);
      await retryOrClose(
        ctx,
        claimed ? { ...event, mayHaveSent: true } : event,
        "LOCK_EXPIRED",
        now,
      );
    }

    const due = await ctx.db
      .query("automationEvents")
      .withIndex("by_status_and_nextAttemptAt", (q) =>
        q
          .eq("status", "pending")
          .gte("nextAttemptAt", config.startAt)
          .lte("nextAttemptAt", now),
      )
      .take(BATCH_SIZE);
    const started = [];
    for (const event of due) {
      const attempt = await startAttempt(ctx, event, config.startAt, now);
      if (attempt !== null) started.push({ eventId: event._id, attempt });
    }
    if (canDeliver(now)) {
      if (started.length > 0) {
        await ctx.scheduler.runAfter(
          0,
          config.mode === "resend"
            ? internal.emailDelivery.sendBatch
            : internal.automationSender.run,
          { batch: started },
        );
      }
      const next = await nextWork(ctx, config.startAt);
      if (next !== null) await requestWake(ctx, next);
    }
    return started;
  },
});

/** When the next event is due or the next lock expires, or null. */
async function nextWork(
  ctx: QueryCtx,
  startAt: number,
): Promise<number | null> {
  const due = await ctx.db
    .query("automationEvents")
    .withIndex("by_status_and_nextAttemptAt", (q) =>
      q.eq("status", "pending").gte("nextAttemptAt", startAt),
    )
    .first();
  const locked = await ctx.db
    .query("automationEvents")
    .withIndex("by_status_and_leaseExpiresAt", (q) =>
      q.eq("status", "processing").gt("leaseExpiresAt", 0),
    )
    .first();
  const times = [due?.nextAttemptAt, locked?.leaseExpiresAt].filter(
    (time) => time !== undefined,
  );
  return times.length > 0 ? Math.min(...times) : null;
}

/** Reserved by RFC 2606, so it can never open a real site. */
const MOCK_APP_URL = "https://lendloop.invalid";

/**
 * Lets n8n run one attempt, once, while its lock is valid. `mock` means run
 * the mock step; `stop` means the event was closed; `refused` changes
 * nothing. No answer contains content or personal data. The arguments come
 * from a verified request (convex/automationHttp.ts).
 */
export const claim = internalMutation({
  args: { eventId: v.string(), attempt: v.number() },
  returns: v.union(v.literal("mock"), v.literal("stop"), v.literal("refused")),
  handler: async (ctx, { eventId, attempt }) => {
    const now = Date.now();
    const config = readAutomationConfig(now);
    // n8n has no part in real email (convex/emailDelivery.ts).
    if (!config.enabled || config.mode !== "mock") return "refused";
    const event = await claimableEvent(ctx, eventId, attempt, now);
    if (!event) return "refused";

    if (now >= deliveryDeadline(event)) {
      await close(ctx, event, { status: "failed", code: "EXPIRED" }, now);
      return "stop";
    }
    if (modeChanged(event, config.mode)) {
      await close(ctx, event, { status: "failed", code: "MODE_CHANGED" }, now);
      return "stop";
    }
    const checked = await problemWith(ctx, event, config.startAt);
    if ("problem" in checked) {
      await close(ctx, event, checked.problem, now);
      return "stop";
    }

    if (!(await findPayload(ctx, event._id))) {
      // Content must not change between attempts, so it's never rebuilt.
      if (event.firstClaimedAt !== undefined) {
        await close(
          ctx,
          event,
          { status: "failed", code: "PAYLOAD_MISSING" },
          now,
        );
        return "stop";
      }
      await ctx.db.insert("automationPayloads", {
        eventId: event._id,
        ...renderNotification({
          kind: event.kind,
          itemName: checked.listing.name,
          startDate: checked.request.startDate,
          endDate: checked.request.endDate,
          appUrl: config.appUrl ?? MOCK_APP_URL,
        }),
        createdAt: now,
      });
    }
    await markClaimed(ctx, event, attempt, config.mode, now);
    return "mock";
  },
});

export const outcomeValidator = v.union(
  v.literal("SENT"),
  v.literal("TEMPORARY"),
  v.literal("REJECTED"),
  v.literal("UNKNOWN"),
);

/**
 * Records the result of a claimed mock attempt, even during a pause. n8n
 * can't report on real email: Convex records those results itself.
 * A late `SENT` still counts; any other late or repeated result changes
 * nothing. Attempts that were never claimed are refused.
 */
export const recordResult = internalMutation({
  args: {
    eventId: v.string(),
    attempt: v.number(),
    outcome: outcomeValidator,
  },
  returns: v.union(
    v.literal("recorded"),
    v.literal("unchanged"),
    v.literal("refused"),
  ),
  handler: async (ctx, { eventId, attempt, outcome }) => {
    const now = Date.now();
    const id = ctx.db.normalizeId("automationEvents", eventId);
    const event = id ? await ctx.db.get(id) : null;
    if (
      !event ||
      !event.claimedAttempts?.includes(attempt) ||
      event.deliveryMode === "resend"
    ) {
      return "refused";
    }

    if (outcome === "SENT") {
      if (!sentCanResolve(event)) return "unchanged";
      await markSent(ctx, event, now);
      return "recorded";
    }
    if (event.status !== "processing" || event.attemptCount !== attempt) {
      return "unchanged";
    }
    switch (outcome) {
      case "TEMPORARY":
        await retryOrClose(ctx, event, "TEMPORARY", now);
        break;
      case "REJECTED":
        await close(ctx, event, { status: "failed", code: "REJECTED" }, now);
        break;
      case "UNKNOWN":
        await retryOrClose(
          ctx,
          { ...event, mayHaveSent: true },
          "UNKNOWN",
          now,
        );
        break;
    }
    return "recorded";
  },
});

/**
 * Records, in one transaction, which requests of a batch n8n refused. Only
 * the current, unclaimed attempt can be retried early: if n8n has already
 * claimed it, the claim wins and nothing changes.
 */
export const recordDispatchFailures = internalMutation({
  args: {
    failures: v.array(
      v.object({
        eventId: v.id("automationEvents"),
        attempt: v.number(),
        code: v.union(v.literal("DISPATCH_FAILED"), v.literal("SETUP_ERROR")),
      }),
    ),
  },
  returns: v.number(),
  handler: async (ctx, { failures }) => {
    if (failures.length > BATCH_SIZE) throw new Error("Too many failures.");
    const now = Date.now();
    let recorded = 0;
    for (const { eventId, attempt, code } of failures) {
      const event = await ctx.db.get(eventId);
      if (
        !event ||
        event.status !== "processing" ||
        event.attemptCount !== attempt ||
        event.claimedAttempts?.includes(attempt)
      ) {
        continue;
      }
      await retryOrClose(ctx, event, code, now);
      recorded++;
    }
    return recorded;
  },
});

// ---------------------------------------------------------------- upkeep

const UPKEEP_BATCH = 50;

/**
 * Closes pending events from before activation (the later start time, for
 * real email), 50 at a time (run it again
 * until it returns 0). They are never processed even if this never runs.
 * Does nothing without a valid start time.
 */
export const closeBacklog = internalMutation({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    const now = Date.now();
    const startAt = readStartAt(deploymentEnv(), now);
    if (startAt === null) return 0;
    const old = await ctx.db
      .query("automationEvents")
      .withIndex("by_status_and_createdAt", (q) =>
        q.eq("status", "pending").lt("createdAt", startAt),
      )
      .take(UPKEEP_BATCH);
    for (const event of old) {
      await close(
        ctx,
        event,
        { status: "skipped", code: "BEFORE_ACTIVATION" },
        now,
      );
    }
    return old.length;
  },
});

/**
 * Deletes sent and skipped events 90 days after they ended, and failures 90
 * days after an operator dealt with them. It also deletes pending events
 * that are 90 days old and were never claimed: they only exist after a long
 * pause. Other active events and open failures are never deleted. Runs daily (convex/crons.ts), even while delivery is
 * off. When a group fills its batch, one follow-up run continues.
 */
export const cleanup = internalMutation({
  args: {},
  returns: v.number(),
  handler: async (ctx): Promise<number> => {
    const cutoff = Date.now() - RETENTION_MS;
    let deleted = 0;
    let full = false;
    const remove = async (event: AutomationEvent, endedAt?: number) => {
      // Missing dates sort first in an index: check each row again.
      if (endedAt === undefined || endedAt >= cutoff) return;
      await deletePayload(ctx, event._id);
      await ctx.db.delete(event._id);
      // A replay shares its reminder with the original event.
      if (event.reminderId && (await ctx.db.get(event.reminderId))) {
        await ctx.db.delete(event.reminderId);
      }
      deleted++;
    };
    for (const status of ["sent", "skipped"] as const) {
      const finished = await ctx.db
        .query("automationEvents")
        .withIndex("by_status_and_finishedAt", (q) =>
          q.eq("status", status).gt("finishedAt", 0).lt("finishedAt", cutoff),
        )
        .take(UPKEEP_BATCH);
      full ||= finished.length === UPKEEP_BATCH;
      for (const event of finished) await remove(event, event.finishedAt);
    }
    const handled = await ctx.db
      .query("automationEvents")
      .withIndex("by_status_and_acknowledgedAt", (q) =>
        q
          .eq("status", "failed")
          .gt("acknowledgedAt", 0)
          .lt("acknowledgedAt", cutoff),
      )
      .take(UPKEEP_BATCH);
    full ||= handled.length === UPKEEP_BATCH;
    for (const event of handled) await remove(event, event.acknowledgedAt);
    const abandoned = await ctx.db
      .query("automationEvents")
      .withIndex("by_status_and_createdAt", (q) =>
        q.eq("status", "pending").lt("createdAt", cutoff),
      )
      .take(UPKEEP_BATCH);
    full ||= abandoned.length === UPKEEP_BATCH;
    for (const event of abandoned) {
      if (!wasClaimed(event) && !event.mayHaveSent) {
        await remove(event, event.createdAt);
      }
    }
    // Only after progress, so it can never loop on the same rows.
    if (full && deleted > 0) {
      await ctx.scheduler.runAfter(0, internal.automation.cleanup, {});
    }
    return deleted;
  },
});

/**
 * True when automation is on and nothing needs attention. `now` comes from
 * the health endpoint, so a cached answer can't hide a problem.
 *
 * An unfinished event is reported by its age, not its next retry: every
 * retry moves the due time, so an outage would otherwise look healthy.
 * Events from before activation don't count as late; setup errors and open
 * failures always count. While overdue reminders are on (Phase 11), a missed
 * daily n8n run counts too.
 */
export const healthy = internalQuery({
  args: { now: v.number() },
  returns: v.boolean(),
  handler: async (ctx, { now }) => {
    const config = readAutomationConfig(now);
    if (!config.enabled) return false;
    for (const status of ["pending", "processing"] as const) {
      const unfinished = await ctx.db
        .query("automationEvents")
        .withIndex("by_status_and_createdAt", (q) =>
          q
            .eq("status", status)
            .gte("createdAt", config.startAt)
            .lt("createdAt", now - LATE_MS),
        )
        .first();
      if (unfinished) return false;
    }
    const setupError = await ctx.db
      .query("automationEvents")
      .withIndex("by_status_and_lastErrorCode", (q) =>
        q.eq("status", "pending").eq("lastErrorCode", "SETUP_ERROR"),
      )
      .first();
    if (setupError) return false;
    // A pending event without a due time would never be picked up.
    const undated = await ctx.db
      .query("automationEvents")
      .withIndex("by_status_and_nextAttemptAt", (q) =>
        q.eq("status", "pending").eq("nextAttemptAt", undefined),
      )
      .first();
    if (undated) return false;
    // No lower bound on purpose: this also finds locks without an end time.
    const stuck = await ctx.db
      .query("automationEvents")
      .withIndex("by_status_and_leaseExpiresAt", (q) =>
        q.eq("status", "processing").lt("leaseExpiresAt", now - STUCK_LOCK_MS),
      )
      .first();
    if (stuck) return false;
    const openFailure = await ctx.db
      .query("automationEvents")
      .withIndex("by_status_and_acknowledgedAt", (q) =>
        q.eq("status", "failed").eq("acknowledgedAt", undefined),
      )
      .first();
    if (openFailure) return false;
    if (await remindersLate(ctx, now)) return false;
    const problems = await recentProblems(ctx, now, PROBLEM_LIMIT);
    return (
      problems.length < PROBLEM_LIMIT &&
      problems.every((event) => event.deliveryStatus !== "complained")
    );
  },
});

/**
 * True when loans have been overdue for more than a day and none of them got
 * a reminder in that time: the daily n8n workflow has stopped, or Convex is
 * refusing its requests.
 */
async function remindersLate(ctx: QueryCtx, now: number): Promise<boolean> {
  const startAt = readReminderStart(now);
  if (startAt === null) return false;
  const since = now - REMINDER_LATE_MS;
  const loans = (await remindableLoans(ctx, startAt, now)).filter(
    (loan) => loan.dueAt !== undefined && loan.dueAt < since,
  );
  if (loans.length === 0) return false;
  for (const loan of loans) {
    const newest = await ctx.db
      .query("automationReminders")
      .withIndex("by_request", (q) => q.eq("requestId", loan._id))
      .order("desc")
      .first();
    // One recent reminder proves that the workflow is running.
    if (newest && newest.createdAt >= since) return false;
  }
  return true;
}

/** The newest delivery problems Resend reported in the last 24 hours. */
function recentProblems(ctx: QueryCtx, now: number, limit: number) {
  return ctx.db
    .query("automationEvents")
    .withIndex("by_deliveryProblemAt", (q) =>
      q.gt("deliveryProblemAt", now - EMAIL_LIMIT_WINDOW_MS),
    )
    .order("desc")
    .take(limit);
}

// ------------------------------------------------------------- operators
// Run with deploy access, e.g. `npx convex run automation:status`.

type OperatorErrorCode =
  | "NOT_FOUND"
  | "NOT_FAILED"
  | "ALREADY_HANDLED"
  | "ALREADY_CLAIMED"
  | "NOT_ACTIVE"
  | "BEFORE_ACTIVATION"
  | "NO_START_TIME"
  | "DUPLICATE_RISK";

function operatorError(code: OperatorErrorCode, message: string) {
  return new ConvexError({ code, message });
}

async function openFailureOrThrow(
  ctx: MutationCtx,
  eventId: Id<"automationEvents">,
): Promise<AutomationEvent> {
  const event = await ctx.db.get(eventId);
  if (!event) throw operatorError("NOT_FOUND", "This event doesn’t exist.");
  if (event.status !== "failed") {
    throw operatorError("NOT_FAILED", "Only failed events can be handled.");
  }
  if (event.acknowledgedAt !== undefined) {
    throw operatorError("ALREADY_HANDLED", "This failure was already handled.");
  }
  return event;
}

const STATUS_CAP = 100;
const FAILURES_SHOWN = 20;
const STATUSES = [
  "pending",
  "processing",
  "sent",
  "failed",
  "skipped",
] as const;

/** IDs, capped counts and fixed codes only: no people and no content. */
export const status = internalQuery({
  args: {},
  returns: v.object({
    automation: v.union(
      v.literal("ON"),
      v.literal("OFF"),
      v.literal("ENVIRONMENT_NOT_APPROVED"),
      v.literal("MODE_NOT_APPROVED"),
      v.literal("START_TIME_INVALID"),
      v.literal("EMAIL_SETTINGS_INVALID"),
    ),
    mode: v.union(v.literal("mock"), v.literal("resend"), v.null()),
    /** True when every setting of the current mode is valid. */
    canDeliver: v.boolean(),
    wakeAt: v.union(v.number(), v.null()),
    /** When overdue reminders count from, or null while they are off. */
    remindersStartAt: v.union(v.number(), v.null()),
    /** `capped` means "at least this many". */
    counts: v.array(
      v.object({ status: v.string(), count: v.number(), capped: v.boolean() }),
    ),
    openFailures: v.array(
      v.object({
        eventId: v.id("automationEvents"),
        kind: notificationKindValidator,
        code: v.union(automationCodeValidator, v.null()),
        attempts: v.number(),
        everClaimed: v.boolean(),
        mayHaveSent: v.boolean(),
        finishedAt: v.union(v.number(), v.null()),
      }),
    ),
    /** Bounces, complaints and other problems in the last 24 hours. */
    deliveryProblems: v.array(
      v.object({
        eventId: v.id("automationEvents"),
        status: v.union(deliveryStatusValidator, v.null()),
      }),
    ),
  }),
  handler: async (ctx) => {
    const now = Date.now();
    const config = readAutomationConfig(now);
    const counts = [];
    for (const status of STATUSES) {
      const rows = await ctx.db
        .query("automationEvents")
        .withIndex("by_status_and_createdAt", (q) => q.eq("status", status))
        .take(STATUS_CAP + 1);
      counts.push({
        status,
        count: Math.min(rows.length, STATUS_CAP),
        capped: rows.length > STATUS_CAP,
      });
    }
    const failures = await ctx.db
      .query("automationEvents")
      .withIndex("by_status_and_acknowledgedAt", (q) =>
        q.eq("status", "failed").eq("acknowledgedAt", undefined),
      )
      .take(FAILURES_SHOWN);
    return {
      automation: config.enabled ? ("ON" as const) : config.reason,
      mode: config.enabled ? config.mode : null,
      canDeliver: canDeliver(now),
      remindersStartAt: readReminderStart(now),
      wakeAt: (await ctx.db.query("automationWake").first())?.at ?? null,
      counts,
      openFailures: failures.map((event) => ({
        eventId: event._id,
        kind: event.kind,
        code: event.lastErrorCode ?? null,
        attempts: event.attemptCount,
        everClaimed: wasClaimed(event),
        mayHaveSent: event.mayHaveSent === true,
        finishedAt: event.finishedAt ?? null,
      })),
      deliveryProblems: (await recentProblems(ctx, now, FAILURES_SHOWN)).map(
        (event) => ({
          eventId: event._id,
          status: event.deliveryStatus ?? null,
        }),
      ),
    };
  },
});

function wasClaimed(event: AutomationEvent): boolean {
  return (
    event.firstClaimedAt !== undefined ||
    (event.claimedAttempts ?? []).length > 0
  );
}

/**
 * After fixing a setup error: makes up to 50 of those events due now (run it
 * again until it returns 0). Time and attempt limits don't change.
 */
export const retrySetupErrors = internalMutation({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    const now = Date.now();
    const events = await ctx.db
      .query("automationEvents")
      .withIndex("by_status_and_lastErrorCode", (q) =>
        q.eq("status", "pending").eq("lastErrorCode", "SETUP_ERROR"),
      )
      .take(UPKEEP_BATCH);
    for (const event of events) {
      await ctx.db.patch(event._id, {
        nextAttemptAt: now,
        lastErrorCode: undefined,
        updatedAt: now,
      });
    }
    if (events.length > 0) await requestWake(ctx, now);
    return events.length;
  },
});

/**
 * After a long pause: marks up to 50 expired failures that were never
 * claimed, so never sent, as no longer needed. Run it again until it
 * returns 0. Anything that may have been sent still needs a person.
 */
export const acknowledgeExpired = internalMutation({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    const now = Date.now();
    const expired = await ctx.db
      .query("automationEvents")
      .withIndex("by_status_code_and_acknowledgedAt", (q) =>
        q
          .eq("status", "failed")
          .eq("lastErrorCode", "EXPIRED")
          .eq("acknowledgedAt", undefined)
          .eq("firstClaimedAt", undefined),
      )
      .take(UPKEEP_BATCH);
    for (const event of expired) {
      await ctx.db.patch(event._id, {
        acknowledgedAt: now,
        operatorReason: "no_longer_needed",
        updatedAt: now,
      });
    }
    return expired.length;
  },
});

/** Marks a failure as dealt with. Sends nothing. */
export const acknowledge = internalMutation({
  args: {
    eventId: v.id("automationEvents"),
    reason: operatorReasonValidator,
  },
  returns: v.null(),
  handler: async (ctx, { eventId, reason }) => {
    const event = await openFailureOrThrow(ctx, eventId);
    const now = Date.now();
    await ctx.db.patch(event._id, {
      acknowledgedAt: now,
      operatorReason: reason,
      updatedAt: now,
    });
    return null;
  },
});

/** Stops an event that no attempt has ever claimed. */
export const cancel = internalMutation({
  args: { eventId: v.id("automationEvents") },
  returns: v.null(),
  handler: async (ctx, { eventId }) => {
    const event = await ctx.db.get(eventId);
    if (!event) throw operatorError("NOT_FOUND", "This event doesn’t exist.");
    if (event.status !== "pending" && event.status !== "processing") {
      throw operatorError("NOT_ACTIVE", "This event has already ended.");
    }
    if (wasClaimed(event)) {
      throw operatorError(
        "ALREADY_CLAIMED",
        "This event was claimed, so it may have been sent.",
      );
    }
    const code: AutomationCode = "OPERATOR_CANCELLED";
    await close(ctx, event, { status: "skipped", code }, Date.now());
    return null;
  },
});

/**
 * Repeats a failed event as a new, linked event. The original is kept and
 * marked as handled, so it can only be replayed once. Every claim check runs
 * again. If any attempt was ever claimed, even one reported as not sent, the
 * operator must accept the risk of a duplicate: a replay is a new email with
 * its own idempotency key, so check Resend's log first. Changes from before
 * activation can't be replayed.
 */
export const replay = internalMutation({
  args: {
    eventId: v.id("automationEvents"),
    reason: v.union(v.literal("setup_fixed"), v.literal("confirmed_not_sent")),
    acceptDuplicateRisk: v.optional(v.boolean()),
  },
  returns: v.id("automationEvents"),
  handler: async (ctx, { eventId, reason, acceptDuplicateRisk }) => {
    const event = await openFailureOrThrow(ctx, eventId);
    const now = Date.now();
    const startAt = readStartAt(deploymentEnv(), now);
    if (startAt === null) {
      throw operatorError("NO_START_TIME", "Set a valid start time first.");
    }
    const history = await ctx.db.get(event.requestEventId);
    if (!history || history.at < startAt) {
      throw operatorError(
        "BEFORE_ACTIVATION",
        "Changes from before activation can’t be replayed.",
      );
    }
    const riskAccepted = wasClaimed(event);
    if (riskAccepted && acceptDuplicateRisk !== true) {
      throw operatorError(
        "DUPLICATE_RISK",
        "This event was claimed. Accept the risk of a duplicate to replay it.",
      );
    }
    const eventKey = `${event.eventKey}:replay`;
    const existing = await ctx.db
      .query("automationEvents")
      .withIndex("by_eventKey", (q) => q.eq("eventKey", eventKey))
      .first();
    if (existing) {
      throw operatorError(
        "ALREADY_HANDLED",
        "This event was already replayed.",
      );
    }
    const replayId = await ctx.db.insert("automationEvents", {
      eventKey,
      eventType: event.eventType,
      kind: event.kind,
      requestId: event.requestId,
      requestEventId: event.requestEventId,
      ...(event.reminderId ? { reminderId: event.reminderId } : {}),
      recipientRole: event.recipientRole,
      recipientUserId: event.recipientUserId,
      status: "pending",
      attemptCount: 0,
      nextAttemptAt: now,
      replayOf: event._id,
      ...(riskAccepted ? { duplicateRiskAccepted: true as const } : {}),
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.patch(event._id, {
      acknowledgedAt: now,
      operatorReason: reason,
      updatedAt: now,
    });
    await requestWake(ctx, now);
    return replayId;
  },
});
