// @vitest-environment edge-runtime
import { createHmac } from "node:crypto";

import { convexTest, type TestConvex } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api, internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import * as sender from "@convex/automationSender";
import crons from "@convex/crons";
import {
  BATCH_SIZE,
  SEND_CONCURRENCY,
  SEND_TIMEOUT_MS,
  WAKE_DELAY_MS,
} from "@convex/lib/automationRules";
import { SIGNATURE_HEADER, signBody } from "@convex/lib/webhookSignature";
import schema from "@convex/schema";

import { member, modules } from "./helpers";

/**
 * The shared wake-up and the sender (Phase 10). `fetch` is always a fake, so no
 * request leaves the test, and every secret and address is fake. The clock
 * and timers are fake and start at 2026-11-28 10:00 UTC.
 */
const NOW = new Date("2026-11-28T10:00:00Z");
const URL_VALUE = "https://n8n.example/webhook/fake-test-webhook-path";
const secret = (name: string) => `fake-test-${name}`.padEnd(40, "x");
const ACCESS = secret("access");
const OUTGOING = secret("outgoing");
const INCOMING = secret("incoming");

const SETTINGS = {
  AUTOMATION_ENABLED: "true",
  AUTOMATION_ENV: "development",
  AUTOMATION_START_AT: "2026-11-28T09:00:00Z",
  N8N_WEBHOOK_URL: URL_VALUE,
  N8N_WEBHOOK_TOKEN: ACCESS,
  LENDLOOP_CONVEX_TO_N8N_HMAC_SECRET: OUTGOING,
  LENDLOOP_N8N_TO_CONVEX_HMAC_SECRET: INCOMING,
  AUTOMATION_HEALTH_TOKEN: secret("health"),
};

/** A short real wait: the tests fake `setTimeout`. */
const realSetTimeout = globalThis.setTimeout;
const realWait = (ms: number) =>
  new Promise((resolve) => realSetTimeout(resolve, ms));

type FetchArgs = Parameters<typeof fetch>;
const fakeFetch = vi.fn<(...args: FetchArgs) => Promise<Response>>();
const answer = (status: number) => new Response(null, { status });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(NOW);
  for (const [name, value] of Object.entries(SETTINGS)) {
    vi.stubEnv(name, value);
  }
  fakeFetch.mockReset();
  fakeFetch.mockImplementation(async () => answer(202));
  vi.stubGlobal("fetch", fakeFetch);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

type T = TestConvex<typeof schema>;

async function setup() {
  const t = convexTest(schema, modules);
  await member(t, "olive");
  const borrower = await member(t, "bruno");
  const listingId = await t.run(async (ctx) => {
    const owner = await ctx.db
      .query("users")
      .withIndex("by_clerkId", (q) => q.eq("clerkId", "user_olive"))
      .unique();
    return ctx.db.insert("listings", {
      ownerId: owner!._id,
      name: "Private Item Name",
      category: "diy",
      condition: "good",
      description: "Aluminium step ladder, three steps.",
      locationLabel: "Patershol, Gent",
      status: "active",
      createdAt: 1,
      updatedAt: 1,
    });
  });
  const requestId = await borrower.mutation(api.borrowRequests.create, {
    listingId,
    startDate: "2026-12-01",
    endDate: "2026-12-04",
    timeZone: "Europe/Brussels",
    message: "Private borrower message",
    idempotencyKey: "sender-00000001",
  });
  const [event] = await events(t);
  return { t, borrower, requestId, eventId: event!._id };
}

const events = (t: T) =>
  t.run((ctx) => ctx.db.query("automationEvents").collect());

const eventOf = async (t: T, id: Id<"automationEvents">) =>
  (await events(t)).find((event) => event._id === id)!;

/** Runs one batch now, with the sender it schedules. */
async function run(t: T) {
  const batch = await t.mutation(internal.automation.processBatch, {});
  // convex-test can date a transaction just after the frozen clock.
  vi.advanceTimersByTime(20);
  await t.finishInProgressScheduledFunctions();
  return batch;
}

/** Scheduled jobs that haven't run yet. */
const waiting = (t: T) =>
  t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).filter(
      (job) => job.state.kind === "pending",
    ),
  );

