// @vitest-environment edge-runtime
import { convexTest, type TestConvex } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api, internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { applyTransition } from "@convex/lib/history";
import schema from "@convex/schema";

import { member, modules, type Member } from "./helpers";

/**
 * Notification outbox (Phase 10, Step 2): rows are saved with the history
 * event they describe, and nothing is delivered. The clock is fixed at
 * 2026-11-28 10:00 UTC. No automation settings exist in these tests.
 */
const NOW = new Date("2026-11-28T10:00:00Z");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

type T = TestConvex<typeof schema>;

let keySeq = 0;
const key = () => `outbox-${(++keySeq).toString().padStart(8, "0")}`;

async function userId(t: T, name: string): Promise<Id<"users">> {
  return t.run(async (ctx) => {
    const user = await ctx.db
      .query("users")
      .withIndex("by_clerkId", (q) => q.eq("clerkId", `user_${name}`))
      .unique();
    if (!user) throw new Error(`no user ${name}`);
    return user._id;
  });
}

function ask(
  who: Member,
  listingId: Id<"listings">,
  idempotencyKey = key(),
  startDate = "2026-12-01",
  endDate = "2026-12-04",
) {
  return who.mutation(api.borrowRequests.create, {
    listingId,
    startDate,
    endDate,
    timeZone: "Europe/Brussels",
    message: "Private borrower message",
    idempotencyKey,
  });
}

async function setup() {
  const t = convexTest(schema, modules);
  const owner = await member(t, "olive");
  const borrower = await member(t, "bruno");
  const other = await member(t, "carla");
  const ownerId = await userId(t, "olive");
  const borrowerId = await userId(t, "bruno");
  const otherId = await userId(t, "carla");
  const listingId = await t.run((ctx) =>
    ctx.db.insert("listings", {
      ownerId,
      name: "Step Ladder",
      category: "diy",
      condition: "good",
      description: "Aluminium step ladder, three steps.",
      locationLabel: "Patershol, Gent",
      status: "active",
      createdAt: 1,
      updatedAt: 1,
    }),
  );
  return { t, owner, borrower, other, ownerId, borrowerId, otherId, listingId };
}

const outbox = (t: T, requestId?: Id<"borrowRequests">) =>
  t.run(async (ctx) =>
    (await ctx.db.query("automationEvents").collect()).filter(
      (row) => requestId === undefined || row.requestId === requestId,
    ),
  );

const history = (t: T, requestId: Id<"borrowRequests">) =>
  t.run((ctx) =>
    ctx.db
      .query("requestEvents")
      .withIndex("by_request", (q) => q.eq("requestId", requestId))
      .collect(),
  );

async function kinds(t: T, requestId: Id<"borrowRequests">) {
  return (await outbox(t, requestId)).map((row) => row.kind);
}

