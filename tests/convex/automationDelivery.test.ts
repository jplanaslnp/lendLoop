// @vitest-environment edge-runtime
import { convexTest, type TestConvex } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api, internal } from "@convex/_generated/api";
import type { Doc, Id } from "@convex/_generated/dataModel";
import * as automation from "@convex/automation";
import {
  BATCH_SIZE,
  LATE_MS,
  LOCK_MS,
  RETENTION_MS,
  STUCK_LOCK_MS,
} from "@convex/lib/automationRules";
import schema from "@convex/schema";
import * as users from "@convex/users";

import { member, modules, type Member } from "./helpers";

/**
 * Outbox delivery state (Phase 10) in mock mode: locks, claims, results,
 * limits, upkeep and operator recovery. Nothing is sent, and no wake-up is
 * scheduled because the n8n settings are missing. Real email is tested in
 * emailDelivery.test.ts. The clock starts at 2026-11-28 10:00 UTC, one hour after the start
 * time.
 */
const NOW = new Date("2026-11-28T10:00:00Z");
const START = "2026-11-28T09:00:00Z";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.stubEnv("AUTOMATION_ENABLED", "true");
  vi.stubEnv("AUTOMATION_ENV", "development");
  vi.stubEnv("AUTOMATION_START_AT", START);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

type T = TestConvex<typeof schema>;
type EventId = Id<"automationEvents">;
type Outcome = "SENT" | "TEMPORARY" | "REJECTED" | "UNKNOWN";

const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);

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

let keySeq = 0;
function ask(who: Member, listingId: Id<"listings">) {
  return who.mutation(api.borrowRequests.create, {
    listingId,
    startDate: "2026-12-01",
    endDate: "2026-12-04",
    timeZone: "Europe/Brussels",
    message: "Private borrower message",
    idempotencyKey: `delivery-${(++keySeq).toString().padStart(8, "0")}`,
  });
}

/** A pending request with one outbox event (`request_created`, to owner). */
async function setup() {
  const t = convexTest(schema, modules);
  const owner = await member(t, "olive");
  const borrower = await member(t, "bruno");
  const ownerId = await userId(t, "olive");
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
  const requestId = await ask(borrower, listingId);
  const [first] = await t.run((ctx) =>
    ctx.db.query("automationEvents").collect(),
  );
  const eventId = first!._id;
  return { t, owner, borrower, ownerId, listingId, requestId, eventId };
}

const start = (t: T) => t.mutation(internal.automation.processBatch, {});
const claim = (t: T, eventId: string, attempt = 1) =>
  t.mutation(internal.automation.claim, { eventId, attempt });
const report = (t: T, eventId: string, outcome: Outcome, attempt = 1) =>
  t.mutation(internal.automation.recordResult, { eventId, attempt, outcome });

async function eventOf(t: T, id: EventId): Promise<Doc<"automationEvents">> {
  const event = await t.run((ctx) => ctx.db.get(id));
  if (!event) throw new Error("no event");
  return event;
}

const patch = (t: T, id: EventId, fields: Partial<Doc<"automationEvents">>) =>
  t.run((ctx) => ctx.db.patch(id, fields));

const payloads = (t: T) =>
  t.run((ctx) => ctx.db.query("automationPayloads").collect());

const scheduled = (t: T) =>
  t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());

/** Moves past the retry time and starts the next attempt. */
async function nextAttempt(t: T, id: EventId) {
  const { nextAttemptAt } = await eventOf(t, id);
  vi.setSystemTime(nextAttemptAt!);
  expect((await start(t)).map((s) => s.eventId)).toContain(id);
}

/** Copies of an event, each with its own key. */
async function copies(
  t: T,
  id: EventId,
  count: number,
  fields: Partial<Doc<"automationEvents">> = {},
) {
  const { _id, _creationTime, ...event } = await eventOf(t, id);
  return t.run(async (ctx) => {
    const ids: EventId[] = [];
    for (let i = 0; i < count; i++) {
      ids.push(
        await ctx.db.insert("automationEvents", {
          ...event,
          eventKey: `copy:${_id}:${_creationTime}:${++keySeq}`,
          ...fields,
        }),
      );
    }
    return ids;
  });
}

async function expectCode(promise: Promise<unknown>, code: string) {
  await expect(promise).rejects.toEqual(
    expect.objectContaining({ data: expect.objectContaining({ code }) }),
  );
}

/** Every function Convex can call in a module: "name: type, access". */
function callableFunctions(module: object): string[] {
  return Object.entries(module)
    .flatMap(([name, value]: [string, Record<string, unknown>]) => {
      const type = value.isQuery
        ? "query"
        : value.isMutation
          ? "mutation"
          : value.isAction
            ? "action"
            : value.isHttp
              ? "http"
              : null;
      if (type === null) return [];
      const internalOnly = value.isInternal === true && !value.isPublic;
      return [`${name}: ${type}, ${internalOnly ? "internal" : "PUBLIC"}`];
    })
    .sort();
}

