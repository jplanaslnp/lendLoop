import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

import type { DeliveryMode } from "./automationConfig";
import {
  closingFor,
  isSlowRetry,
  planRetry,
  type Closing,
  type RetryCode,
} from "./automationRules";
import { requestWake } from "./automationWake";
import {
  checkRecipient,
  classifyNotification,
  isNotificationCurrent,
  recipientIdFor,
} from "./notifications";
import {
  canRemind,
  readReminderStart,
  reminderDateFor,
  reminderKeyFor,
} from "./reminderRules";

/**
 * Outbox status changes shared by mock delivery (convex/automation.ts) and
 * real email (convex/emailDelivery.ts). Each runs inside the caller's
 * transaction.
 */
export type AutomationEvent = Doc<"automationEvents">;

export async function deletePayload(
  ctx: MutationCtx,
  eventId: Id<"automationEvents">,
): Promise<void> {
  const payloads = await ctx.db
    .query("automationPayloads")
    .withIndex("by_event", (q) => q.eq("eventId", eventId))
    .collect();
  for (const payload of payloads) await ctx.db.delete(payload._id);
}

/**
 * Copies a delivery result to the event's overdue reminder, if it has one
 * (Phase 11), in the same transaction. Other events aren't affected.
 */
async function syncReminder(
  ctx: MutationCtx,
  event: AutomationEvent,
  result: Pick<
    Doc<"automationReminders">,
    "status" | "sentAt" | "lastErrorCode"
  >,
  now: number,
): Promise<void> {
  if (!event.reminderId || !(await ctx.db.get(event.reminderId))) return;
  await ctx.db.patch(event.reminderId, {
    sentAt: undefined,
    lastErrorCode: undefined,
    ...result,
    attemptCount: event.attemptCount,
    updatedAt: now,
  });
}

/** Ends an event without a confirmed send, and deletes its content. */
export async function close(
  ctx: MutationCtx,
  event: AutomationEvent,
  wanted: Closing,
  now: number,
): Promise<void> {
  const { status, code } = closingFor(event, wanted);
  await ctx.db.patch(event._id, {
    status,
    lastErrorCode: code,
    nextAttemptAt: undefined,
    leaseExpiresAt: undefined,
    ...(event.mayHaveSent ? { mayHaveSent: true } : {}),
    finishedAt: now,
    updatedAt: now,
  });
  await syncReminder(ctx, event, { status, lastErrorCode: code }, now);
  await deletePayload(ctx, event._id);
}

export async function markSent(
  ctx: MutationCtx,
  event: AutomationEvent,
  now: number,
  providerMessageId?: string,
): Promise<void> {
  await ctx.db.patch(event._id, {
    status: "sent",
    ...(providerMessageId ? { providerMessageId } : {}),
    nextAttemptAt: undefined,
    leaseExpiresAt: undefined,
    lastErrorCode: undefined,
    sentAt: now,
    finishedAt: now,
    updatedAt: now,
  });
  await syncReminder(ctx, event, { status: "sent", sentAt: now }, now);
  await deletePayload(ctx, event._id);
}

/** Back to `pending` with a later due time, or closed at a limit. */
export async function retryOrClose(
  ctx: MutationCtx,
  event: AutomationEvent,
  code: RetryCode,
  now: number,
): Promise<void> {
  const plan = planRetry(event, now, Math.random(), isSlowRetry(code));
  if ("limit" in plan) {
    await close(ctx, event, { status: "failed", code: plan.limit }, now);
    return;
  }
  await ctx.db.patch(event._id, {
    status: "pending",
    nextAttemptAt: plan.at,
    leaseExpiresAt: undefined,
    lastErrorCode: code,
    ...(event.mayHaveSent ? { mayHaveSent: true } : {}),
    updatedAt: now,
  });
  await syncReminder(
    ctx,
    event,
    { status: "pending", lastErrorCode: code },
    now,
  );
  await requestWake(ctx, plan.at);
}

/**
 * Why an overdue reminder must not be sent now, or null. It's never sent once
 * the loan is no longer overdue, however recently that changed, or after its
 * own day: a late retry would arrive next to the next day's reminder.
 */