describe("outbox rows", () => {
  it("stores only IDs and delivery state for a new request", async () => {
    const { t, borrower, ownerId, listingId } = await setup();
    const requestId = await ask(borrower, listingId);

    const [event] = await history(t, requestId);
    const request = await t.run((ctx) => ctx.db.get(requestId));
    // The request, its history and its outbox row share one timestamp.
    // convex-test may run a transaction just after the frozen clock, so
    // they are compared with each other, not with NOW.
    const at = request!.createdAt;
    expect(event!.at).toBe(at);
    const rows = await outbox(t);
    expect(rows).toHaveLength(1);
    const { _id, _creationTime, ...fields } = rows[0]!;
    expect(_id).toBeTruthy();
    expect(_creationTime).toEqual(expect.any(Number));
    expect(fields).toEqual({
      eventKey: `request-event:${event!._id}:owner:v1`,
      eventType: "borrow_request_created",
      kind: "request_created",
      requestId,
      requestEventId: event!._id,
      recipientRole: "owner",
      recipientUserId: ownerId,
      status: "pending",
      attemptCount: 0,
      nextAttemptAt: at,
      createdAt: at,
      updatedAt: at,
    });
  });

  it("adds one row per step of a loan, for the other person", async () => {
    const { t, owner, borrower, ownerId, borrowerId, listingId } =
      await setup();
    const id = await ask(borrower, listingId);
    await owner.mutation(api.loans.approve, {
      id,
      pickupNote: "Private pickup note",
    });
    await owner.mutation(api.loans.markReady, { id });
    await borrower.mutation(api.loans.confirmPickup, { id });
    await borrower.mutation(api.loans.markReturned, { id });
    await owner.mutation(api.loans.confirmReturn, { id });

    const rows = await outbox(t, id);
    expect(rows.map((r) => [r.kind, r.recipientUserId])).toEqual([
      ["request_created", ownerId],
      ["request_approved", borrowerId],
      ["ready_for_pickup", borrowerId],
      ["pickup_confirmed", ownerId],
      ["return_marked", ownerId],
      ["return_confirmed", borrowerId],
    ]);
    expect(rows.slice(1).map((r) => r.eventType)).toEqual(
      Array(5).fill("borrow_request_status_changed"),
    );
    // Each row points to its own history event.
    const events = await history(t, id);
    expect(rows.map((r) => r.requestEventId)).toEqual(events.map((e) => e._id));
    expect(new Set(rows.map((r) => r.eventKey)).size).toBe(rows.length);
    expect(JSON.stringify(rows)).not.toMatch(/Private|Step Ladder|Tester|@/);
  });

  it("notifies the other person about declines and cancellations", async () => {
    const { t, owner, borrower, ownerId, borrowerId, listingId } =
      await setup();

    const declined = await ask(borrower, listingId);
    await owner.mutation(api.loans.decline, { id: declined });
    expect((await outbox(t, declined)).at(-1)).toMatchObject({
      kind: "request_declined",
      recipientUserId: borrowerId,
    });

    const byBorrower = await ask(borrower, listingId);
    await borrower.mutation(api.borrowRequests.cancel, { id: byBorrower });
    expect((await outbox(t, byBorrower)).at(-1)).toMatchObject({
      kind: "cancelled_by_borrower",
      recipientUserId: ownerId,
    });

    const byOwner = await ask(borrower, listingId);
    await owner.mutation(api.loans.approve, { id: byOwner });
    await owner.mutation(api.borrowRequests.cancel, { id: byOwner });
    expect((await outbox(t, byOwner)).at(-1)).toMatchObject({
      kind: "cancelled_by_owner",
      recipientUserId: borrowerId,
    });
  });

  it("notifies each borrower whose overlapping request is declined", async () => {
    const { t, owner, borrower, other, otherId, listingId } = await setup();
    const chosen = await ask(borrower, listingId);
    const overlapping = await ask(other, listingId);
    const later = await ask(
      other,
      listingId,
      key(),
      "2026-12-10",
      "2026-12-12",
    );
    await owner.mutation(api.loans.approve, { id: chosen });

    expect((await outbox(t, overlapping)).at(-1)).toMatchObject({
      kind: "request_dates_taken",
      recipientUserId: otherId,
    });
    expect(await kinds(t, later)).toEqual(["request_created"]);
  });

  it("uses the same neutral kind for archived and removed listings", async () => {
    const archived = await setup();
    const first = await ask(archived.borrower, archived.listingId);
    await archived.owner.mutation(api.myListings.archive, {
      id: archived.listingId,
    });
    expect(await kinds(archived.t, first)).toEqual([
      "request_created",
      "listing_unavailable",
    ]);

    const removed = await setup();
    const second = await ask(removed.borrower, removed.listingId);
    const admin = await member(removed.t, "dave");
    const adminId = await userId(removed.t, "dave");
    await removed.t.run((ctx) => ctx.db.patch(adminId, { role: "admin" }));
    await admin.mutation(api.admin.removeListing, {
      id: removed.listingId,
      reason: "Private admin reason",
    });
    const rows = await outbox(removed.t);
    expect(rows.map((r) => [r.requestId, r.kind, r.recipientUserId])).toEqual([
      [second, "request_created", removed.ownerId],
      [second, "listing_unavailable", removed.borrowerId],
    ]);
    expect(JSON.stringify(rows)).not.toContain("Private");
  });

  it("adds nothing when a loan becomes overdue, then resumes", async () => {
    const { t, owner, borrower, listingId } = await setup();
    const id = await ask(borrower, listingId);
    await owner.mutation(api.loans.approve, { id });
    await owner.mutation(api.loans.markReady, { id });
    await borrower.mutation(api.loans.confirmPickup, { id });
    const before = await outbox(t);

    vi.setSystemTime(new Date("2026-12-05T10:00:00Z"));
    expect(await t.mutation(internal.loans.markOverdueLoans, {})).toBe(1);
    expect((await history(t, id)).at(-1)?.to).toBe("overdue");
    expect(await outbox(t)).toEqual(before);
    const reminders = await t.run((ctx) =>
      ctx.db.query("automationReminders").collect(),
    );
    expect(reminders).toEqual([]);

    await borrower.mutation(api.loans.markReturned, { id });
    expect((await kinds(t, id)).at(-1)).toBe("return_marked");
  });
});