describe("access", () => {
  it("keeps every function in convex/automation.ts internal", () => {
    // Reads and writes. Review any new or changed function before updating
    // this list; none may be public.
    expect(callableFunctions(automation)).toEqual([
      "acknowledge: mutation, internal",
      "acknowledgeExpired: mutation, internal",
      "cancel: mutation, internal",
      "claim: mutation, internal",
      "cleanup: mutation, internal",
      "closeBacklog: mutation, internal",
      "healthy: query, internal",
      "processBatch: mutation, internal",
      "recordDispatchFailures: mutation, internal",
      "recordResult: mutation, internal",
      "replay: mutation, internal",
      "retrySetupErrors: mutation, internal",
      "status: query, internal",
    ]);
  });

  it("would notice public queries and mutations", () => {
    // Real public functions, to show that the check above can fail.
    expect(callableFunctions(users)).toEqual([
      "current: query, PUBLIC",
      "ensureCurrent: mutation, PUBLIC",
    ]);
  });
});

describe("starting attempts", () => {
  it("does nothing, without touching the database, while off", async () => {
    const { t, eventId } = await setup();
    const before = await eventOf(t, eventId);
    const handler = (
      automation.processBatch as unknown as {
        _handler: (ctx: unknown, args: object) => Promise<unknown>;
      }
    )._handler;
    const noDatabase = {
      get db(): never {
        throw new Error("the database was used");
      },
    };
    for (const [name, value] of [
      ["AUTOMATION_ENABLED", "false"],
      ["AUTOMATION_ENV", "production"],
      ["NOTIFICATION_MODE", "live"],
      ["AUTOMATION_START_AT", ""],
    ] as const) {
      vi.stubEnv(name, value);
      expect(await handler(noDatabase, {}), name).toEqual([]);
      expect(await start(t)).toEqual([]);
      vi.stubEnv("AUTOMATION_ENABLED", "true");
      vi.stubEnv("AUTOMATION_ENV", "development");
      vi.stubEnv("NOTIFICATION_MODE", "mock");
      vi.stubEnv("AUTOMATION_START_AT", START);
    }
    // Turned on, the same handler does reach the database.
    await expect(handler(noDatabase, {})).rejects.toThrow(
      "the database was used",
    );
    expect(await eventOf(t, eventId)).toEqual(before);
  });

  it("locks an event for 10 minutes, and only once", async () => {
    const { t, eventId } = await setup();
    expect(await start(t)).toEqual([{ eventId, attempt: 1 }]);
    const event = await eventOf(t, eventId);
    expect(event).toMatchObject({ status: "processing", attemptCount: 1 });
    expect(event.leaseExpiresAt).toBe(event.updatedAt + LOCK_MS);
    expect(event.nextAttemptAt).toBeUndefined();
    expect(await start(t)).toEqual([]);
  });

  it("takes small batches, oldest first, and schedules nothing", async () => {
    const { t, eventId } = await setup();
    const event = await eventOf(t, eventId);
    const older = await copies(t, eventId, BATCH_SIZE + 2, {
      nextAttemptAt: event.nextAttemptAt! - MINUTE,
    });
    const first = await start(t);
    expect(first).toHaveLength(BATCH_SIZE);
    expect(first.every((s) => older.includes(s.eventId))).toBe(true);
    const second = await start(t);
    expect(second).toHaveLength(3);
    expect(second.at(-1)?.eventId).toBe(eventId);
    expect(await scheduled(t)).toEqual([]);
  });

  it("never starts an event twice from parallel runs", async () => {
    const { t, eventId } = await setup();
    const runs = await Promise.all([start(t), start(t)]);
    expect(runs.flat()).toEqual([{ eventId, attempt: 1 }]);
  });
});