const wakes = (t: T) =>
  t.run((ctx) => ctx.db.query("automationWake").collect());

async function copies(t: T, id: Id<"automationEvents">, count: number) {
  const { _id, _creationTime, ...event } = await eventOf(t, id);
  await t.run(async (ctx) => {
    for (let i = 0; i < count; i++) {
      await ctx.db.insert("automationEvents", {
        ...event,
        eventKey: `copy:${_id}:${_creationTime}:${i}`,
      });
    }
  });
}

/** What one request contained. */
function sent(call = 0) {
  const [url, init] = fakeFetch.mock.calls[call]!;
  const headers = new Headers(init!.headers);
  const body = new TextDecoder().decode(init!.body as Uint8Array);
  return { url, init: init!, headers, body };
}

describe("when the sender may run", () => {
  it("does nothing unless every setting is valid", async () => {
    const { t, eventId } = await setup();
    const before = await eventOf(t, eventId);
    const handler = (
      sender.run as unknown as {
        _handler: (ctx: unknown, args: object) => Promise<unknown>;
      }
    )._handler;
    const runMutation = vi.fn(async () => 1);
    const batch = { batch: [{ eventId, attempt: 1 }] };
    fakeFetch.mockImplementation(async () => answer(503));
    for (const [name, value] of [
      ...Object.keys(SETTINGS).map((key) => [key, ""] as const),
      ["AUTOMATION_ENV", "production"],
      ["NOTIFICATION_MODE", "live"],
      ["N8N_WEBHOOK_URL", URL_VALUE.replace("/webhook/", "/webhook-test/")],
      ["N8N_WEBHOOK_TOKEN", OUTGOING],
    ] as const) {
      vi.stubEnv(name, value);
      expect(await handler({ runMutation }, batch), name).toBeNull();
      vi.stubEnv("NOTIFICATION_MODE", "mock");
      for (const [key, original] of Object.entries(SETTINGS)) {
        vi.stubEnv(key, original);
      }
    }
    expect(runMutation).not.toHaveBeenCalled();
    expect(fakeFetch).not.toHaveBeenCalled();
    expect(await eventOf(t, eventId)).toEqual(before);

    // With every setting valid, the same handler does call a function.
    await handler({ runMutation }, batch);
    expect(fakeFetch).toHaveBeenCalledTimes(1);
    expect(runMutation).toHaveBeenCalledTimes(1);
  });

  it("sends nothing if requests can't be given a time limit", async () => {
    const { t, eventId } = await setup();
    vi.stubGlobal("AbortController", undefined);
    await run(t);
    expect(fakeFetch).not.toHaveBeenCalled();
    // The lock expires later, and the event is retried.
    expect((await eventOf(t, eventId)).status).toBe("processing");
  });

  it("makes no request when nothing is due", async () => {
    const t = convexTest(schema, modules);
    await run(t);
    expect(fakeFetch).not.toHaveBeenCalled();
  });

  it("is one internal action; crons are only hourly and daily", () => {
    const exported = Object.entries(sender).map(([name, value]) => {
      const fn = value as unknown as Record<string, unknown>;
      return [name, fn.isAction, fn.isInternal, Boolean(fn.isPublic)];
    });
    expect(exported).toEqual([["run", true, true, false]]);

    const jobs = Object.entries(crons.crons)
      .map(([name, job]) => ({ name, target: job.name, when: job.schedule }))
      .filter((job) => job.target.startsWith("automation"));
    expect(jobs).toEqual([
      {
        name: "check notification delivery",
        target: "automation:processBatch",
        when: { type: "hourly", minuteUTC: 23 },
      },
      {
        name: "clean up notification events",
        target: "automation:cleanup",
        when: { type: "daily", hourUTC: 3, minuteUTC: 37 },
      },
    ]);
  });
});

