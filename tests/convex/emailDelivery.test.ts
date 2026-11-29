// @vitest-environment edge-runtime
import { createHmac } from "node:crypto";

import { convexTest, type TestConvex } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api, internal } from "@convex/_generated/api";
import type { Doc, Id } from "@convex/_generated/dataModel";
import * as delivery from "@convex/emailDelivery";
import * as emailTest from "@convex/emailTest";
import {
  EMAIL_DAILY_LIMIT,
  EMAIL_RECIPIENT_LIMIT,
  LOCK_MS,
} from "@convex/lib/automationRules";
import { SIGNATURE_HEADER, signBody } from "@convex/lib/webhookSignature";
import schema from "@convex/schema";

import { member, modules } from "./helpers";

/**
 * Real email (Phase 10). Clerk and Resend are always fakes, so nothing
 * leaves the test, and every key and address is fake. The n8n settings are
 * missing: real email never uses n8n. Timers are fake, so
 * scheduled jobs only run when a test says so. The clock starts at 2026-11-28 10:00
 * UTC.
 */
const NOW = new Date("2026-11-28T10:00:00Z");
const OWNER_EMAIL = "olive@example.com";
const INCOMING = "fake-test-incoming".padEnd(40, "x");
const HEALTH = "fake-test-health".padEnd(40, "x");
const HASH_SECRET = "fake-test-hash".padEnd(40, "x");
const WEBHOOK_KEY = "fake-test-webhook-key-0123456789";
const MESSAGE_ID = "11111111-2222-3333-4444-555555555555";
const HOUR = 3_600_000;

const SETTINGS = {
  AUTOMATION_ENABLED: "true",
  AUTOMATION_ENV: "development",
  NOTIFICATION_MODE: "resend",
  AUTOMATION_START_AT: "2026-11-28T08:00:00Z",
  EMAIL_START_AT: "2026-11-28T09:00:00Z",
  APP_PUBLIC_URL: "https://lendloop.example",
  RESEND_API_KEY: "re_fake_test_key",
  RESEND_WEBHOOK_SECRET: `whsec_${btoa(WEBHOOK_KEY)}`,
  EMAIL_TEST_RECIPIENTS: OWNER_EMAIL,
  EMAIL_HASH_SECRET: HASH_SECRET,
  CLERK_SECRET_KEY: "sk_test_faketestkey",
  LENDLOOP_N8N_TO_CONVEX_HMAC_SECRET: INCOMING,
  AUTOMATION_HEALTH_TOKEN: HEALTH,
};

type T = TestConvex<typeof schema>;
type EventId = Id<"automationEvents">;
type Reply = () => Response | Promise<Response>;

const json = (status: number, body: object) =>
  new Response(JSON.stringify(body), { status });

function clerkUser(
  email = OWNER_EMAIL,
  status = "verified",
  extra: object = {},
) {
  return {
    id: "user_olive",
    banned: false,
    locked: false,
    primary_email_address_id: "idn_1",
    email_addresses: [
      {
        id: "idn_0",
        email_address: "old@example.com",
        verification: { status: "verified" },
      },
      { id: "idn_1", email_address: email, verification: { status } },
    ],
    ...extra,
  };
}

let clerk: Reply;
let resend: Reply;
const fakeFetch = vi.fn<typeof fetch>(async (url) =>
  String(url).startsWith("https://api.clerk.com/v1/users/")
    ? clerk()
    : resend(),
);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(NOW);
  for (const [name, value] of Object.entries(SETTINGS)) {
    vi.stubEnv(name, value);
  }
  clerk = () => json(200, clerkUser());
  resend = () => json(200, { id: MESSAGE_ID });
  fakeFetch.mockClear();
  vi.stubGlobal("fetch", fakeFetch);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