describe("events from before activation", () => {
  it("are never started, and closeBacklog skips them", async () => {
    const { t, eventId } = await setup();
    const old = Date.parse(START) - 1;
    await patch(t, eventId, { createdAt: old, nextAttemptAt: old });
    expect(await start(t)).toEqual([]);
    expect((await eventOf(t, eventId)).status).toBe("pending");

    expect(await t.mutation(internal.automation.closeBacklog, {})).toBe(1);
    expect(await eventOf(t, eventId)).toMatchObject({
      status: "skipped",
      lastErrorCode: "BEFORE_ACTIVATION",
    });
    expect(await t.mutation(internal.automation.closeBacklog, {})).toBe(0);
  });

  it("are closed if they become due later, as UNCERTAIN if maybe sent", async () => {
    const { t, eventId } = await setup();
    const old = Date.parse(START) - 1;
    await patch(t, eventId, { createdAt: old });
    const [maybeSent] = await copies(t, eventId, 1, { mayHaveSent: true });
    expect(await start(t)).toEqual([]);
    expect((await eventOf(t, eventId)).status).toBe("skipped");
    expect(await eventOf(t, maybeSent!)).toMatchObject({
      status: "failed",
      lastErrorCode: "UNCERTAIN",
    });
  });

  it("are stopped at the claim when only their history is older", async () => {
    const { t, eventId } = await setup();
    const { requestEventId } = await eventOf(t, eventId);
    await t.run((ctx) =>
      ctx.db.patch(requestEventId, { at: Date.parse(START) - 1 }),
    );
    await start(t);
    expect(await claim(t, eventId)).toBe("stop");
    expect((await eventOf(t, eventId)).lastErrorCode).toBe("BEFORE_ACTIVATION");
  });

  it("stay untouched without a valid start time", async () => {
    const { t, eventId } = await setup();
    const before = await eventOf(t, eventId);
    for (const value of ["", "2027-01-01T00:00:00Z"]) {
      vi.stubEnv("AUTOMATION_START_AT", value);
      expect(await start(t)).toEqual([]);
      expect(await t.mutation(internal.automation.closeBacklog, {})).toBe(0);
    }
    expect(await eventOf(t, eventId)).toEqual(before);
  });
});

describe("claims", () => {
  it("succeed once per attempt, even in parallel, and need no email", async () => {
    const { t, eventId, ownerId } = await setup();
    const owner = await t.run((ctx) => ctx.db.get(ownerId));
    expect(owner?.email).toBeUndefined();
    await start(t);
    const answers = await Promise.all([claim(t, eventId), claim(t, eventId)]);
    expect(answers.sort()).toEqual(["mock", "refused"]);
    const event = await eventOf(t, eventId);
    expect(event.claimedAttempts).toEqual([1]);
    expect(event.firstClaimedAt).toBe(event.updatedAt);
  });

  it("are refused without changes when wrong, late or paused", async () => {
    const { t, eventId, requestId } = await setup();
    expect(await claim(t, eventId)).toBe("refused"); // not started
    await start(t);
    const before = await eventOf(t, eventId);
    expect(await claim(t, eventId, 2)).toBe("refused");
    expect(await claim(t, "nonsense")).toBe("refused");
    expect(await claim(t, requestId)).toBe("refused");
    vi.stubEnv("AUTOMATION_ENABLED", "false");
    expect(await claim(t, eventId)).toBe("refused");
    vi.stubEnv("AUTOMATION_ENABLED", "true");
    vi.setSystemTime(before.leaseExpiresAt!);
    expect(await claim(t, eventId)).toBe("refused");
    expect(await eventOf(t, eventId)).toEqual(before);
    expect(await payloads(t)).toEqual([]);
  });

  it("skip outdated notices and disabled recipients", async () => {
    const outdated = await setup();
    await start(outdated.t);
    await outdated.owner.mutation(api.loans.decline, {
      id: outdated.requestId,
    });
    expect(await claim(outdated.t, outdated.eventId)).toBe("stop");
    expect(await eventOf(outdated.t, outdated.eventId)).toMatchObject({
      status: "skipped",
      lastErrorCode: "SUPERSEDED",
    });

    const disabled = await setup();
    await disabled.t.run((ctx) =>
      ctx.db.patch(disabled.ownerId, { disabledAt: 1 }),
    );
    await start(disabled.t);
    expect(await claim(disabled.t, disabled.eventId)).toBe("stop");
    expect((await eventOf(disabled.t, disabled.eventId)).lastErrorCode).toBe(
      "RECIPIENT_DISABLED",
    );
    expect(await payloads(disabled.t)).toEqual([]);
  });

  it("fail when the stored records don't match", async () => {
    const wrongRecipient = await setup();
    const borrowerId = await userId(wrongRecipient.t, "bruno");
    await patch(wrongRecipient.t, wrongRecipient.eventId, {
      recipientUserId: borrowerId,
    });

    const wrongKind = await setup();
    await patch(wrongKind.t, wrongKind.eventId, { kind: "return_marked" });

    const newOwner = await setup();
    const otherId = await userId(newOwner.t, "bruno");
    await newOwner.t.run((ctx) =>
      ctx.db.patch(newOwner.listingId, { ownerId: otherId }),
    );

    for (const { t, eventId } of [wrongRecipient, wrongKind, newOwner]) {
      await start(t);
      expect(await claim(t, eventId)).toBe("stop");
      expect(await eventOf(t, eventId)).toMatchObject({
        status: "failed",
        lastErrorCode: "MISMATCH",
      });
      expect(await payloads(t)).toEqual([]);
    }
  });
});