describe("the shared wake-up", () => {
  it("is one job 5 seconds after a change, however many events wait", async () => {
    const { t, borrower, requestId, eventId } = await setup();
    const { createdAt } = await eventOf(t, eventId);
    const [first] = await wakes(t);
    expect(first!.at - createdAt).toBeGreaterThanOrEqual(WAKE_DELAY_MS);
    expect(first!.at - createdAt).toBeLessThan(WAKE_DELAY_MS + 1_000);
    await borrower.mutation(api.borrowRequests.cancel, { id: requestId });
    expect(await events(t)).toHaveLength(2);
    expect(await wakes(t)).toEqual([first]);
    expect(await waiting(t)).toHaveLength(1);

    vi.advanceTimersByTime(WAKE_DELAY_MS + 1_000);
    await t.finishInProgressScheduledFunctions();
    vi.advanceTimersByTime(20);
    await t.finishInProgressScheduledFunctions();
    expect(fakeFetch).toHaveBeenCalledTimes(2);
    // The next one is when the locks expire.
    const [next] = await wakes(t);
    const locks = (await events(t)).map((event) => event.leaseExpiresAt!);
    expect(next!.at).toBe(Math.min(...locks));
    expect(await waiting(t)).toHaveLength(1);
  });

  it("moves earlier for a new event, and stops when nothing is left", async () => {
    const { t, borrower, requestId, eventId } = await setup();
    await run(t);
    vi.advanceTimersByTime(WAKE_DELAY_MS + 1_000);
    await t.finishInProgressScheduledFunctions();
    const [late] = await wakes(t);
    expect(late!.at - Date.now()).toBeGreaterThan(60_000);
    await borrower.mutation(api.borrowRequests.cancel, { id: requestId });
    const [early] = await wakes(t);
    expect(early!.at - Date.now()).toBeLessThan(WAKE_DELAY_MS + 1_000);
    expect(await waiting(t)).toHaveLength(1);

    await t.run(async (ctx) => {
      for (const event of await ctx.db.query("automationEvents").collect()) {
        await ctx.db.patch(event._id, {
          status: "sent",
          nextAttemptAt: undefined,
          leaseExpiresAt: undefined,
        });
      }
    });
    expect((await eventOf(t, eventId)).status).toBe("sent");
    vi.setSystemTime(early!.at + 1_000);
    expect(await run(t)).toEqual([]);
    expect(await wakes(t)).toEqual([]);
  });

  it("recovers by itself when a sender is lost", async () => {
    const { t, eventId } = await setup();
    fakeFetch.mockRejectedValueOnce(new TypeError("network error"));
    await t
      .finishAllScheduledFunctions(() => {
        // Only until the second attempt reaches n8n.
        if (fakeFetch.mock.calls.length < 2) vi.advanceTimersByTime(60_000);
      }, 40)
      .catch(() => {});
    const attempts = fakeFetch.mock.calls.map(
      (_call, index) =>
        (JSON.parse(sent(index).body) as { attempt: number }).attempt,
    );
    expect(attempts.slice(0, 2)).toEqual([1, 2]);
    expect((await eventOf(t, eventId)).attemptCount).toBeGreaterThan(1);
  });

  it("replaces one that never ran", async () => {
    const { t, borrower, requestId } = await setup();
    const [old] = await wakes(t);
    vi.setSystemTime(old!.at + 60_000);
    await borrower.mutation(api.borrowRequests.cancel, { id: requestId });
    const [fresh] = await wakes(t);
    expect(fresh!.jobId).not.toBe(old!.jobId);
    expect(fresh!.at).toBeGreaterThan(Date.now());
    expect(await wakes(t)).toHaveLength(1);
  });

  it("schedules nothing while delivery is off or not fully set up", async () => {
    for (const name of ["AUTOMATION_ENABLED", "N8N_WEBHOOK_URL"] as const) {
      vi.stubEnv(name, "");
      const { t } = await setup();
      expect(await events(t)).toHaveLength(1);
      expect(await wakes(t)).toEqual([]);
      expect(await waiting(t)).toEqual([]);
      vi.stubEnv(name, SETTINGS[name]);
    }
  });
});

