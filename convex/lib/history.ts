import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

import { requestWake } from "./automationWake";
import type { RequestStatus } from "./lifecycle";
import {
  classifyNotification,
  notificationKey,
  recipientIdFor,
} from "./notifications";

/**
 * Writes to a request's append-only history (`requestEvents`). Every status
 * change goes through `applyTransition`, which patches the request and adds
 * the event in the same transaction. Nothing updates or deletes events.
 *
 * The notification outbox row (`automationEvents`, Phase 10) is added in
 * that transaction too, so a change and its notification are saved together
 * or not at all. Only IDs are stored and nothing external is called, so
 * requests and loans don't depend on n8n, email or any setting. While
 * delivery is on, the shared wake-up is scheduled in the same transaction. The history
 * backfill (convex/loans.ts) doesn't use these functions, so it never
 * creates notifications.
 */
export type Actor =
  { role: "borrower" | "owner"; userId: Id<"users"> } | { role: "system" };

type Reason = NonNullable<Doc<"requestEvents">["reason"]>;
type RequestPatch = Partial<
  Omit<Doc<"borrowRequests">, "_id" | "_creationTime" | "status" | "updatedAt">
>;

function actorFields(actor: Actor) {
  return actor.role === "system"
    ? { actor: actor.role }
    : { actor: actor.role, actorId: actor.userId };
}

/** Adds the history event and, when someone is notified, its outbox row. */
async function appendEvent(
  ctx: MutationCtx,
  request: Doc<"borrowRequests">,
  event: {
    from: RequestStatus | null;
    to: RequestStatus;
    actor: Actor;
    at: number;
    reason?: Reason;
  },
): Promise<void> {
  const { from, to, actor, at, reason } = event;
  const requestEventId = await ctx.db.insert("requestEvents", {
    requestId: request._id,
    from,
    to,
    ...actorFields(actor),
    at,
    ...(reason ? { reason } : {}),
  });

  const notification = classifyNotification({
    from,
    to,
    actor: actor.role,
    reason,
  });
  if (!notification) return;
  const { kind, recipientRole } = notification;
  const eventKey = notificationKey(requestEventId, recipientRole);
  // Convex has no unique constraints; this read makes the check atomic.
  const existing = await ctx.db
    .query("automationEvents")
    .withIndex("by_eventKey", (q) => q.eq("eventKey", eventKey))
    .first();
  if (existing) return;
  await ctx.db.insert("automationEvents", {
    eventKey,
    eventType:
      from === null
        ? "borrow_request_created"
        : "borrow_request_status_changed",
    kind,
    requestId: request._id,
    requestEventId,
    recipientRole,
    recipientUserId: recipientIdFor(request, recipientRole),
    status: "pending",
    attemptCount: 0,
    nextAttemptAt: at,
    createdAt: at,
    updatedAt: at,
  });
  await requestWake(ctx, at);
}

export async function recordCreated(
  ctx: MutationCtx,
  requestId: Id<"borrowRequests">,
  borrowerId: Id<"users">,
  at: number,
): Promise<void> {
  const request = await ctx.db.get(requestId);
  if (!request) throw new Error("The new request was not found.");
  await appendEvent(ctx, request, {
    from: null,
    to: "pending",
    actor: { role: "borrower", userId: borrowerId },
    at,
  });
}

/** Changes the status and appends its history event and notification. */
export async function applyTransition(
  ctx: MutationCtx,
  request: Doc<"borrowRequests">,
  to: RequestStatus,
  actor: Actor,
  options: { patch?: RequestPatch; reason?: Reason; at?: number } = {},
): Promise<void> {
  const at = options.at ?? Date.now();
  await ctx.db.patch(request._id, {
    ...options.patch,
    status: to,
    updatedAt: at,
  });
  await appendEvent(ctx, request, {
    from: request.status,
    to,
    actor,
    at,
    reason: options.reason,
  });
}