describe("frozen content", () => {
  it("stays the same across retries, has no addresses, then is deleted", async () => {
    const { t, eventId, listingId } = await setup();
    await start(t);
    await claim(t, eventId);
    const [frozen] = await payloads(t);
    expect(Object.keys(frozen!).sort()).toEqual([
      "_creationTime",
      "_id",
      "createdAt",
      "eventId",
      "html",
      "subject",
      "text",
    ]);
    expect(frozen!.text).toContain("Item: Step Ladder");
    expect(frozen!.text).toContain("https://lendloop.invalid/lending");
    expect(JSON.stringify(frozen)).not.toMatch(/@|Tester|Private|Patershol/);

    await t.run((ctx) => ctx.db.patch(listingId, { name: "Renamed" }));
    await report(t, eventId, "UNKNOWN");
    await nextAttempt(t, eventId);
    expect(await claim(t, eventId, 2)).toBe("mock");
    expect(await payloads(t)).toEqual([frozen]);

    await report(t, eventId, "SENT", 2);
    expect(await payloads(t)).toEqual([]);
  });

  it("is never rebuilt if it goes missing", async () => {
    const { t, eventId } = await setup();
    await start(t);
    await claim(t, eventId);
    await report(t, eventId, "TEMPORARY");
    const [frozen] = await payloads(t);
    await t.run((ctx) => ctx.db.delete(frozen!._id));
    await nextAttempt(t, eventId);
    expect(await claim(t, eventId, 2)).toBe("stop");
    expect((await eventOf(t, eventId)).lastErrorCode).toBe("PAYLOAD_MISSING");
    expect(await payloads(t)).toEqual([]);
  });
});

describe("results and retries", () => {
  it("marks SENT as a mock send and ignores later results", async () => {
    const { t, eventId } = await setup();
    await start(t);
    await claim(t, eventId);
    expect(await report(t, eventId, "SENT")).toBe("recorded");
    const sent = await eventOf(t, eventId);
    expect(sent).toMatchObject({ status: "sent", deliveryMode: "mock" });
    expect(sent.finishedAt).toBe(sent.sentAt);
    expect(sent.leaseExpiresAt).toBeUndefined();
    for (const outcome of ["SENT", "REJECTED", "UNKNOWN"] as const) {
      expect(await report(t, eventId, outcome)).toBe("unchanged");
    }
    expect(await eventOf(t, eventId)).toEqual(sent);
  });

  it("retries TEMPORARY after about a minute, and may still skip", async () => {
    const { t, eventId, owner, requestId } = await setup();
    await start(t);
    await claim(t, eventId);
    await report(t, eventId, "TEMPORARY");
    const event = await eventOf(t, eventId);
    expect(event).toMatchObject({
      status: "pending",
      lastErrorCode: "TEMPORARY",
    });
    expect(event.mayHaveSent).toBeUndefined();
    const delay = event.nextAttemptAt! - event.updatedAt;
    expect(delay).toBeGreaterThanOrEqual(0.8 * MINUTE);
    expect(delay).toBeLessThanOrEqual(1.2 * MINUTE);
    expect(await start(t)).toEqual([]);
    expect(await scheduled(t)).toEqual([]);

    await owner.mutation(api.loans.decline, { id: requestId });
    await nextAttempt(t, eventId);
    expect(await claim(t, eventId, 2)).toBe("stop");
    expect((await eventOf(t, eventId)).status).toBe("skipped");
  });

  it("fails REJECTED at once, or as UNCERTAIN after an unclear attempt", async () => {
    const clear = await setup();
    await start(clear.t);
    await claim(clear.t, clear.eventId);
    await report(clear.t, clear.eventId, "REJECTED");
    expect(await eventOf(clear.t, clear.eventId)).toMatchObject({
      status: "failed",
      lastErrorCode: "REJECTED",
    });
    expect(await payloads(clear.t)).toEqual([]);

    const unclear = await setup();
    await start(unclear.t);
    await claim(unclear.t, unclear.eventId);
    await report(unclear.t, unclear.eventId, "UNKNOWN");
    await nextAttempt(unclear.t, unclear.eventId);
    await claim(unclear.t, unclear.eventId, 2);
    await report(unclear.t, unclear.eventId, "REJECTED", 2);
    expect(await eventOf(unclear.t, unclear.eventId)).toMatchObject({
      status: "failed",
      lastErrorCode: "UNCERTAIN",
    });
  });

  it("never skips a possible send, even when it is outdated", async () => {
    const { t, eventId, owner, requestId } = await setup();
    await start(t);
    await claim(t, eventId);
    await report(t, eventId, "UNKNOWN");
    expect((await eventOf(t, eventId)).mayHaveSent).toBe(true);
    await owner.mutation(api.loans.decline, { id: requestId });
    await nextAttempt(t, eventId);
    expect(await claim(t, eventId, 2)).toBe("stop");
    expect(await eventOf(t, eventId)).toMatchObject({
      status: "failed",
      lastErrorCode: "UNCERTAIN",
    });
  });

  it("treats an expired lock as a possible send only if it was claimed", async () => {
    for (const claimed of [false, true]) {
      const { t, eventId } = await setup();
      await start(t);
      if (claimed) await claim(t, eventId);
      advance(LOCK_MS + MINUTE);
      expect(await start(t)).toEqual([]);
      const event = await eventOf(t, eventId);
      expect(event).toMatchObject({
        status: "pending",
        lastErrorCode: "LOCK_EXPIRED",
      });
      expect(event.mayHaveSent).toBe(claimed ? true : undefined);
    }
  });

  it("accepts a late SENT from an earlier claim, but no other late result", async () => {
    const { t, eventId } = await setup();
    await start(t);
    await claim(t, eventId);
    advance(LOCK_MS + MINUTE);
    await start(t); // releases the lock
    await nextAttempt(t, eventId);
    const before = await eventOf(t, eventId);
    expect(before.attemptCount).toBe(2);
    expect(await report(t, eventId, "REJECTED", 1)).toBe("unchanged");
    // Attempt 2 has started but was never claimed.
    expect(await report(t, eventId, "SENT", 2)).toBe("refused");
    expect(await eventOf(t, eventId)).toEqual(before);

    expect(await report(t, eventId, "SENT", 1)).toBe("recorded");
    expect((await eventOf(t, eventId)).status).toBe("sent");
    expect(await claim(t, eventId, 2)).toBe("refused");
  });

  it("lets a late SENT resolve UNCERTAIN unless an operator handled it", async () => {
    for (const handled of [false, true]) {
      const { t, eventId } = await setup();
      await start(t);
      await claim(t, eventId);
      await report(t, eventId, "UNKNOWN");
      // From the stored claim time: convex-test can run a transaction just
      // after the frozen clock.
      const { firstClaimedAt } = await eventOf(t, eventId);
      vi.setSystemTime(firstClaimedAt! + 23 * HOUR);
      expect(await start(t)).toEqual([]);
      expect((await eventOf(t, eventId)).lastErrorCode).toBe("UNCERTAIN");
      if (handled) {
        await t.mutation(internal.automation.acknowledge, {
          eventId,
          reason: "confirmed_sent",
        });
      }
      expect(await report(t, eventId, "SENT")).toBe(
        handled ? "unchanged" : "recorded",
      );
      expect((await eventOf(t, eventId)).status).toBe(
        handled ? "failed" : "sent",
      );
    }
  });

  it("records a claimed result while paused", async () => {
    const { t, eventId } = await setup();
    await start(t);
    await claim(t, eventId);
    vi.stubEnv("AUTOMATION_ENABLED", "false");
    expect(await report(t, eventId, "SENT")).toBe("recorded");
  });
});