describe("saved together, once", () => {
  it("adds nothing for retried, refused or repeated changes", async () => {
    const { t, owner, borrower, other, listingId } = await setup();
    const retryKey = key();
    const id = await ask(borrower, listingId, retryKey);
    expect(await ask(borrower, listingId, retryKey)).toBe(id);
    expect(await kinds(t, id)).toEqual(["request_created"]);

    await expect(other.mutation(api.loans.approve, { id })).rejects.toThrow();
    await expect(
      borrower.mutation(api.loans.approve, { id }),
    ).rejects.toThrow();
    expect(await kinds(t, id)).toEqual(["request_created"]);

    await owner.mutation(api.loans.approve, { id });
    await expect(owner.mutation(api.loans.approve, { id })).rejects.toThrow();
    expect(await kinds(t, id)).toEqual(["request_created", "request_approved"]);
  });

  it("rolls back the change, history and outbox row together", async () => {
    const { t, borrower, ownerId, listingId } = await setup();
    const id = await ask(borrower, listingId);
    const before = {
      request: await t.run((ctx) => ctx.db.get(id)),
      history: await history(t, id),
      outbox: await outbox(t),
    };

    let rowsInside = 0;
    await expect(
      t.run(async (ctx) => {
        const request = await ctx.db.get(id);
        await applyTransition(ctx, request!, "approved", {
          role: "owner",
          userId: ownerId,
        });
        rowsInside = (await ctx.db.query("automationEvents").collect()).length;
        throw new Error("a later step failed");
      }),
    ).rejects.toThrow("a later step failed");

    // The row was added inside the transaction, then rolled back with it.
    expect(rowsInside).toBe(2);
    expect(await t.run((ctx) => ctx.db.get(id))).toEqual(before.request);
    expect(await history(t, id)).toEqual(before.history);
    expect(await outbox(t)).toEqual(before.outbox);
  });

  it("notifies only one borrower of an approval when two race", async () => {
    const { t, owner, borrower, other, listingId } = await setup();
    const first = await ask(borrower, listingId);
    const second = await ask(other, listingId);
    await Promise.allSettled([
      owner.mutation(api.loans.approve, { id: first }),
      owner.mutation(api.loans.approve, { id: second }),
    ]);
    const decided = (await outbox(t))
      .map((row) => row.kind)
      .filter((kind) => kind !== "request_created")
      .sort();
    expect(decided).toEqual(["request_approved", "request_dates_taken"]);
  });

  it("creates nothing for backfilled history", async () => {
    const { t, ownerId, borrowerId, listingId } = await setup();
    const id = await t.run((ctx) =>
      ctx.db.insert("borrowRequests", {
        listingId,
        ownerId,
        borrowerId,
        startDate: "2026-12-01",
        endDate: "2026-12-04",
        status: "cancelled",
        cancelledAt: 2,
        cancelledBy: borrowerId,
        createdAt: 1,
        updatedAt: 2,
      }),
    );
    await t.mutation(internal.loans.backfillHistory, {});
    expect(await history(t, id)).toHaveLength(2);
    expect(await outbox(t)).toEqual([]);
  });
});

describe("no delivery in Step 2", () => {
  it("schedules nothing, freezes no email and needs no recipient email", async () => {
    const { t, owner, borrower, ownerId, listingId } = await setup();
    expect((await t.run((ctx) => ctx.db.get(ownerId)))?.email).toBeUndefined();
    const id = await ask(borrower, listingId);
    await owner.mutation(api.loans.approve, { id });

    const state = await t.run(async (ctx) => ({
      scheduled: await ctx.db.system.query("_scheduled_functions").collect(),
      payloads: await ctx.db.query("automationPayloads").collect(),
    }));
    expect(state).toEqual({ scheduled: [], payloads: [] });
    for (const row of await outbox(t)) {
      expect(row).toMatchObject({ status: "pending", attemptCount: 0 });
    }
  });
});
