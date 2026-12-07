// @vitest-environment edge-runtime
import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";

import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import schema from "@convex/schema";

import { member, modules } from "./helpers";

/** The Borrowing / Lending dots: news since the caller last opened a tab. */
async function setup() {
  const t = convexTest(schema, modules);
  const owner = await member(t, "olive");
  const borrower = await member(t, "bruno");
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
      startDate: "2026-12-10",
      endDate: "2026-12-12",
      status: "pending",
      createdAt: 1,
      updatedAt: 1,
    });
    return { ownerId, borrowerId, requestId };
  });

  /** Adds a notification for one side of the loan, `ago` ms in the past. */
  const notify = (
    role: "owner" | "borrower",
    ago = 0,
    extra: { replayOf?: Id<"automationEvents"> } = {},
  ) =>
    t.run(async (ctx) => {
      const at = Date.now() - ago;
      const requestEventId = await ctx.db.insert("requestEvents", {
        requestId: ids.requestId,
        from: null,
        to: "pending",
        actor: role === "owner" ? "borrower" : "owner",
        at,
      });
      return ctx.db.insert("automationEvents", {
        eventKey: `${requestEventId}:${role}`,
        eventType: "borrow_request_created",
        kind: role === "owner" ? "request_created" : "request_approved",
        requestId: ids.requestId,
        requestEventId,
        recipientRole: role,
        recipientUserId: role === "owner" ? ids.ownerId : ids.borrowerId,
        status: "sent",
        attemptCount: 1,
        createdAt: at,
        updatedAt: at,
        ...extra,
      });
    });

  return { t, owner, borrower, notify };
}

describe("activity.unread", () => {
  it("is false everywhere without notifications or when signed out", async () => {
    const { t, owner } = await setup();
    expect(await owner.query(api.activity.unread, {})).toEqual({
      borrowing: false,
      lending: false,
    });
    expect(await t.query(api.activity.unread, {})).toEqual({
      borrowing: false,
      lending: false,
    });
  });

  it("lights only the recipient's tab for their side of the loan", async () => {
    const { owner, borrower, notify } = await setup();
    await notify("owner");
    expect(await owner.query(api.activity.unread, {})).toEqual({
      borrowing: false,
      lending: true,
    });
    expect(await borrower.query(api.activity.unread, {})).toEqual({
      borrowing: false,
      lending: false,
    });
    await notify("borrower");
    expect(await borrower.query(api.activity.unread, {})).toEqual({
      borrowing: true,
      lending: false,
    });
  });

  it("clears a tab once it's seen and lights it again for newer news", async () => {
    const { owner, notify } = await setup();
    await notify("owner", 10_000);
    await owner.mutation(api.activity.markSeen, { tab: "lending" });
    expect((await owner.query(api.activity.unread, {})).lending).toBe(false);

    await notify("owner", -10_000);
    expect((await owner.query(api.activity.unread, {})).lending).toBe(true);
  });

  it("marking one tab seen leaves the other one alone", async () => {
    const { owner, notify } = await setup();
    await notify("owner", 10_000);
    await owner.mutation(api.activity.markSeen, { tab: "borrowing" });
    expect((await owner.query(api.activity.unread, {})).lending).toBe(true);
  });

  it("ignores operator replays of an older notification", async () => {
    const { owner, notify } = await setup();
    const original = await notify("owner", 10_000);
    await owner.mutation(api.activity.markSeen, { tab: "lending" });
    await notify("owner", -10_000, { replayOf: original });
    expect((await owner.query(api.activity.unread, {})).lending).toBe(false);
  });

  it("markSeen needs a signed-in member", async () => {
    const { t } = await setup();
    await expect(
      t.mutation(api.activity.markSeen, { tab: "lending" }),
    ).rejects.toThrow();
  });
});