describe("requests n8n refused", () => {
  type Code = "DISPATCH_FAILED" | "SETUP_ERROR";
  const refuse = (t: T, eventId: EventId, code: Code, attempt = 1) =>
    t.mutation(internal.automation.recordDispatchFailures, {
      failures: [{ eventId, attempt, code }],
    });

  it("retry soon for a busy server, or in about 6 hours for a setup error", async () => {
    for (const [code, base] of [
      ["DISPATCH_FAILED", MINUTE],
      ["SETUP_ERROR", 6 * HOUR],
    ] as const) {
      const { t, eventId } = await setup();
      await start(t);
      expect(await refuse(t, eventId, code)).toBe(1);
      const event = await eventOf(t, eventId);
      expect(event).toMatchObject({ status: "pending", lastErrorCode: code });
      expect(event.leaseExpiresAt).toBeUndefined();
      expect(event.mayHaveSent).toBeUndefined();
      const delay = event.nextAttemptAt! - event.updatedAt;
      expect(delay).toBeGreaterThanOrEqual(0.8 * base);
      expect(delay).toBeLessThanOrEqual(1.2 * base);
      expect(await claim(t, eventId)).toBe("refused");
    }
  });

  it("change nothing if the attempt was claimed, old or not started", async () => {
    const { t, eventId } = await setup();
    expect(await refuse(t, eventId, "DISPATCH_FAILED")).toBe(0);
    await start(t);
    expect(await refuse(t, eventId, "DISPATCH_FAILED", 2)).toBe(0);
    await claim(t, eventId);
    const claimed = await eventOf(t, eventId);
    expect(await refuse(t, eventId, "SETUP_ERROR")).toBe(0);
    expect(await eventOf(t, eventId)).toEqual(claimed);

    await report(t, eventId, "TEMPORARY");
    await nextAttempt(t, eventId);
    const second = await eventOf(t, eventId);
    expect(await refuse(t, eventId, "DISPATCH_FAILED", 1)).toBe(0);
    expect(await eventOf(t, eventId)).toEqual(second);
  });

  it("never reset the limits, and end as UNCERTAIN after a possible send", async () => {
    const { t, eventId } = await setup();
    await start(t);
    await patch(t, eventId, { attemptCount: 20 });
    expect(await refuse(t, eventId, "DISPATCH_FAILED", 20)).toBe(1);
    expect(await eventOf(t, eventId)).toMatchObject({
      status: "failed",
      lastErrorCode: "ATTEMPTS_USED",
    });

    const unclear = await setup();
    await start(unclear.t);
    await claim(unclear.t, unclear.eventId);
    await report(unclear.t, unclear.eventId, "UNKNOWN");
    await nextAttempt(unclear.t, unclear.eventId);
    await patch(unclear.t, unclear.eventId, { attemptCount: 20 });
    await refuse(unclear.t, unclear.eventId, "SETUP_ERROR", 20);
    expect((await eventOf(unclear.t, unclear.eventId)).lastErrorCode).toBe(
      "UNCERTAIN",
    );
  });

  it("are limited to one batch", async () => {
    const { t, eventId } = await setup();
    const failure = { eventId, attempt: 1, code: "SETUP_ERROR" } as const;
    await expect(
      t.mutation(internal.automation.recordDispatchFailures, {
        failures: Array(BATCH_SIZE + 1).fill(failure),
      }),
    ).rejects.toThrow("Too many failures");
  });

  it("can be retried sooner after a setup fix, 50 at a time", async () => {
    const { t, eventId } = await setup();
    await start(t);
    await refuse(t, eventId, "SETUP_ERROR");
    await copies(t, eventId, 50);
    const before = await eventOf(t, eventId);
    const retry = () => t.mutation(internal.automation.retrySetupErrors, {});
    expect([await retry(), await retry(), await retry()]).toEqual([50, 1, 0]);

    const after = await eventOf(t, eventId);
    expect(after.nextAttemptAt).toBe(after.updatedAt);
    expect(after.lastErrorCode).toBeUndefined();
    expect(after).toMatchObject({
      attemptCount: before.attemptCount,
      createdAt: before.createdAt,
    });
    expect(await scheduled(t)).toEqual([]);
  });
});