describe("a request", () => {
  it("is signed over its exact bytes and has no personal data", async () => {
    const { t, eventId } = await setup();
    await run(t);
    expect(fakeFetch).toHaveBeenCalledTimes(1);
    const { url, init, headers, body } = sent();
    expect(url).toBe(URL_VALUE);
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("manual");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect([...headers.keys()].sort()).toEqual([
      "authorization",
      "content-type",
      SIGNATURE_HEADER.toLowerCase(),
    ]);
    const message = JSON.parse(body) as Record<string, unknown>;
    expect(message).toEqual({
      v: 1,
      environment: "development",
      purpose: "dispatch",
      eventId,
      attempt: 1,
      timestamp: expect.any(Number),
    });
    expect(
      Math.abs((message.timestamp as number) - NOW.getTime()),
    ).toBeLessThan(1_000);
    expect(headers.get(SIGNATURE_HEADER)).toBe(
      createHmac("sha256", OUTGOING).update(body, "utf8").digest("hex"),
    );
  });

  it("uses a 5-minute access token and never sends a secret", async () => {
    const { t } = await setup();
    await run(t);
    const { headers, body } = sent();
    const token = headers.get("Authorization")!.replace(/^Bearer /, "");
    const [header, payload, signature] = token.split(".");
    const decode = (part: string) =>
      JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/"))) as object;
    expect(decode(header!)).toEqual({ alg: "HS256", typ: "JWT" });
    const { exp } = decode(payload!) as { exp: number };
    const { timestamp } = JSON.parse(body) as { timestamp: number };
    expect(exp).toBe(Math.floor(timestamp / 1000) + 300);
    expect(signature).toBe(
      createHmac("sha256", ACCESS)
        .update(`${header}.${payload}`)
        .digest("base64url"),
    );
    const everything = JSON.stringify([...headers.entries(), body]);
    for (const value of [ACCESS, OUTGOING, INCOMING]) {
      expect(everything).not.toContain(value);
    }
  });

  it("is logged nowhere, even when it fails", async () => {
    const logs = (["log", "info", "warn", "error", "debug"] as const).map(
      (method) => vi.spyOn(console, method).mockImplementation(() => {}),
    );
    const { t } = await setup();
    fakeFetch.mockRejectedValue(new Error(`failed: ${URL_VALUE}`));
    await run(t);
    for (const log of logs) expect(log).not.toHaveBeenCalled();
  });
});

describe("answers", () => {
  it("keep the lock when accepted or unclear", async () => {
    for (const reply of [
      async () => answer(202),
      async () => {
        throw new TypeError("network error");
      },
    ]) {
      const { t, eventId } = await setup();
      fakeFetch.mockImplementation(reply);
      await run(t);
      const event = await eventOf(t, eventId);
      expect(event.status).toBe("processing");
      expect(event.lastErrorCode).toBeUndefined();
    }
  });

  it("are recorded when n8n refuses the request", async () => {
    for (const [status, code] of [
      [503, "DISPATCH_FAILED"],
      [429, "DISPATCH_FAILED"],
      [200, "SETUP_ERROR"],
      [302, "SETUP_ERROR"],
      [401, "SETUP_ERROR"],
      [404, "SETUP_ERROR"],
    ] as const) {
      const { t, eventId } = await setup();
      fakeFetch.mockImplementation(async () => answer(status));
      await run(t);
      expect(await eventOf(t, eventId), `${status}`).toMatchObject({
        status: "pending",
        lastErrorCode: code,
      });
    }
  });

  it("can't undo a claim that arrives first", async () => {
    const { t, eventId } = await setup();
    fakeFetch.mockImplementation(async () => {
      const args = { eventId, attempt: 1 };
      expect(await t.mutation(internal.automation.claim, args)).toBe("mock");
      return answer(503);
    });
    await run(t);
    expect(await eventOf(t, eventId)).toMatchObject({
      status: "processing",
      claimedAttempts: [1],
    });
  });

  it("stop waiting after 10 seconds and keep the lock", async () => {
    const { t, eventId } = await setup();
    fakeFetch.mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          const signal = init!.signal!;
          const stop = () => reject(new Error("aborted"));
          if (signal.aborted) stop();
          else signal.addEventListener("abort", stop);
        }),
    );
    const batch = await t.mutation(internal.automation.processBatch, {});
    let done = false;
    const sending = t
      .action(internal.automationSender.run, { batch })
      .then(() => (done = true));
    // Not vi.waitFor: it would also move the fake clock.
    while (fakeFetch.mock.calls.length === 0) await realWait(1);
    await vi.advanceTimersByTimeAsync(SEND_TIMEOUT_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await sending;
    expect((await eventOf(t, eventId)).status).toBe("processing");
  });
});

