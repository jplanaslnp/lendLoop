import { v } from "convex/values";

import type { Doc } from "./_generated/dataModel";
import { mutation, query, type QueryCtx } from "./_generated/server";
import { getActiveMember, requireUser } from "./lib/auth";

/**
 * The dots on the Borrowing and Lending tabs. A tab has news when the
 * caller received a notification for that side of a loan (`automationEvents`,
 * as borrower or owner) after they last opened the tab. Only the caller's own
 * rows are read; operator replays don't count, because they repeat a
 * notification the member already had.
 */

const tabValidator = v.union(v.literal("borrowing"), v.literal("lending"));
type Tab = "borrowing" | "lending";

const ROLE: Record<Tab, "borrower" | "owner"> = {
  borrowing: "borrower",
  lending: "owner",
};

/** Enough rows to find one that isn't a replay. */
const SCAN = 20;

async function hasNews(
  ctx: QueryCtx,
  user: Doc<"users">,
  tab: Tab,
): Promise<boolean> {
  const seenAt =
    (tab === "borrowing" ? user.borrowingSeenAt : user.lendingSeenAt) ?? 0;
  const rows = await ctx.db
    .query("automationEvents")
    .withIndex("by_recipient_and_role_and_createdAt", (q) =>
      q
        .eq("recipientUserId", user._id)
        .eq("recipientRole", ROLE[tab])
        .gt("createdAt", seenAt),
    )
    .order("desc")
    .take(SCAN);
  return rows.some((row) => row.replayOf === undefined);
}

/** Which tabs have news for the caller; both false when signed out. */
export const unread = query({
  args: {},
  returns: v.object({ borrowing: v.boolean(), lending: v.boolean() }),
  handler: async (ctx) => {
    const user = await getActiveMember(ctx);
    if (!user) return { borrowing: false, lending: false };
    return {
      borrowing: await hasNews(ctx, user, "borrowing"),
      lending: await hasNews(ctx, user, "lending"),
    };
  },
});

/** The caller opened a tab: clears its dot. */
export const markSeen = mutation({
  args: { tab: tabValidator },
  returns: v.null(),
  handler: async (ctx, { tab }) => {
    const user = await requireUser(ctx);
    const now = Date.now();
    await ctx.db.patch(
      user._id,
      tab === "borrowing" ? { borrowingSeenAt: now } : { lendingSeenAt: now },
    );
    return null;
  },
});