/** One "new request" event for olive, with its first attempt started. */
async function setup() {
  const t = convexTest(schema, modules);
  const owner = await member(t, "olive");
  const borrower = await member(t, "bruno");
  const listingId = await t.run(async (ctx) => {
    const user = await ctx.db
      .query("users")
      .withIndex("by_clerkId", (q) => q.eq("clerkId", "user_olive"))
      .unique();
    return ctx.db.insert("listings", {
      ownerId: user!._id,
      name: "Step Ladder",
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
    idempotencyKey: "email-00000001",
  });
  const [started] = await start(t);
  return { t, owner, listingId, requestId, eventId: started!.eventId };
}

const start = (t: T) => t.mutation(internal.automation.processBatch, {});

async function eventOf(t: T, id: EventId): Promise<Doc<"automationEvents">> {
  return (await t.run((ctx) => ctx.db.get(id)))!;
}

const payloads = (t: T) =>
  t.run((ctx) => ctx.db.query("automationPayloads").collect());

/** A signed request from n8n. */
async function fromN8n(
  t: T,
  purpose: "claim" | "result",
  eventId: string,
  attempt = 1,
) {
  const body = new TextEncoder().encode(
    JSON.stringify({
      v: 1,
      environment: "development",
      purpose,
      eventId,
      attempt,
      timestamp: Date.now(),
      ...(purpose === "result" ? { outcome: "SENT" } : {}),
    }),
  );
  const response = await t.fetch(`/automation/${purpose}`, {
    method: "POST",
    headers: { [SIGNATURE_HEADER]: await signBody(INCOMING, body) },
    body,
  });
  return {
    status: response.status,
    body: (await response.json()) as Record<string, unknown>,
  };
}
/** What the scheduled sender does for one locked event. */
const send = (t: T, eventId: EventId, attempt = 1) =>
  t.action(internal.emailDelivery.sendBatch, { batch: [{ eventId, attempt }] });

/** Moves to the retry time, starts the attempt and sends it. */
async function retry(t: T, id: EventId) {
  vi.setSystemTime((await eventOf(t, id)).nextAttemptAt!);
  const [started] = await start(t);
  return send(t, id, started!.attempt);
}

/** Every request made to Resend. */
const emails = () =>
  fakeFetch.mock.calls
    .filter(([url]) => url === "https://api.resend.com/emails")
    .map(([, init]) => ({
      headers: new Headers(init!.headers),
      raw: init!.body as string,
      body: JSON.parse(init!.body as string) as Record<string, unknown>,
      init: init!,
    }));

/** Copies of an event that were already claimed as real email. */
async function claimedCopies(
  t: T,
  id: EventId,
  count: number,
  recipientUserId?: Id<"users">,
) {
  const { _id, _creationTime, ...event } = await eventOf(t, id);
  await t.run(async (ctx) => {
    for (let i = 0; i < count; i++) {
      await ctx.db.insert("automationEvents", {
        ...event,
        ...(recipientUserId ? { recipientUserId } : {}),
        eventKey: `copy:${_id}:${_creationTime}:${i}`,
        status: "sent",
        leaseExpiresAt: undefined,
        deliveryMode: "resend",
        firstClaimedAt: Date.now() - HOUR,
      });
    }
  });
}

describe("access", () => {
  it("keeps every email function internal", () => {
    for (const [module, names] of [
      [
        delivery,
        [
          "begin",
          "finish",
          "prepare",
          "recordDelivery",
          "removeSuppression",
          "sendBatch",
        ],
      ],
      [emailTest, ["sendSamples", "unsuppress"]],
    ] as const) {
      const functions = Object.entries(module)
        .map(([name, value]) => ({
          name,
          fn: value as unknown as Record<string, unknown>,
        }))
        .filter(({ fn }) => fn.isMutation || fn.isQuery || fn.isAction);
      expect(functions.map(({ name }) => name).sort()).toEqual(names);
      for (const { fn } of functions) {
        expect(fn.isInternal).toBe(true);
        expect(fn.isPublic).toBeFalsy();
      }
    }
  });
});

describe("a real email", () => {
  it("goes to the current verified address, frozen before sending", async () => {
    const { t, eventId } = await setup();
    await send(t, eventId);
    expect(fakeFetch.mock.calls[0]![0]).toBe(
      "https://api.clerk.com/v1/users/user_olive",
    );
    const [email] = emails();
    expect(emails()).toHaveLength(1);
    expect(email!.init.redirect).toBe("manual");
    expect(email!.headers.get("Idempotency-Key")).toBe(
      `lendloop-event-${eventId}`,
    );
    expect(email!.body).toMatchObject({
      from: "LendLoop <onboarding@resend.dev>",
      to: [OWNER_EMAIL],
      subject: "New request: Step Ladder",
      tags: [
        { name: "app", value: "lendloop" },
        { name: "environment", value: "development" },
        { name: "event_id", value: eventId },
      ],
    });
    expect(email!.raw).not.toMatch(/Private|Patershol|Tester|bruno/);

    const event = await eventOf(t, eventId);
    expect(event).toMatchObject({
      status: "sent",
      deliveryMode: "resend",
      providerMessageId: MESSAGE_ID,
      claimedAttempts: [1],
    });
    expect(await payloads(t)).toEqual([]);
    expect(JSON.stringify(event)).not.toContain("@");
  });

  it("is sent once, even when the sender runs several times", async () => {
    const { t, eventId } = await setup();
    await Promise.all([send(t, eventId), send(t, eventId), send(t, eventId)]);
    await send(t, eventId);
    expect(emails()).toHaveLength(1);
  });

  it("is sent by Convex after a change, and n8n is never contacted", async () => {
    vi.stubEnv(
      "N8N_WEBHOOK_URL",
      "https://n8n.example/webhook/fake-path-000000",
    );
    vi.stubEnv("N8N_WEBHOOK_TOKEN", "fake-test-access".padEnd(40, "x"));
    vi.stubEnv(
      "LENDLOOP_CONVEX_TO_N8N_HMAC_SECRET",
      "fake-test-outgoing".padEnd(40, "x"),
    );
    const { t, eventId } = await setup();
    vi.advanceTimersByTime(20);
    await t.finishInProgressScheduledFunctions();
    expect((await eventOf(t, eventId)).status).toBe("sent");
    expect(emails()).toHaveLength(1);
    const hosts = fakeFetch.mock.calls.map(
      ([url]) => new URL(String(url)).host,
    );
    expect(hosts).toEqual(["api.clerk.com", "api.resend.com"]);
  });

  it("ignores n8n's claims and results", async () => {
    const { t, eventId } = await setup();
    const before = await eventOf(t, eventId);
    expect((await fromN8n(t, "claim", eventId)).status).toBe(409);
    expect(await eventOf(t, eventId)).toEqual(before);
    expect(fakeFetch).not.toHaveBeenCalled();
    resend = () => json(500, { name: "application_error" });
    await send(t, eventId);
    const unclear = await eventOf(t, eventId);
    expect((await fromN8n(t, "result", eventId)).status).toBe(409);
    expect(await eventOf(t, eventId)).toEqual(unclear);
  });

  it("doesn't stop the rest of a batch when one fails unexpectedly", async () => {
    const { eventId } = await setup();
    const handler = (
      delivery.sendBatch as unknown as {
        _handler: (ctx: unknown, args: object) => Promise<unknown>;
      }
    )._handler;
    const runMutation = vi.fn().mockRejectedValueOnce(new Error("lost"));
    runMutation.mockResolvedValue("refused");
    const batch = [1, 2, 3].map((attempt) => ({ eventId, attempt }));
    expect(await handler({ runMutation }, { batch })).toBeNull();
    expect(runMutation).toHaveBeenCalledTimes(3);
  });

  it("is logged nowhere, even when everything fails", async () => {
    const logs = (["log", "info", "warn", "error", "debug"] as const).map(
      (method) => vi.spyOn(console, method).mockImplementation(() => {}),
    );
    const { t, eventId } = await setup();
    resend = () => {
      throw new Error(`failed for ${OWNER_EMAIL}`);
    };
    await send(t, eventId);
    clerk = () => {
      throw new Error(`failed for ${OWNER_EMAIL}`);
    };
    await retry(t, eventId);
    for (const log of logs) expect(log).not.toHaveBeenCalled();
  });
});

describe("who can be emailed", () => {
  it("skips missing, unverified, unlisted and banned accounts", async () => {
    for (const [reply, code] of [
      [() => json(200, clerkUser(OWNER_EMAIL, "unverified")), "NO_EMAIL"],
      [() => json(200, clerkUser(OWNER_EMAIL, "expired")), "NO_EMAIL"],
      [() => json(200, clerkUser("not an email")), "NO_EMAIL"],
      [() => json(200, clerkUser("a@example.com\r\nBcc: b@x.com")), "NO_EMAIL"],
      [
        () =>
          json(
            200,
            clerkUser(OWNER_EMAIL, "verified", {
              primary_email_address_id: null,
            }),
          ),
        "NO_EMAIL",
      ],
      [() => json(200, clerkUser("someone@example.com")), "NOT_ALLOWED"],
      [() => json(200, clerkUser(`x${OWNER_EMAIL}`)), "NOT_ALLOWED"],
      [
        () => json(200, clerkUser(OWNER_EMAIL, "verified", { banned: true })),
        "RECIPIENT_DISABLED",
      ],
      [() => json(404, {}), "RECIPIENT_MISSING"],
    ] as [Reply, string][]) {
      const { t, eventId } = await setup();
      clerk = reply;
      await send(t, eventId);
      expect(await eventOf(t, eventId)).toMatchObject({
        status: "skipped",
        lastErrorCode: code,
      });
      expect(await payloads(t)).toEqual([]);
    }
    expect(emails()).toEqual([]);
  });

  it("retries when Clerk can't answer, without using up a claim", async () => {
    for (const [reply, code] of [
      [() => json(500, {}), "LOOKUP_FAILED"],
      [() => json(429, {}), "LOOKUP_FAILED"],
      [
        () => json(200, clerkUser(OWNER_EMAIL, "verified", { id: "user_x" })),
        "LOOKUP_FAILED",
      ],
      [() => Promise.reject(new Error("network")), "LOOKUP_FAILED"],
      [() => json(401, {}), "SETUP_ERROR"],
    ] as [Reply, string][]) {
      const { t, eventId } = await setup();
      clerk = reply;
      await send(t, eventId);
      const event = await eventOf(t, eventId);
      expect(event).toMatchObject({ status: "pending", lastErrorCode: code });
      expect(event.firstClaimedAt).toBeUndefined();
      clerk = () => json(200, clerkUser());
      await retry(t, eventId);
      expect((await eventOf(t, eventId)).status).toBe("sent");
    }
  });

  it("emails every step of a quick loan, except what the recipient did", async () => {
    vi.stubEnv("EMAIL_AUDIENCE", "members");
    vi.stubEnv("EMAIL_FROM", "LendLoop <hello@mail.lendloop.be>");
    const { t, owner, requestId, eventId } = await setup();
    await send(t, eventId);
    // Within a second: approved, then ready, before anything is sent.
    await owner.mutation(api.loans.approve, { id: requestId });
    await owner.mutation(api.loans.markReady, { id: requestId });
    clerk = () =>
      json(
        200,
        clerkUser("bruno@member-mail.dev", "verified", { id: "user_bruno" }),
      );
    vi.setSystemTime(Date.now() + 2_000);
    const batch = await start(t);
    expect(batch).toHaveLength(2);
    await t.action(internal.emailDelivery.sendBatch, { batch });
    expect(emails().map((email) => email.body.subject)).toEqual([
      "Request approved: Step Ladder",
      "Ready for pickup: Step Ladder",
    ]);
  });

  it("skips old news after an outage, but not the latest step", async () => {
    vi.stubEnv("EMAIL_AUDIENCE", "members");
    vi.stubEnv("EMAIL_FROM", "LendLoop <hello@mail.lendloop.be>");
    const { t, owner, requestId, eventId } = await setup();
    await send(t, eventId);
    await owner.mutation(api.loans.approve, { id: requestId });
    await owner.mutation(api.loans.markReady, { id: requestId });
    clerk = () =>
      json(
        200,
        clerkUser("bruno@member-mail.dev", "verified", { id: "user_bruno" }),
      );
    vi.setSystemTime(Date.now() + 11 * 60_000);
    const batch = await start(t);
    await t.action(internal.emailDelivery.sendBatch, { batch });
    expect(emails().map((email) => email.body.subject)).toEqual([
      "Ready for pickup: Step Ladder",
    ]);
  });

  it("notices changes made while Clerk is being asked", async () => {
    const { t, owner, requestId, eventId } = await setup();
    clerk = async () => {
      await owner.mutation(api.loans.decline, { id: requestId });
      return json(200, clerkUser());
    };
    await send(t, eventId);
    expect((await eventOf(t, eventId)).lastErrorCode).toBe("SUPERSEDED");
    expect(emails()).toEqual([]);
  });

  it("limits emails per person and per day", async () => {
    const person = await setup();
    await claimedCopies(person.t, person.eventId, EMAIL_RECIPIENT_LIMIT);
    await send(person.t, person.eventId);
    expect(await eventOf(person.t, person.eventId)).toMatchObject({
      status: "skipped",
      lastErrorCode: "RECIPIENT_LIMIT",
    });

    const day = await setup();
    const other = await day.t.run(async (ctx) =>
      ctx.db
        .query("users")
        .withIndex("by_clerkId", (q) => q.eq("clerkId", "user_bruno"))
        .unique(),
    );
    await claimedCopies(day.t, day.eventId, EMAIL_DAILY_LIMIT, other!._id);
    await send(day.t, day.eventId);
    expect(await eventOf(day.t, day.eventId)).toMatchObject({
      status: "pending",
      lastErrorCode: "DAILY_LIMIT",
    });
    expect(emails()).toEqual([]);
    // A day later, there's room again.
    vi.setSystemTime(Date.now() + 24 * HOUR);
    const [started] = await start(day.t);
    await send(day.t, day.eventId, started!.attempt);
    expect(emails()).toHaveLength(1);
  });
});

describe("emailing members", () => {
  beforeEach(() => {
    vi.stubEnv("EMAIL_AUDIENCE", "members");
    vi.stubEnv("EMAIL_TEST_RECIPIENTS", "");
    vi.stubEnv("EMAIL_FROM", "LendLoop <hello@mail.lendloop.be>");
  });

  it("reaches any verified member, from our own domain", async () => {
    const { t, eventId } = await setup();
    clerk = () => json(200, clerkUser("Olive@Member-Mail.dev"));
    await send(t, eventId);
    expect(emails()[0]!.body).toMatchObject({
      from: "LendLoop <hello@mail.lendloop.be>",
      to: ["olive@member-mail.dev"],
    });
  });

  it("never reaches test, reserved, unverified or disabled accounts", async () => {
    for (const address of [
      "olive+clerk_test@member-mail.dev",
      OWNER_EMAIL,
      "a@mail.example.org",
      "a@lendloop.test",
      "bounced@resend.dev",
    ]) {
      const { t, eventId } = await setup();
      clerk = () => json(200, clerkUser(address));
      await send(t, eventId);
      expect(await eventOf(t, eventId), address).toMatchObject({
        status: "skipped",
        lastErrorCode: "NOT_ALLOWED",
      });
    }
    const unverified = await setup();
    clerk = () => json(200, clerkUser("olive@member-mail.dev", "unverified"));
    await send(unverified.t, unverified.eventId);
    expect(
      (await eventOf(unverified.t, unverified.eventId)).lastErrorCode,
    ).toBe("NO_EMAIL");
    const disabled = await setup();
    clerk = () => json(200, clerkUser("olive@member-mail.dev"));
    await disabled.t.run(async (ctx) => {
      const { recipientUserId } = (await ctx.db.get(disabled.eventId))!;
      await ctx.db.patch(recipientUserId, { disabledAt: 1 });
    });
    await send(disabled.t, disabled.eventId);
    expect((await eventOf(disabled.t, disabled.eventId)).lastErrorCode).toBe(
      "RECIPIENT_DISABLED",
    );
    expect(emails()).toEqual([]);
  });
});

describe("unclear and failed sends", () => {
  it("retry with exactly the same request and key", async () => {
    const { t, eventId, listingId } = await setup();
    resend = () => Promise.reject(new TypeError("network error"));
    await send(t, eventId);
    expect(await eventOf(t, eventId)).toMatchObject({
      status: "pending",
      lastErrorCode: "UNKNOWN",
      mayHaveSent: true,
    });
    // None of these changes may change the retried request.
    await t.run((ctx) => ctx.db.patch(listingId, { name: "Renamed" }));
    vi.stubEnv("EMAIL_FROM", "Other <other@example.com>");
    vi.stubEnv("APP_PUBLIC_URL", "https://other.example");
    resend = () => json(200, { id: MESSAGE_ID });
    await retry(t, eventId);
    const [first, second] = emails();
    expect(second!.raw).toBe(first!.raw);
    expect(second!.headers.get("Idempotency-Key")).toBe(
      first!.headers.get("Idempotency-Key"),
    );
    expect((await eventOf(t, eventId)).status).toBe("sent");
  });

  it("stop after 23 hours as UNCERTAIN, before Resend forgets the key", async () => {
    const { t, eventId } = await setup();
    resend = () => json(503, { name: "service_unavailable" });
    await send(t, eventId);
    const { firstClaimedAt } = await eventOf(t, eventId);
    vi.setSystemTime(firstClaimedAt! + 23 * HOUR);
    expect(await start(t)).toEqual([]);
    expect(await eventOf(t, eventId)).toMatchObject({
      status: "failed",
      lastErrorCode: "UNCERTAIN",
    });
    expect(emails()).toHaveLength(1);
    expect(await payloads(t)).toEqual([]);
  });

  it("count as a possible send if Convex stops after the claim", async () => {
    const { t, eventId } = await setup();
    const lookup = { email: OWNER_EMAIL, addressHash: "a".repeat(64) };
    const args = { eventId, attempt: 1 };
    const message = await t.mutation(internal.emailDelivery.begin, {
      ...args,
      lookup,
    });
    expect(message).toMatchObject({ to: OWNER_EMAIL });
    // Nothing was reported, so the lock expires.
    vi.setSystemTime(Date.now() + LOCK_MS + 60_000);
    await start(t);
    expect(await eventOf(t, eventId)).toMatchObject({
      lastErrorCode: "LOCK_EXPIRED",
      mayHaveSent: true,
    });
    // A late answer still settles it.
    await t.mutation(internal.emailDelivery.finish, {
      ...args,
      result: { outcome: "SENT", providerMessageId: MESSAGE_ID },
    });
    expect((await eventOf(t, eventId)).status).toBe("sent");
  });

  it("follow what each Resend answer means", async () => {
    for (const [status, name, expected] of [
      [422, "missing_required_field", ["failed", "REJECTED", undefined]],
      [401, "restricted_api_key", ["pending", "SETUP_ERROR", undefined]],
      [403, "validation_error", ["pending", "SETUP_ERROR", undefined]],
      [429, "rate_limit_exceeded", ["pending", "TEMPORARY", undefined]],
      [429, "daily_quota_exceeded", ["pending", "PROVIDER_LIMIT", undefined]],
      [409, "concurrent_idempotent_requests", ["pending", "UNKNOWN", true]],
      [409, "invalid_idempotent_request", ["failed", "UNCERTAIN", undefined]],
      [500, "application_error", ["pending", "UNKNOWN", true]],
      [302, "", ["pending", "UNKNOWN", true]],
    ] as const) {
      const { t, eventId } = await setup();
      resend = () => json(status, { name });
      await send(t, eventId);
      const event = await eventOf(t, eventId);
      expect([event.status, event.lastErrorCode], name).toEqual(
        expected.slice(0, 2),
      );
      if (expected[2]) expect(event.mayHaveSent).toBe(true);
    }
  });

  it("never go to a new address, or switch to mock", async () => {
    for (const [change, code] of [
      [
        () => {
          vi.stubEnv("EMAIL_TEST_RECIPIENTS", `${OWNER_EMAIL},new@example.com`);
          clerk = () => json(200, clerkUser("new@example.com"));
        },
        "RECIPIENT_CHANGED",
      ],
      [() => vi.stubEnv("NOTIFICATION_MODE", "mock"), "MODE_CHANGED"],
    ] as const) {
      for (const [status, expected] of [
        [429, code],
        [500, "UNCERTAIN"],
      ] as const) {
        clerk = () => json(200, clerkUser());
        resend = () => json(status, { name: "rate_limit_exceeded" });
        const { t, eventId } = await setup();
        await send(t, eventId);
        const before = emails().length;
        change();
        if (code === "MODE_CHANGED") {
          // In mock mode, n8n's claim ends it.
          vi.setSystemTime((await eventOf(t, eventId)).nextAttemptAt!);
          const [started] = await start(t);
          await fromN8n(t, "claim", eventId, started!.attempt);
        } else {
          await retry(t, eventId);
        }
        expect(await eventOf(t, eventId)).toMatchObject({
          status: "failed",
          lastErrorCode: expected,
        });
        expect(emails()).toHaveLength(before);
        vi.stubEnv("NOTIFICATION_MODE", "resend");
        vi.stubEnv("EMAIL_TEST_RECIPIENTS", OWNER_EMAIL);
      }
    }
  });

  it("never email events from before real email was turned on", async () => {
    const { t, eventId } = await setup();
    const { createdAt } = await eventOf(t, eventId);
    vi.setSystemTime(createdAt + 60_000);
    vi.stubEnv("EMAIL_START_AT", "2026-11-28T10:00:30Z");
    await send(t, eventId);
    expect(await eventOf(t, eventId)).toMatchObject({
      status: "skipped",
      lastErrorCode: "BEFORE_ACTIVATION",
    });
    expect(emails()).toEqual([]);
  });

  it("need every setting, without falling back to mock", async () => {
    for (const name of [
      "EMAIL_START_AT",
      "APP_PUBLIC_URL",
      "RESEND_API_KEY",
      "RESEND_WEBHOOK_SECRET",
      "EMAIL_TEST_RECIPIENTS",
      "EMAIL_HASH_SECRET",
      "CLERK_SECRET_KEY",
    ] as const) {
      const { t, eventId } = await setup();
      const before = await eventOf(t, eventId);
      vi.stubEnv(name, "");
      await send(t, eventId);
      expect(await eventOf(t, eventId), name).toEqual(before);
      vi.stubEnv(name, SETTINGS[name]);
    }
    expect(fakeFetch).not.toHaveBeenCalled();
  });
});

describe("delivery updates from Resend", () => {
  let updateId = 0;

  async function post(t: T, value: object | string, options = {}) {
    const { key, age, id } = {
      key: WEBHOOK_KEY,
      age: 0,
      id: `msg_${++updateId}`,
      ...options,
    };
    const body = typeof value === "string" ? value : JSON.stringify(value);
    const timestamp = `${Math.floor(Date.now() / 1000) - age}`;
    const signature = createHmac("sha256", key)
      .update(`${id}.${timestamp}.${body}`)
      .digest("base64");
    const response = await t.fetch("/resend/webhook", {
      method: "POST",
      headers: {
        "svix-id": id,
        "svix-timestamp": timestamp,
        "svix-signature": `v1,AAAA v1,${signature}`,
      },
      body,
    });
    return response.status;
  }

  function update(
    type: string,
    eventId: string,
    data: object = {},
    tags: object = {},
  ) {
    return {
      type: `email.${type}`,
      created_at: NOW.toISOString(),
      data: {
        email_id: MESSAGE_ID,
        from: "LendLoop <onboarding@resend.dev>",
        to: [OWNER_EMAIL],
        subject: "New request: Step Ladder",
        tags: {
          app: "lendloop",
          environment: "development",
          event_id: eventId,
          ...tags,
        },
        ...data,
      },
    };
  }

  const suppressions = (t: T) =>
    t.run((ctx) => ctx.db.query("emailSuppressions").collect());

  const healthStatus = async (t: T) =>
    (
      await t.fetch("/automation/health", {
        headers: { Authorization: `Bearer ${HEALTH}` },
      })
    ).status;

  it("only move forward, whatever their order", async () => {
    const { t, eventId } = await setup();
    await send(t, eventId);
    for (const [type, expected] of [
      ["delivered", "delivered"],
      ["sent", "delivered"],
      ["delivery_delayed", "delivered"],
      ["opened", "delivered"],
      ["complained", "complained"],
      ["delivered", "complained"],
    ] as const) {
      expect(await post(t, update(type, eventId))).toBe(200);
      expect((await eventOf(t, eventId)).deliveryStatus).toBe(expected);
    }
  });

  it("refuse bad signatures, old timestamps and large bodies", async () => {
    const { t, eventId } = await setup();
    await send(t, eventId);
    const before = await eventOf(t, eventId);
    const value = update("bounced", eventId, { bounce: { type: "Permanent" } });
    expect(await post(t, value, { key: "wrong" })).toBe(401);
    expect(await post(t, value, { age: 301 })).toBe(401);
    expect(await post(t, value, { age: -301 })).toBe(401);
    expect(await post(t, value, { id: "bad id" })).toBe(401);
    expect(await post(t, "x".repeat(65 * 1024))).toBe(413);
    expect(await post(t, "not json")).toBe(400);
    const unsigned = await t.fetch("/resend/webhook", {
      method: "POST",
      body: JSON.stringify(value),
    });
    expect(unsigned.status).toBe(401);
    vi.stubEnv("RESEND_WEBHOOK_SECRET", "");
    expect(await post(t, value)).toBe(404);
    expect(await eventOf(t, eventId)).toEqual(before);
    expect(await suppressions(t)).toEqual([]);
  });

  it("ignore other apps, environments, messages and mock events", async () => {
    const { t, eventId } = await setup();
    await send(t, eventId);
    const before = await eventOf(t, eventId);
    for (const value of [
      update("complained", eventId, {}, { environment: "production" }),
      update("complained", eventId, {}, { app: "other" }),
      update("complained", eventId, { tags: undefined }),
      update("toString", eventId),
      "[]",
      "null",
    ]) {
      expect(await post(t, value)).toBe(200);
    }
    expect(await suppressions(t)).toEqual([]);
    const other = { email_id: "another-message" };
    expect(await post(t, update("delivered", eventId, other))).toBe(200);
    expect(await post(t, update("delivered", "nonsense"))).toBe(200);
    expect(await eventOf(t, eventId)).toEqual(before);

    vi.stubEnv("NOTIFICATION_MODE", "mock");
    const mock = await setup();
    await fromN8n(mock.t, "claim", mock.eventId);
    await post(mock.t, update("delivered", mock.eventId));
    expect((await eventOf(mock.t, mock.eventId)).status).toBe("processing");
  });

  it("settle an unclear send, so it isn't sent again", async () => {
    for (const handled of [false, true]) {
      const { t, eventId } = await setup();
      resend = () => json(500, {});
      await send(t, eventId);
      const { firstClaimedAt } = await eventOf(t, eventId);
      vi.setSystemTime(firstClaimedAt! + 23 * HOUR);
      await start(t);
      if (handled) {
        await t.mutation(internal.automation.acknowledge, {
          eventId,
          reason: "confirmed_sent",
        });
      }
      await post(t, update("delivered", eventId));
      expect(await eventOf(t, eventId)).toMatchObject({
        status: handled ? "failed" : "sent",
        providerMessageId: MESSAGE_ID,
        deliveryStatus: "delivered",
      });
    }
  });

  it("suppress bad addresses as a hash, but not temporary bounces", async () => {
    for (const [type, data, reason] of [
      ["bounced", { bounce: { type: "Permanent" } }, "bounced"],
      ["bounced", { bounce: { type: "Transient" } }, null],
      ["bounced", {}, null],
      ["delivery_delayed", {}, null],
      ["failed", {}, null],
      ["complained", {}, "complained"],
      ["suppressed", {}, "suppressed"],
      ["complained", { to: [OWNER_EMAIL, "b@example.com"] }, null],
    ] as const) {
      const { t, eventId } = await setup();
      await send(t, eventId);
      const value = update(type, eventId, data);
      await post(t, value);
      await post(t, value);
      const rows = await suppressions(t);
      expect(rows.map((row) => row.reason)).toEqual(reason ? [reason] : []);
      expect(JSON.stringify(rows)).not.toContain("@");
    }
  });

  it("stop later emails until an operator allows the address again", async () => {
    const { t, eventId, owner, requestId } = await setup();
    await send(t, eventId);
    await post(t, update("complained", eventId));
    const { _id, _creationTime, ...event } = await eventOf(t, eventId);
    const again = () =>
      t.run((ctx) =>
        ctx.db.insert("automationEvents", {
          ...event,
          eventKey: `again:${_id}:${_creationTime}:${++updateId}`,
          status: "processing",
          leaseExpiresAt: Date.now() + LOCK_MS,
          claimedAttempts: undefined,
          firstClaimedAt: undefined,
          deliveryMode: undefined,
          deliveryStatus: undefined,
          deliveryProblemAt: undefined,
          providerMessageId: undefined,
        }),
      );
    const blocked = await again();
    await send(t, blocked);
    expect(await eventOf(t, blocked)).toMatchObject({
      status: "skipped",
      lastErrorCode: "SUPPRESSED",
    });

    const unsuppress = (email: string) =>
      t.action(internal.emailTest.unsuppress, { email });
    expect(await unsuppress("other@example.com")).toBe(false);
    expect(await unsuppress(" Olive@Example.com ")).toBe(true);
    const allowed = await again();
    await send(t, allowed);
    expect((await eventOf(t, allowed)).status).toBe("sent");
    expect(emails()).toHaveLength(2);
    expect(owner && requestId).toBeTruthy();
  });

  it("show problems in the health check for 24 hours", async () => {
    const { t, eventId } = await setup();
    await send(t, eventId);
    expect(await healthStatus(t)).toBe(200);
    await claimedCopies(t, eventId, 3);
    const ids = await t.run(async (ctx) =>
      (await ctx.db.query("automationEvents").collect()).map((e) => e._id),
    );
    const bounce = { bounce: { type: "Transient" } };
    await post(t, update("bounced", ids[0]!, bounce));
    await post(t, update("bounced", ids[1]!, bounce));
    expect(await healthStatus(t)).toBe(200);
    await post(t, update("failed", ids[2]!));
    expect(await healthStatus(t)).toBe(503);
    const status = await t.query(internal.automation.status, {});
    expect(status).toMatchObject({ automation: "ON", mode: "resend" });
    expect(status.deliveryProblems).toHaveLength(3);
    vi.setSystemTime(Date.now() + 25 * HOUR);
    expect(await healthStatus(t)).toBe(200);
    await post(t, update("complained", ids[3]!));
    expect(await healthStatus(t)).toBe(503);
  });
});

describe("samples", () => {
  const samples = (t: T, extra: object = {}) =>
    t.action(internal.emailTest.sendSamples, {
      run: "check-1",
      kinds: ["request_created", "request_created"],
      ...extra,
    });

  it("only go to the test address or Resend's test addresses", async () => {
    const t = convexTest(schema, modules);
    vi.stubEnv("NOTIFICATION_MODE", "mock");
    expect(await samples(t)).toEqual([
      { kind: "request_created", outcome: "SENT" },
    ]);
    await samples(t, { simulate: "bounced" });
    expect(emails().map((email) => email.body.to)).toEqual([
      [OWNER_EMAIL],
      ["bounced@resend.dev"],
    ]);
    expect(
      emails().map((email) => email.headers.get("Idempotency-Key")),
    ).toEqual([
      "lendloop-sample-check-1-real-request_created",
      "lendloop-sample-check-1-bounced-request_created",
    ]);
  });

  it("need valid settings and a plain run name", async () => {
    const t = convexTest(schema, modules);
    await expect(samples(t, { run: "Bad Name!" })).rejects.toThrow();
    vi.stubEnv("AUTOMATION_ENV", "production");
    await expect(samples(t)).rejects.toThrow();
    expect(emails()).toEqual([]);
  });
});

describe("after a long pause", () => {
  it("expired events that were never claimed are handled in bulk", async () => {
    const { t, eventId } = await setup();
    const { _id, _creationTime, ...event } = await eventOf(t, eventId);
    const add = (n: number, fields: Partial<Doc<"automationEvents">>) =>
      t.run((ctx) =>
        ctx.db.insert("automationEvents", {
          ...event,
          status: "failed",
          lastErrorCode: "EXPIRED",
          eventKey: `expired:${_id}:${_creationTime}:${n}`,
          ...fields,
        }),
      );
    for (let i = 0; i < 51; i++) await add(i, {});
    const claimed = await add(100, { firstClaimedAt: 1 });
    const unclear = await add(101, { lastErrorCode: "UNCERTAIN" });
    const clear = () => t.mutation(internal.automation.acknowledgeExpired, {});
    expect([await clear(), await clear(), await clear()]).toEqual([50, 1, 0]);
    for (const id of [claimed, unclear]) {
      expect((await eventOf(t, id)).acknowledgedAt).toBeUndefined();
    }
  });

  it("cleanup deletes old pending events only if never claimed", async () => {
    const { t, eventId } = await setup();
    const { _id, _creationTime, ...event } = await eventOf(t, eventId);
    const add = (n: number, fields: Partial<Doc<"automationEvents">>) =>
      t.run((ctx) =>
        ctx.db.insert("automationEvents", {
          ...event,
          status: "pending",
          eventKey: `old:${_id}:${_creationTime}:${n}`,
          ...fields,
        }),
      );
    const old = Date.now() - 91 * 24 * HOUR;
    await add(0, { createdAt: old });
    const kept = [
      await add(1, { createdAt: old, mayHaveSent: true }),
      await add(2, { createdAt: old, firstClaimedAt: old }),
      await add(3, { createdAt: Date.now() - 89 * 24 * HOUR }),
    ];
    expect(await t.mutation(internal.automation.cleanup, {})).toBe(1);
    for (const id of kept) expect((await eventOf(t, id))._id).toBe(id);
  });
});