async function reminderProblem(
  ctx: QueryCtx,
  event: AutomationEvent,
  request: Doc<"borrowRequests">,
  listing: Doc<"listings">,
  now: number,
): Promise<Closing | null> {
  const reminder = event.reminderId ? await ctx.db.get(event.reminderId) : null;
  if (reminder?.requestId !== request._id) {
    return { status: "failed", code: "MISMATCH" };
  }
  const startAt = readReminderStart(now);
  if (startAt === null) return { status: "skipped", code: "REMINDERS_OFF" };
  const today = reminderKeyFor(request._id, reminderDateFor(request, now));
  return canRemind(request, listing, startAt, now) &&
    reminder.reminderKey === today
    ? null
    : { status: "skipped", code: "SUPERSEDED" };
}

/**
 * Why a claimed event must not be sent, or null. Re-checked on every claim
 * against the stored request, history, listing and recipient. Real email
 * also checks the address itself (convex/emailDelivery.ts).
 */
export async function problemWith(
  ctx: QueryCtx,
  event: AutomationEvent,
  startAt: number,
): Promise<
  | { problem: Closing }
  | {
      request: Doc<"borrowRequests">;
      listing: Doc<"listings">;
      recipient: Doc<"users">;
    }
> {
  const mismatch = { problem: { status: "failed", code: "MISMATCH" } } as const;
  const request = await ctx.db.get(event.requestId);
  const history = await ctx.db.get(event.requestEventId);
  if (!request || !history || history.requestId !== request._id) {
    return mismatch;
  }
  if (history.at < startAt) {
    return { problem: { status: "skipped", code: "BEFORE_ACTIVATION" } };
  }
  const isReminder = event.eventType === "overdue_reminder";
  const expected = !isReminder
    ? classifyNotification(history)
    : history.to === "overdue"
      ? ({ kind: "overdue_reminder", recipientRole: "borrower" } as const)
      : null;
  const listing = await ctx.db.get(request.listingId);
  if (
    !listing ||
    listing.ownerId !== request.ownerId ||
    expected?.kind !== event.kind ||
    expected.recipientRole !== event.recipientRole ||
    recipientIdFor(request, event.recipientRole) !== event.recipientUserId
  ) {
    return mismatch;
  }
  if (isReminder) {
    const problem = await reminderProblem(
      ctx,
      event,
      request,
      listing,
      Date.now(),
    );
    if (problem) return { problem };
  }
  // A request has only a few history events.
  const later = await ctx.db
    .query("requestEvents")
    .withIndex("by_request", (q) =>
      q.eq("requestId", request._id).gt("_creationTime", history._creationTime),
    )
    .collect();
  const current = isNotificationCurrent({
    kind: event.kind,
    recipientRole: event.recipientRole,
    currentStatus: request.status,
    laterActors: later.map((change) => change.actor),
    ageMs: Date.now() - history.at,
  });
  if (!current) {
    return { problem: { status: "skipped", code: "SUPERSEDED" } };
  }
  const checked = checkRecipient(await ctx.db.get(event.recipientUserId));
  if ("code" in checked) {
    return { problem: { status: "skipped", code: checked.code } };
  }
  return { request, listing, recipient: checked.user };
}

/** The event when this exact attempt is locked and not yet claimed. */
export async function claimableEvent(
  ctx: QueryCtx,
  eventId: string,
  attempt: number,
  now: number,
): Promise<AutomationEvent | null> {
  const id = ctx.db.normalizeId("automationEvents", eventId);
  const event = id ? await ctx.db.get(id) : null;
  return event &&
    event.status === "processing" &&
    event.attemptCount === attempt &&
    event.leaseExpiresAt !== undefined &&
    event.leaseExpiresAt > now &&
    !event.claimedAttempts?.includes(attempt)
    ? event
    : null;
}

/** True when an earlier attempt was claimed in the other delivery mode. */
export function modeChanged(
  event: AutomationEvent,
  mode: DeliveryMode,
): boolean {
  return event.deliveryMode !== undefined && event.deliveryMode !== mode;
}

export async function findPayload(
  ctx: QueryCtx,
  eventId: Id<"automationEvents">,
): Promise<Doc<"automationPayloads"> | null> {
  return ctx.db
    .query("automationPayloads")
    .withIndex("by_event", (q) => q.eq("eventId", eventId))
    .first();
}

/** Uses up this attempt's only claim. */
export async function markClaimed(
  ctx: MutationCtx,
  event: AutomationEvent,
  attempt: number,
  mode: DeliveryMode,
  now: number,
): Promise<void> {
  await ctx.db.patch(event._id, {
    claimedAttempts: [...(event.claimedAttempts ?? []), attempt],
    firstClaimedAt: event.firstClaimedAt ?? now,
    deliveryMode: mode,
    updatedAt: now,
  });
}