describe("time limits", () => {
  it("fails an unclaimed event after 72 hours", async () => {
    const { t, eventId } = await setup();
    const { createdAt } = await eventOf(t, eventId);
    vi.setSystemTime(createdAt + 72 * HOUR);
    expect(await start(t)).toEqual([]);
    expect(await eventOf(t, eventId)).toMatchObject({
      status: "failed",
      lastErrorCode: "EXPIRED",
    });
  });

  it("checks the 72 hours again at the claim", async () => {
    const { t, eventId } = await setup();
    const { createdAt } = await eventOf(t, eventId);
    vi.setSystemTime(createdAt + 72 * HOUR - MINUTE);
    expect(await start(t)).toHaveLength(1);
    advance(2 * MINUTE);
    expect(await claim(t, eventId)).toBe("stop");
    expect((await eventOf(t, eventId)).lastErrorCode).toBe("EXPIRED");
  });

  it("stops 23 hours after the first claim", async () => {
    const { t, eventId } = await setup();
    await start(t);
    await claim(t, eventId);
    await report(t, eventId, "TEMPORARY");
    const { firstClaimedAt } = await eventOf(t, eventId);
    vi.setSystemTime(firstClaimedAt! + 23 * HOUR);
    expect(await start(t)).toEqual([]);
    // Every attempt was reported as not sent, so this isn't UNCERTAIN.
    expect(await eventOf(t, eventId)).toMatchObject({
      status: "failed",
      lastErrorCode: "EXPIRED",
    });
    expect(await payloads(t)).toEqual([]);
  });
});

