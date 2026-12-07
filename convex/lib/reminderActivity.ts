import type { Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";

/** Enough to find the latest sent reminder; at most one exists per day. */
const SCAN_LIMIT = 60;

/**
 * When the latest overdue reminder for this request was sent, or null.
 * Only the time is returned: never the key, outcome or error details.
 * Callers must already have checked that the viewer is the request's
 * borrower or owner.
 */
export async function lastReminderSentAt(
  ctx: QueryCtx,
  requestId: Id<"borrowRequests">,
): Promise<number | null> {
  const reminders = await ctx.db
    .query("automationReminders")
    .withIndex("by_request", (q) => q.eq("requestId", requestId))
    .order("desc")
    .take(SCAN_LIMIT);
  let latest: number | null = null;
  for (const r of reminders) {
    if (r.status !== "sent" || r.sentAt === undefined) continue;
    if (latest === null || r.sentAt > latest) latest = r.sentAt;
  }
  return latest;
}
