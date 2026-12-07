// @vitest-environment edge-runtime
import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";

import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import schema from "@convex/schema";

import { member, modules } from "./helpers";

/**
 * Recent automation activity (Phase 12 bonus): each party of a loan sees
 * when the latest overdue reminder was sent, and nothing else about it.
 */
const DAY = 86_400_000;
const T0 = Date.parse("2026-12-01T08:00:00Z");

async function setup() {
  const t = convexTest(schema, modules);
  const owner = await member(t, "olive");
  const borrower = await member(t, "bruno");
  const stranger = await member(t, "sam");
  const ids = await t.run(async (ctx) => {
    const users = await ctx.db.query("users").collect();
    const id = (clerkId: string) =>
      users.find((u) => u.clerkId === clerkId)!._id;
    const ownerId = id("user_olive");
    const borrowerId = id("user_bruno");
    const listingId = await ctx.db.insert("listings", {
      ownerId,
      name: "Step Ladder",
      category: "diy",
      condition: "good",
      description: "Aluminium step ladder, three steps.",
      locationLabel: "Patershol, Gent",
      status: "active",
      createdAt: 1,
      updatedAt: 1,
    });
    const requestId = await ctx.db.insert("borrowRequests", {
      listingId,
      ownerId,
      borrowerId,
      startDate: "2026-11-27",
      endDate: "2026-11-30",
      status: "overdue",
      createdAt: 1,
      updatedAt: 1,
      dueAt: T0 - DAY,
    });
    return { borrowerId, requestId };
  });
  return { t, owner, borrower, stranger, ...ids };
}

function reminder(
  requestId: Id<"borrowRequests">,
  borrowerId: Id<"users">,
  day: number,
  status: "pending" | "sent" | "failed" | "skipped",
) {
  const date = new Date(T0 + day * DAY).toISOString().slice(0, 10);
  return {
    reminderKey: `overdue:${requestId}:${date}:borrower`,
    requestId,
    borrowerId,
    reminderDate: date,
    status,
    attemptCount: 1,
    createdAt: T0 + day * DAY,
    updatedAt: T0 + day * DAY,
    ...(status === "sent" ? { sentAt: T0 + day * DAY + 1000 } : {}),
  };
}

describe("lastReminderAt on loan lists", () => {
  it("is null when no reminder was sent", async () => {
    const { owner, borrower } = await setup();
    const [mine] = await borrower.query(api.borrowRequests.mine, {});
    const [incoming] = await owner.query(api.loans.incoming, {});
    expect(mine!.lastReminderAt).toBeNull();
    expect(incoming!.lastReminderAt).toBeNull();
  });

  it("shows the latest SENT reminder to the borrower and the owner only", async () => {
    const { t, owner, borrower, stranger, requestId, borrowerId } =
      await setup();
    await t.run(async (ctx) => {
      await ctx.db.insert(
        "automationReminders",
        reminder(requestId, borrowerId, 0, "sent"),
      );
      await ctx.db.insert(
        "automationReminders",
        reminder(requestId, borrowerId, 1, "sent"),
      );
      // Later but not sent: never shown as "sent".
      await ctx.db.insert(
        "automationReminders",
        reminder(requestId, borrowerId, 2, "failed"),
      );
      await ctx.db.insert(
        "automationReminders",
        reminder(requestId, borrowerId, 3, "pending"),
      );
    });
    const expected = T0 + DAY + 1000;

    const [mine] = await borrower.query(api.borrowRequests.mine, {});
    const [incoming] = await owner.query(api.loans.incoming, {});
    expect(mine!.lastReminderAt).toBe(expected);
    expect(incoming!.lastReminderAt).toBe(expected);

    // Other members never see the request at all.
    expect(await stranger.query(api.borrowRequests.mine, {})).toEqual([]);
    expect(await stranger.query(api.loans.incoming, {})).toEqual([]);
  });
});