describe("operator tools", () => {
  async function rejected() {
    const ctx = await setup();
    await start(ctx.t);
    await claim(ctx.t, ctx.eventId);
    await report(ctx.t, ctx.eventId, "REJECTED");
    return ctx;
  }

  it("shows counts, IDs and fixed codes only", async () => {
    const { t, eventId } = await rejected();
    const status = await t.query(internal.automation.status, {});
    expect(status.automation).toBe("ON");
    expect(status.counts.find((c) => c.status === "failed")).toEqual({
      status: "failed",
      count: 1,
      capped: false,
    });
    expect(status.openFailures).toEqual([
      {
        eventId,
        kind: "request_created",
        code: "REJECTED",
        attempts: 1,
        everClaimed: true,
        mayHaveSent: false,
        finishedAt: expect.any(Number),
      },
    ]);
    expect(JSON.stringify(status)).not.toMatch(/Step Ladder|Tester|@|Private/);
  });

  it("acknowledges a failure once, without sending anything", async () => {
    const { t, eventId } = await setup();
    const args = { eventId, reason: "no_longer_needed" } as const;
    await expectCode(
      t.mutation(internal.automation.acknowledge, args),
      "NOT_FAILED",
    );
    await start(t);
    await claim(t, eventId);
    await report(t, eventId, "REJECTED");
    await t.mutation(internal.automation.acknowledge, args);
    expect(await eventOf(t, eventId)).toMatchObject({
      status: "failed",
      operatorReason: "no_longer_needed",
      acknowledgedAt: expect.any(Number),
    });
    await expectCode(
      t.mutation(internal.automation.acknowledge, args),
      "ALREADY_HANDLED",
    );
    expect(await start(t)).toEqual([]);
  });

  it("cancels only events that were never claimed", async () => {
    const { t, eventId } = await setup();
    const [claimedId] = await copies(t, eventId, 1);
    await start(t);
    await claim(t, claimedId!);
    await expectCode(
      t.mutation(internal.automation.cancel, { eventId: claimedId! }),
      "ALREADY_CLAIMED",
    );
    await t.mutation(internal.automation.cancel, { eventId });
    expect(await eventOf(t, eventId)).toMatchObject({
      status: "skipped",
      lastErrorCode: "OPERATOR_CANCELLED",
    });
    expect(await claim(t, eventId)).toBe("refused");
    await expectCode(
      t.mutation(internal.automation.cancel, { eventId }),
      "NOT_ACTIVE",
    );
  });

  it("replays once, as a linked event, after accepting duplicate risk", async () => {
    const { t, eventId, owner, requestId } = await rejected();
    const args = { eventId, reason: "setup_fixed" } as const;
    await expectCode(
      t.mutation(internal.automation.replay, args),
      "DUPLICATE_RISK",
    );
    const replayId = await t.mutation(internal.automation.replay, {
      ...args,
      acceptDuplicateRisk: true,
    });
    const original = await eventOf(t, eventId);
    expect(original).toMatchObject({
      status: "failed",
      lastErrorCode: "REJECTED",
      operatorReason: "setup_fixed",
    });
    const replayed = await eventOf(t, replayId);
    expect(replayed).toMatchObject({
      eventKey: `${original.eventKey}:replay`,
      replayOf: eventId,
      duplicateRiskAccepted: true,
      status: "pending",
      attemptCount: 0,
    });
    expect(replayed.claimedAttempts).toBeUndefined();
    await expectCode(
      t.mutation(internal.automation.replay, {
        ...args,
        acceptDuplicateRisk: true,
      }),
      "ALREADY_HANDLED",
    );

    // The claim checks run again for the replay.
    await owner.mutation(api.loans.decline, { id: requestId });
    await start(t);
    expect(await claim(t, replayId)).toBe("stop");
    expect((await eventOf(t, replayId)).lastErrorCode).toBe("SUPERSEDED");
  });

  it("creates one replay from parallel calls, with no risk flag if unclaimed", async () => {
    const { t, eventId } = await setup();
    const { createdAt } = await eventOf(t, eventId);
    vi.setSystemTime(createdAt + 72 * HOUR);
    await start(t);
    const args = { eventId, reason: "confirmed_not_sent" } as const;
    const results = await Promise.allSettled([
      t.mutation(internal.automation.replay, args),
      t.mutation(internal.automation.replay, args),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    const replays = await t.run(async (ctx) =>
      (await ctx.db.query("automationEvents").collect()).filter(
        (event) => event.replayOf === eventId,
      ),
    );
    expect(replays).toHaveLength(1);
    expect(replays[0]?.duplicateRiskAccepted).toBeUndefined();
  });

  it("never replays changes from before activation", async () => {
    const { t, eventId } = await rejected();
    const args = {
      eventId,
      reason: "setup_fixed",
      acceptDuplicateRisk: true,
    } as const;
    vi.stubEnv("AUTOMATION_START_AT", "");
    await expectCode(
      t.mutation(internal.automation.replay, args),
      "NO_START_TIME",
    );
    advance(HOUR);
    vi.stubEnv("AUTOMATION_START_AT", "2026-11-28T10:30:00Z");
    await expectCode(
      t.mutation(internal.automation.replay, args),
      "BEFORE_ACTIVATION",
    );
    expect((await eventOf(t, eventId)).acknowledgedAt).toBeUndefined();
  });
});

describe("cleanup", () => {
  it("deletes only finished or handled events after 90 days", async () => {
    const { t, eventId } = await setup();
    const now = Date.now();
    const old = now - RETENTION_MS - 1;
    const recent = now - RETENTION_MS + MINUTE;
    const make = async (fields: Partial<Doc<"automationEvents">>) =>
      (await copies(t, eventId, 1, fields))[0]!;

    const removed = [
      await make({ status: "sent", finishedAt: old }),
      await make({ status: "skipped", finishedAt: old }),
      await make({ status: "failed", finishedAt: old, acknowledgedAt: old }),
    ];
    const kept = [
      eventId, // pending
      await make({ status: "processing", leaseExpiresAt: old }),
      await make({ status: "sent", finishedAt: recent }),
      await make({ status: "sent" }), // missing date
      await make({ status: "failed", finishedAt: old }), // open failure
      await make({
        status: "failed",
        finishedAt: old,
        acknowledgedAt: recent,
      }),
    ];
    expect(await t.mutation(internal.automation.cleanup, {})).toBe(3);
    const left = await t.run(async (ctx) =>
      (await ctx.db.query("automationEvents").collect()).map((e) => e._id),
    );
    expect(left.sort()).toEqual([...kept].sort());
    expect(left).not.toEqual(expect.arrayContaining([removed[0]]));
    // Request history is never cleaned up.
    const history = await t.run((ctx) =>
      ctx.db.query("requestEvents").collect(),
    );
    expect(history).toHaveLength(1);
  });
});

describe("large cleanups", () => {
  it("continue in one follow-up run at a time until done", async () => {
    const { t, eventId } = await setup();
    const old = Date.now() - RETENTION_MS - 1;
    await copies(t, eventId, 51, {
      status: "sent",
      finishedAt: old,
    });
    await copies(t, eventId, 50, {
      status: "failed",
      finishedAt: old,
      acknowledgedAt: old,
    });
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(NOW);
    const { cleanup } = internal.automation;
    expect(await t.mutation(cleanup, {})).toBe(100);
    // Two full groups, but only one follow-up.
    expect(await scheduled(t)).toHaveLength(1);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const jobs = await scheduled(t);
    expect(jobs.map((job) => job.state.kind)).toEqual(["success"]);
    const left = await t.run((ctx) =>
      ctx.db.query("automationEvents").collect(),
    );
    expect(left.map((event) => event._id)).toEqual([eventId]);
  });
});

describe("health", () => {
  const healthy = (t: T) =>
    t.query(internal.automation.healthy, { now: Date.now() });

  it("is false while automation is off", async () => {
    const { t } = await setup();
    expect(await healthy(t)).toBe(true);
    vi.stubEnv("AUTOMATION_ENABLED", "false");
    expect(await healthy(t)).toBe(false);
  });

  it("reports late events and missing due times, not the old backlog", async () => {
    const { t, eventId } = await setup();
    advance(LATE_MS - MINUTE);
    expect(await healthy(t)).toBe(true);
    advance(2 * MINUTE);
    expect(await healthy(t)).toBe(false);

    const old = Date.parse(START) - 1;
    await patch(t, eventId, { createdAt: old, nextAttemptAt: old });
    expect(await healthy(t)).toBe(true);
    await patch(t, eventId, { nextAttemptAt: undefined });
    expect(await healthy(t)).toBe(false);
  });

  it("reports an outage even while the event waits for a later retry", async () => {
    const { t, eventId } = await setup();
    const { createdAt } = await eventOf(t, eventId);
    const later = createdAt + 5 * HOUR;
    await patch(t, eventId, { nextAttemptAt: later, attemptCount: 5 });
    vi.setSystemTime(createdAt + LATE_MS);
    expect(await healthy(t)).toBe(true);
    vi.setSystemTime(createdAt + LATE_MS + 1);
    expect(await healthy(t)).toBe(false);

    await patch(t, eventId, {
      status: "processing",
      nextAttemptAt: undefined,
      leaseExpiresAt: later,
    });
    expect(await healthy(t)).toBe(false);
  });

  it("reports setup errors at once, until they are retried", async () => {
    const { t, eventId } = await setup();
    await start(t);
    await t.mutation(internal.automation.recordDispatchFailures, {
      failures: [{ eventId, attempt: 1, code: "SETUP_ERROR" }],
    });
    expect(await healthy(t)).toBe(false);
    await t.mutation(internal.automation.retrySetupErrors, {});
    expect(await healthy(t)).toBe(true);
  });

  it("reports stuck locks and locks without an end time", async () => {
    const { t, eventId } = await setup();
    await start(t);
    advance(LOCK_MS + STUCK_LOCK_MS - MINUTE);
    expect(await healthy(t)).toBe(true);
    advance(2 * MINUTE);
    expect(await healthy(t)).toBe(false);
    await patch(t, eventId, { leaseExpiresAt: Date.now() + MINUTE });
    expect(await healthy(t)).toBe(true);
    await patch(t, eventId, { leaseExpiresAt: undefined });
    expect(await healthy(t)).toBe(false);
  });

  it("reports failures until an operator deals with them", async () => {
    const { t, eventId } = await setup();
    await start(t);
    await claim(t, eventId);
    await report(t, eventId, "REJECTED");
    expect(await healthy(t)).toBe(false);
    await t.mutation(internal.automation.acknowledge, {
      eventId,
      reason: "no_longer_needed",
    });
    expect(await healthy(t)).toBe(true);
  });
});