describe("batches", () => {
  it("send at most 10 events, 5 at a time, with one job per batch", async () => {
    const { t, eventId } = await setup();
    await copies(t, eventId, BATCH_SIZE + 4);
    let active = 0;
    let most = 0;
    fakeFetch.mockImplementation(async () => {
      active++;
      most = Math.max(most, active);
      await realWait(20);
      active--;
      return answer(202);
    });
    await run(t);
    expect(fakeFetch).toHaveBeenCalledTimes(BATCH_SIZE);
    expect(most).toBe(SEND_CONCURRENCY);
    const ids = fakeFetch.mock.calls.map(
      (_call, index) =>
        (JSON.parse(sent(index).body) as { eventId: string }).eventId,
    );
    expect(new Set(ids).size).toBe(BATCH_SIZE);
    const jobs = await t.run((ctx) =>
      ctx.db.system.query("_scheduled_functions").collect(),
    );
    const senders = jobs.filter((job) => job.name.includes("Sender"));
    expect(senders).toHaveLength(1);
    expect(await waiting(t)).toHaveLength(1); // the shared wake-up
  });

  it("record every refusal in one mutation, and recover if it's lost", async () => {
    const handler = (
      sender.run as unknown as {
        _handler: (ctx: unknown, args: object) => Promise<unknown>;
      }
    )._handler;
    const batch = Array.from({ length: BATCH_SIZE }, (_item, i) => ({
      eventId: `event${i}`,
      attempt: 1,
    }));
    const runMutation = vi
      .fn<(fn: unknown, args: object) => Promise<unknown>>()
      .mockRejectedValueOnce(new Error("lost"));
    fakeFetch.mockImplementation(async () => answer(503));
    await expect(handler({ runMutation }, { batch })).rejects.toThrow("lost");
    expect(runMutation).toHaveBeenCalledTimes(1);
    const { failures } = runMutation.mock.calls[0]![1] as {
      failures: { eventId: string }[];
    };
    expect(failures.map((f) => f.eventId).sort()).toEqual(
      batch.map((b) => b.eventId).sort(),
    );
  });

  it("don't affect normal requests while n8n is down", async () => {
    const { t, borrower, requestId } = await setup();
    fakeFetch.mockRejectedValue(new TypeError("network error"));
    await run(t);
    await borrower.mutation(api.borrowRequests.cancel, { id: requestId });
    const request = await t.run((ctx) => ctx.db.get(requestId));
    expect(request?.status).toBe("cancelled");
    expect((await events(t)).map((event) => event.kind)).toEqual([
      "request_created",
      "cancelled_by_borrower",
    ]);
  });
});

describe("a whole mock delivery", () => {
  it("goes from request to claim to result, without any email", async () => {
    const { t, eventId } = await setup();
    const call = async (purpose: "claim" | "result", extra: object) => {
      const body = new TextEncoder().encode(
        JSON.stringify({
          v: 1,
          environment: "development",
          purpose,
          eventId,
          attempt: 1,
          timestamp: Date.now(),
          ...extra,
        }),
      );
      const response = await t.fetch(`/automation/${purpose}`, {
        method: "POST",
        headers: { [SIGNATURE_HEADER]: await signBody(INCOMING, body) },
        body,
      });
      return (await response.json()) as object;
    };

    await run(t);
    expect(await call("claim", {})).toEqual({ result: "mock" });
    expect(await call("result", { outcome: "SENT" })).toEqual({
      result: "recorded",
    });
    expect(await eventOf(t, eventId)).toMatchObject({
      status: "sent",
      deliveryMode: "mock",
      attemptCount: 1,
    });
    await run(t);
    // The only request was the one to the fake n8n.
    expect(fakeFetch.mock.calls.map(([url]) => url)).toEqual([URL_VALUE]);
  });
});
