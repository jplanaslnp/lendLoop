import type { Doc, Id } from "../_generated/dataModel";

import type { RequestStatus } from "./lifecycle";

/**
 * Who is told about a request change, and as which kind of notification
 * (Phase 10). Pure functions: no database, settings or email lookups, so
 * the outbox write in `history.ts` stays small. n8n never decides any of
 * this. Overdue loans get daily reminders instead (reminderRules.ts).
 */
export type NotificationKind = Doc<"automationEvents">["kind"];
export type RecipientRole = Doc<"automationEvents">["recipientRole"];

export type RequestChange = Pick<
  Doc<"requestEvents">,
  "from" | "to" | "actor" | "reason"
>;

export type Notification = {
  kind: NotificationKind;
  recipientRole: RecipientRole;
};

const toBorrower = (kind: NotificationKind): Notification => ({
  kind,
  recipientRole: "borrower",
});
const toOwner = (kind: NotificationKind): Notification => ({
  kind,
  recipientRole: "owner",
});

/**
 * The notification for a history event, or null when nobody is notified:
 * overdue, and combinations the lifecycle doesn't allow. It never throws,
 * so it can't block the request change itself.
 */
export function classifyNotification({
  from,
  to,
  actor,
  reason,
}: RequestChange): Notification | null {
  switch (to) {
    case "pending":
      return from === null && actor === "borrower"
        ? toOwner("request_created")
        : null;
    case "approved":
      return actor === "owner" ? toBorrower("request_approved") : null;
    case "declined":
      if (actor === "owner") return toBorrower("request_declined");
      return actor === "system" && reason === "dates_taken"
        ? toBorrower("request_dates_taken")
        : null;
    case "ready_for_pickup":
      return actor === "owner" ? toBorrower("ready_for_pickup") : null;
    case "borrowed":
      return actor === "borrower" ? toOwner("pickup_confirmed") : null;
    case "return_pending":
      return actor === "borrower" ? toOwner("return_marked") : null;
    case "returned":
      return actor === "owner" ? toBorrower("return_confirmed") : null;
    case "cancelled":
      if (reason === "listing_archived" || reason === "listing_removed") {
        return actor === "borrower" ? null : toBorrower("listing_unavailable");
      }
      if (actor === "borrower") return toOwner("cancelled_by_borrower");
      return actor === "owner" ? toBorrower("cancelled_by_owner") : null;
    case "overdue":
      return null;
  }
}

/** The request status each notification describes. */
export const NOTIFICATION_STATUS: Record<NotificationKind, RequestStatus> = {
  request_created: "pending",
  request_approved: "approved",
  request_declined: "declined",
  request_dates_taken: "declined",
  ready_for_pickup: "ready_for_pickup",
  pickup_confirmed: "borrowed",
  return_marked: "return_pending",
  return_confirmed: "returned",
  cancelled_by_borrower: "cancelled",
  cancelled_by_owner: "cancelled",
  listing_unavailable: "cancelled",
  overdue_reminder: "overdue",
};

/** Older than this, a notice is skipped once the loan has moved on. */
export const OUTDATED_AFTER_MS = 10 * 60_000;

/**
 * Whether a notice should still be sent. A loan can move on within seconds
 * (an owner approves it, then marks the item ready), and the recipient should
 * still hear about each step. After a change, a notice is only skipped when:
 * - the recipient has acted since, so they already know;
 * - the request was declined or cancelled, so it would be misleading; or
 * - it's old, so an outage doesn't send a burst of old news.
 */
export function isNotificationCurrent(notice: {
  kind: NotificationKind;
  recipientRole: RecipientRole;
  currentStatus: RequestStatus;
  /** Who made each later change to the request. */
  laterActors: readonly Doc<"requestEvents">["actor"][];
  ageMs: number;
}): boolean {
  const { kind, recipientRole, currentStatus, laterActors, ageMs } = notice;
  if (NOTIFICATION_STATUS[kind] === currentStatus) return true;
  return (
    currentStatus !== "declined" &&
    currentStatus !== "cancelled" &&
    !laterActors.includes(recipientRole) &&
    ageMs <= OUTDATED_AFTER_MS
  );
}

/** The recipient always comes from the stored request. */
export function recipientIdFor(
  request: Pick<Doc<"borrowRequests">, "ownerId" | "borrowerId">,
  role: RecipientRole,
): Id<"users"> {
  return role === "owner" ? request.ownerId : request.borrowerId;
}

/** One key per history event and recipient; "v1" versions the format. */
export function notificationKey(
  requestEventId: Id<"requestEvents">,
  role: RecipientRole,
): string {
  return `request-event:${requestEventId}:${role}:v1`;
}

export type RecipientCheck<User> =
  | { user: User }
  | { code: "RECIPIENT_MISSING" | "RECIPIENT_DISABLED" | "RECIPIENT_DEMO" };

/**
 * Whether a recipient may be notified at all. The email address isn't
 * checked here: Clerk is asked for the current verified one right before
 * sending (convex/emailDelivery.ts), so `users.email` is never used.
 */
export function checkRecipient<
  User extends Pick<Doc<"users">, "disabledAt" | "seedKey">,
>(user: User | null): RecipientCheck<User> {
  if (!user) return { code: "RECIPIENT_MISSING" };
  if (user.seedKey !== undefined) {
    return { code: "RECIPIENT_DEMO" };
  }
  if (user.disabledAt !== undefined) {
    return { code: "RECIPIENT_DISABLED" };
  }
  return { user };
}
