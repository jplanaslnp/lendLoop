// @vitest-environment edge-runtime
import { convexTest, type TestConvex } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api, internal } from "@convex/_generated/api";
import type { Doc, Id } from "@convex/_generated/dataModel";
import * as remindersModule from "@convex/reminders";
import { EMAIL_RECIPIENT_LIMIT, LOCK_MS } from "@convex/lib/automationRules";
import { REMINDERS_PER_RUN } from "@convex/lib/reminderRules";
import { startOfDayIn } from "@convex/lib/requestRules";
import { SIGNATURE_HEADER, signBody } from "@convex/lib/webhookSignature";
import schema from "@convex/schema";

import { member, modules } from "./helpers";

/**
 * Daily overdue reminders (Phase 11): the signed requests n8n makes, up to
 * the request made to Resend. Clerk and Resend are always fakes, and every
 * key and address is fake, so nothing leaves the test. The loan's last day
 * is Nov 30, 2026: in Brussels it's overdue from Nov 30, 23:00 UTC.
 */
const NOW = Date.parse("2026-11-29T10:00:00Z");
const DUE = Date.parse("2026-11-30T23:00:00Z");
/** The first daily run after that: 09:00 in Brussels. */
const RUN = Date.parse("2026-12-01T08:00:00Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const INCOMING = "fake-test-incoming".padEnd(40, "x");
const HEALTH = "fake-test-health".padEnd(40, "x");
const MESSAGE_ID = "11111111-2222-3333-4444-555555555555";

const SETTINGS = {
  AUTOMATION_ENABLED: "true",
  AUTOMATION_ENV: "development",
  NOTIFICATION_MODE: "resend",
  AUTOMATION_START_AT: "2026-11-28T08:00:00Z",
  EMAIL_START_AT: "2026-11-28T09:00:00Z",
  OVERDUE_REMINDERS_START_AT: "2026-11-29T09:00:00Z",
  APP_PUBLIC_URL: "https://lendloop.example",
  EMAIL_AUDIENCE: "members",
  EMAIL_FROM: "LendLoop <hello@mail.lendloop.be>",
  EMAIL_TEST_RECIPIENTS: "",
  EMAIL_HASH_SECRET: "fake-test-hash".padEnd(40, "x"),
  RESEND_API_KEY: "re_fake_test_key",
  RESEND_WEBHOOK_SECRET: `whsec_${btoa("fake-test-webhook-key-0123456789")}`,
  CLERK_SECRET_KEY: "sk_test_faketestkey",
  LENDLOOP_N8N_TO_CONVEX_HMAC_SECRET: INCOMING,
  AUTOMATION_HEALTH_TOKEN: HEALTH,
};

type T = TestConvex<typeof schema>;

const json = (status: number, body: object) =>
  new Response(JSON.stringify(body), { status });

let verification: string;
let onLookup: () => Promise<void>;
let resend: () => Response | Promise<Response>;
const fakeFetch = vi.fn<typeof fetch>(async (url) => {
  const clerkId = /^https:\/\/api\.clerk\.com\/v1\/users\/(user_\w+)$/.exec(
    String(url),
  )?.[1];
  if (!clerkId) return resend();
  await onLookup();
  return json(200, {
    id: clerkId,
    banned: false,
    locked: false,
    primary_email_address_id: "idn_1",
    email_addresses: [
      {
        id: "idn_1",
        email_address: `${clerkId.slice("user_".length)}@member-mail.dev`,
        verification: { status: verification },
      },
    ],
  });
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(NOW);
  for (const [name, value] of Object.entries(SETTINGS)) vi.stubEnv(name, value);
  verification = "verified";
  onLookup = async () => {};
  resend = () => json(200, { id: MESSAGE_ID });
  fakeFetch.mockClear();
  vi.stubGlobal("fetch", fakeFetch);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

async function setup() {
  const t = convexTest(schema, modules);
  const owner = await member(t, "olive");
  const borrower = await member(t, "bruno");
  const [ownerId, borrowerId] = await t.run(async (ctx) => {
    const users = await ctx.db.query("users").collect();
    return ["user_olive", "user_bruno"].map(
      (clerkId) => users.find((user) => user.clerkId === clerkId)!._id,
    ) as [Id<"users">, Id<"users">];
  });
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
  return { t, owner, borrower, ownerId, borrowerId, listingId };
}

/** A picked-up loan with private text, and no earlier notifications. */
function addLoan(
  { t, listingId, ownerId, borrowerId }: Awaited<ReturnType<typeof setup>>,
  fields: Partial<Doc<"borrowRequests">> = {},
): Promise<Id<"borrowRequests">> {
  const timeZone = fields.timeZone ?? "Europe/Brussels";
  return t.run((ctx) =>
    ctx.db.insert("borrowRequests", {
      listingId,
      ownerId,
      borrowerId,
      startDate: "2026-11-29",
      endDate: "2026-12-01",
      timeZone,
      message: "Private borrower message",
      pickupNote: "Private pickup address",
      status: "borrowed",
      createdAt: NOW,
      updatedAt: NOW,
      dueAt: startOfDayIn("2026-12-01", timeZone),
      ...fields,
    }),
  );
}

/** An overdue loan at the time of the first daily run. */
async function overdueLoan() {
  const ctx = await setup();
  const id = await addLoan(ctx);
  vi.setSystemTime(RUN);
  await ctx.t.mutation(internal.loans.markOverdueLoans, {});
  return { ...ctx, id, key: `overdue:${id}:2026-12-01:borrower` };
}

const PURPOSES = {
  due: "reminders-due",
  send: "reminder-send",
  result: "reminder-result",
} as const;
type Step = keyof typeof PURPOSES;

/** A signed request, like n8n makes. */
async function post(
  t: T,
  step: Step,
  fields: object = {},
  options: { secret?: string; raw?: string } = {},
) {
  const body = new TextEncoder().encode(
    options.raw ??
      JSON.stringify({
        v: 1,
        environment: "development",
        purpose: PURPOSES[step],
        timestamp: Date.now(),
        ...fields,
      }),
  );
  const response = await t.fetch(`/automation/reminders/${step}`, {
    method: "POST",
    headers: {
      [SIGNATURE_HEADER]: await signBody(options.secret ?? INCOMING, body),
    },
    body,
  });
  const text = await response.text();
  return {
    status: response.status,
    body: (text ? JSON.parse(text) : {}) as Record<string, unknown>,
  };
}

const due = async (t: T) => (await post(t, "due")).body.reminderKeys;
const send = (t: T, reminderKey: string) => post(t, "send", { reminderKey });
const report = (t: T, reminderKey: string, outcome: string) =>
  post(t, "result", { reminderKey, outcome });

/** The whole workflow. Returns each reminder's outcome. */
async function dailyRun(t: T) {
  const outcomes = [];
  for (const key of (await due(t)) as string[]) {
    const { body } = await send(t, key);
    expect(body.reminderKey).toBe(key);
    expect((await report(t, key, String(body.outcome))).status).toBe(200);
    outcomes.push(body.outcome);
  }
  return outcomes;
}

/** Phase 10's normal delivery, which also makes the retries. */
async function deliver(t: T) {
  const batch = await t.mutation(internal.automation.processBatch, {});
  await t.action(internal.emailDelivery.sendBatch, { batch });
  return batch;
}

const events = (t: T) =>
  t.run((ctx) => ctx.db.query("automationEvents").collect());
const reminders = (t: T) =>
  t.run((ctx) => ctx.db.query("automationReminders").collect());

const emails = () =>
  fakeFetch.mock.calls
    .filter(([url]) => url === "https://api.resend.com/emails")
    .map(([, init]) => ({
      key: new Headers(init!.headers).get("Idempotency-Key"),
      raw: init!.body as string,
      body: JSON.parse(init!.body as string) as {
        to: string[];
        subject: string;
        text: string;
      },
    }));

describe("the signed endpoints", () => {
  it("only use internal functions", () => {
    const functions = Object.entries(remindersModule)
      .map(([name, value]) => ({
        name,
        fn: value as unknown as Record<string, unknown>,
      }))
      .filter(({ fn }) => fn.isMutation || fn.isQuery || fn.isAction);
    expect(functions.map(({ name }) => name).sort()).toEqual([
      "listDue",
      "outcome",
      "recordReport",
      "reserve",
    ]);
    for (const { fn } of functions) {
      expect(fn.isInternal).toBe(true);
      expect(fn.isPublic).toBeFalsy();
    }
  });

  it("refuse wrong signatures, purposes, fields, times and sizes", async () => {
    const { t, key } = await overdueLoan();
    const valid: Record<Step, object> = {
      due: {},
      send: { reminderKey: key },
      result: { reminderKey: key, outcome: "SENT" },
    };
    for (const step of Object.keys(valid) as Step[]) {
      const fields = valid[step];
      const status = async (extra: object, options = {}) =>
        (await post(t, step, { ...fields, ...extra }, options)).status;
      expect(await status({}, { secret: "wrong".padEnd(40, "x") })).toBe(401);
      expect(await status({ timestamp: Date.now() - 301_000 })).toBe(401);
      expect(await status({ timestamp: Date.now() + 301_000 })).toBe(401);
      for (const extra of [
        { purpose: "claim" },
        { purpose: step === "due" ? "reminder-send" : "reminders-due" },
        { environment: "production" },
        { v: 2 },
        { timestamp: "now" },
        { extra: 1 },
        { borrowerId: "someone" },
      ]) {
        expect(await status(extra), JSON.stringify(extra)).toBe(400);
      }
      for (const raw of ["", "[]", "null", "nonsense"]) {
        expect(await status({}, { raw }), raw).toBe(400);
      }
      expect(await status({}, { raw: "x".repeat(5000) })).toBe(413);
    }
    for (const reminderKey of [
      1,
      null,
      "",
      "overdue",
      `${key}:again`,
      key.replace("borrower", "owner"),
      key.replace("2026-12-01", "2026-02-31"),
    ]) {
      expect((await post(t, "send", { reminderKey })).status).toBe(400);
    }
    expect((await report(t, key, "DELIVERED")).status).toBe(400);
    vi.stubEnv("LENDLOOP_N8N_TO_CONVEX_HMAC_SECRET", "");
    for (const step of Object.keys(valid) as Step[]) {
      expect((await post(t, step, valid[step])).status).toBe(404);
    }
    expect(await reminders(t)).toEqual([]);
    expect(fakeFetch).not.toHaveBeenCalled();
  });
});

describe("a daily run", () => {
  it("emails only the borrower, and saves the result", async () => {
    const { t, id, key, borrowerId } = await overdueLoan();
    const list = await post(t, "due");
    expect(list).toEqual({ status: 200, body: { reminderKeys: [key] } });
    expect(await send(t, key)).toEqual({
      status: 200,
      body: { reminderKey: key, outcome: "SENT" },
    });
    expect(await report(t, key, "SENT")).toEqual({
      status: 200,
      body: { result: "recorded" },
    });

    expect(emails()).toHaveLength(1);
    const [{ body, raw }] = emails() as [ReturnType<typeof emails>[0]];
    expect(body.to).toEqual(["bruno@member-mail.dev"]);
    expect(body.subject).toBe("Your loan is overdue: Step Ladder");
    expect(body.text).toContain("Dates: Nov 29, 2026 – Nov 30, 2026");
    expect(body.text).toContain("https://lendloop.example/borrowing");
    expect(raw).not.toMatch(/Private|Patershol|Tester|olive/);
    const [row] = await reminders(t);
    expect(row).toMatchObject({
      reminderKey: key,
      requestId: id,
      borrowerId,
      reminderDate: "2026-12-01",
      status: "sent",
      attemptCount: 1,
      reportedOutcome: "SENT",
    });
    expect(JSON.stringify([row, await events(t)])).not.toMatch(
      /Private|Ladder|@/,
    );
    // A reminder doesn't change the loan.
    expect((await t.run((ctx) => ctx.db.get(id)))?.status).toBe("overdue");
    // Convex makes no request to n8n.
    expect(
      fakeFetch.mock.calls.map(([url]) => new URL(String(url)).host),
    ).toEqual(["api.clerk.com", "api.resend.com"]);
  });

  it("sends one reminder a day until the item is returned", async () => {
    const { t, borrower, id } = await overdueLoan();
    for (let day = 0; day < 3; day++) {
      vi.setSystemTime(RUN + day * DAY);
      expect(await dailyRun(t)).toEqual(["SENT"]);
      expect(await dailyRun(t)).toEqual([]);
      expect(emails()).toHaveLength(day + 1);
    }
    expect((await reminders(t)).map((row) => row.reminderDate)).toEqual([
      "2026-12-01",
      "2026-12-02",
      "2026-12-03",
    ]);
    expect(new Set(emails().map(({ key }) => key)).size).toBe(3);
    await borrower.mutation(api.loans.markReturned, { id });
    vi.setSystemTime(RUN + 3 * DAY);
    expect(await dailyRun(t)).toEqual([]);
  });

  it("continues when one reminder is skipped", async () => {
    const ctx = await setup();
    await addLoan(ctx);
    const other = await addLoan(ctx, { borrowerId: ctx.ownerId });
    vi.setSystemTime(RUN);
    await ctx.t.mutation(internal.loans.markOverdueLoans, {});
    await ctx.t.run((db) => db.db.patch(ctx.borrowerId, { disabledAt: 1 }));
    expect((await dailyRun(ctx.t)).sort()).toEqual(["SENT", "SKIPPED"]);
    expect(emails().map(({ body }) => body.to)).toEqual([
      ["olive@member-mail.dev"],
    ]);
    expect(
      (await reminders(ctx.t)).find((row) => row.requestId !== other),
    ).toMatchObject({ status: "skipped", lastErrorCode: "RECIPIENT_DISABLED" });
  });

  it("offers a limited number, and the rest in another run", async () => {
    const ctx = await setup();
    for (let i = 0; i < REMINDERS_PER_RUN + 2; i++) await addLoan(ctx);
    vi.setSystemTime(RUN);
    await ctx.t.mutation(internal.loans.markOverdueLoans, {});
    const first = (await due(ctx.t)) as string[];
    expect(first).toHaveLength(REMINDERS_PER_RUN);
    for (const key of first) await send(ctx.t, key);
    expect(await due(ctx.t)).toHaveLength(2);
    // The Phase 10 limit per member still applies.
    expect(emails()).toHaveLength(EMAIL_RECIPIENT_LIMIT);
  });
});

describe("who gets a reminder", () => {
  it("starts exactly at the due time, in the borrower's time zone", async () => {
    for (const [timeZone, at] of [
      ["Pacific/Kiritimati", "2026-11-30T10:00:00Z"],
      ["Europe/Brussels", "2026-11-30T23:00:00Z"],
      ["Etc/GMT+12", "2026-12-01T12:00:00Z"],
    ] as const) {
      vi.setSystemTime(NOW);
      const ctx = await setup();
      const id = await addLoan(ctx, { timeZone });
      vi.setSystemTime(Date.parse(at) - 1_000);
      await ctx.t.mutation(internal.loans.markOverdueLoans, {});
      expect(await due(ctx.t), timeZone).toEqual([]);
      vi.setSystemTime(Date.parse(at));
      await ctx.t.mutation(internal.loans.markOverdueLoans, {});
      expect(await due(ctx.t), timeZone).toEqual([
        `overdue:${id}:2026-12-01:borrower`,
      ]);
    }
  });

  it.each([
    "pending",
    "approved",
    "ready_for_pickup",
    "borrowed",
    "return_pending",
    "returned",
    "declined",
    "cancelled",
  ] as const)("never includes a %s loan", async (status) => {
    const { t, id, key } = await overdueLoan();
    await t.run((ctx) => ctx.db.patch(id, { status }));
    expect(await due(t)).toEqual([]);
    expect((await send(t, key)).status).toBe(409);
    expect(await reminders(t)).toEqual([]);
    expect(fakeFetch).not.toHaveBeenCalled();
  });

  it("refuses other days, unknown loans, and archived or demo items", async () => {
    const { t, id, key, listingId, borrowerId } = await overdueLoan();
    for (const bad of [
      key.replace("2026-12-01", "2026-11-30"),
      key.replace("2026-12-01", "2026-12-02"),
      key.replace(id, "unknown"),
      key.replace(id, borrowerId),
    ]) {
      expect((await send(t, bad)).status, bad).toBe(409);
    }
    for (const change of [
      { status: "archived" },
      { status: "removed" },
      { status: "active", seedKey: "demo" },
    ] as const) {
      await t.run((ctx) => ctx.db.patch(listingId, change));
      expect(await due(t)).toEqual([]);
      expect((await send(t, key)).status).toBe(409);
    }
    expect(await reminders(t)).toEqual([]);
  });

  it("never includes loans due before activation", async () => {
    const { t, key } = await overdueLoan();
    for (const name of [
      "OVERDUE_REMINDERS_START_AT",
      "EMAIL_START_AT",
    ] as const) {
      vi.stubEnv(name, "2026-11-30T23:00:01Z");
      expect(await due(t), name).toEqual([]);
      expect((await send(t, key)).status, name).toBe(409);
      vi.stubEnv(name, SETTINGS[name]);
    }
    expect(await due(t)).toEqual([key]);
  });

  it("is off without a valid setup, and never uses mock mode", async () => {
    const { t, key } = await overdueLoan();
    for (const [name, value] of [
      ["OVERDUE_REMINDERS_START_AT", ""],
      ["OVERDUE_REMINDERS_START_AT", "2026-12-01"],
      ["OVERDUE_REMINDERS_START_AT", "2027-01-01T00:00:00Z"],
      ["AUTOMATION_ENABLED", "false"],
      ["NOTIFICATION_MODE", "mock"],
      ["RESEND_API_KEY", ""],
    ] as const) {
      vi.stubEnv(name, value);
      expect((await post(t, "due")).status, `${name}=${value}`).toBe(409);
      expect((await send(t, key)).status, `${name}=${value}`).toBe(409);
      vi.stubEnv(name, SETTINGS[name]);
    }
    expect(await reminders(t)).toEqual([]);
    expect(fakeFetch).not.toHaveBeenCalled();
  });
});

describe("duplicates and returns", () => {
  it("sends once when n8n repeats or overlaps its requests", async () => {
    const { t, key } = await overdueLoan();
    const replies = await Promise.all([1, 2, 3].map(() => send(t, key)));
    expect(replies.every(({ status }) => status === 200)).toBe(true);
    expect((await send(t, key)).body.outcome).toBe("SENT");
    await deliver(t);
    expect(emails()).toHaveLength(1);
    expect(await reminders(t)).toHaveLength(1);
    expect(await events(t)).toHaveLength(1);
  });

  it("lets only one of two overlapping sends claim the email", async () => {
    const { t, key } = await overdueLoan();
    const reserved = await t.mutation(internal.reminders.reserve, {
      reminderKey: key,
    });
    if (reserved === "refused" || reserved.eventId === undefined) {
      throw new Error("The reminder wasn't reserved.");
    }
    const { eventId, attempt } = reserved;
    // Both got past Clerk, and neither has an answer from Resend yet.
    const begin = () =>
      t.mutation(internal.emailDelivery.begin, {
        eventId,
        attempt,
        lookup: {
          email: "bruno@member-mail.dev",
          addressHash: "a".repeat(64),
        },
      });
    const results = await Promise.all([begin(), begin()]);
    expect(results.filter((result) => typeof result === "object")).toHaveLength(
      1,
    );
    expect(results).toContain("refused");
    expect((await events(t))[0]!.claimedAttempts).toEqual([1]);
    // The email may now be on its way, so a repeated request sends nothing.
    expect((await send(t, key)).body.outcome).toBe("RETRYING");
    expect(emails()).toEqual([]);
  });

  it("skips it if the item is returned while Clerk is being asked", async () => {
    for (const by of ["borrower", "owner"] as const) {
      vi.setSystemTime(NOW);
      const ctx = await overdueLoan();
      onLookup = async () => {
        await (by === "borrower"
          ? ctx.borrower.mutation(api.loans.markReturned, { id: ctx.id })
          : ctx.owner.mutation(api.loans.confirmReturn, { id: ctx.id }));
      };
      expect((await send(ctx.t, ctx.key)).body.outcome).toBe("SKIPPED");
      onLookup = async () => {};
    }
    expect(emails()).toEqual([]);
  });

  it("doesn't retry after a return, after its day, or once turned off", async () => {
    for (const [change, code] of [
      ["returned", "SUPERSEDED"],
      ["next day", "SUPERSEDED"],
      ["off", "REMINDERS_OFF"],
    ] as const) {
      vi.setSystemTime(NOW);
      fakeFetch.mockClear();
      resend = () => json(429, { name: "rate_limit_exceeded" });
      const { t, owner, id, key } = await overdueLoan();
      expect((await send(t, key)).body.outcome, change).toBe("RETRYING");
      resend = () => json(200, { id: MESSAGE_ID });
      if (change === "returned") {
        await owner.mutation(api.loans.confirmReturn, { id });
      } else if (change === "off") {
        vi.stubEnv("OVERDUE_REMINDERS_START_AT", "");
      }
      vi.setSystemTime(change === "next day" ? RUN + 16 * HOUR : RUN + HOUR);
      await deliver(t);
      expect((await reminders(t))[0], change).toMatchObject({
        status: "skipped",
        lastErrorCode: code,
      });
      const about = emails().filter(({ body }) =>
        body.subject.startsWith("Your loan is overdue"),
      );
      expect(about, change).toHaveLength(1);
      vi.stubEnv(
        "OVERDUE_REMINDERS_START_AT",
        SETTINGS.OVERDUE_REMINDERS_START_AT,
      );
    }
  });
});

describe("failures and recovery", () => {
  it("retries with the same email and key, and updates the status", async () => {
    for (const reply of [
      () => json(500, { name: "application_error" }),
      () => json(429, { name: "rate_limit_exceeded" }),
      () => Promise.reject<Response>(new TypeError("network error")),
    ]) {
      vi.setSystemTime(NOW);
      fakeFetch.mockClear();
      const { t, key } = await overdueLoan();
      resend = reply;
      expect((await send(t, key)).body.outcome).toBe("RETRYING");
      await report(t, key, "RETRYING");
      expect((await reminders(t))[0]).toMatchObject({ status: "pending" });
      resend = () => json(200, { id: MESSAGE_ID });
      vi.setSystemTime(RUN + 10 * 60_000);
      await deliver(t);
      const [first, second] = emails();
      expect(emails()).toHaveLength(2);
      expect(second).toEqual(first);
      expect((await reminders(t))[0]).toMatchObject({
        status: "sent",
        attemptCount: 2,
        reportedOutcome: "RETRYING",
      });
      expect((await reminders(t))[0]!.lastErrorCode).toBeUndefined();
      // A repeated request now gets the final result.
      expect((await send(t, key)).body.outcome).toBe("SENT");
      expect((await report(t, key, "SENT")).body.result).toBe("recorded");
    }
  });

  it("recovers if Convex stops right after saving the reminder", async () => {
    const { t, key } = await overdueLoan();
    await t.mutation(internal.reminders.reserve, { reminderKey: key });
    expect((await send(t, key)).body.outcome).toBe("RETRYING");
    expect(await deliver(t)).toEqual([]);
    expect(emails()).toEqual([]);
    vi.setSystemTime(RUN + LOCK_MS + 1_000);
    await deliver(t);
    vi.setSystemTime(RUN + LOCK_MS + 10 * 60_000);
    await deliver(t);
    expect(emails()).toHaveLength(1);
    expect((await reminders(t))[0]!.status).toBe("sent");
  });

  it("shows failures, tries again the next day, and can be replayed", async () => {
    const { t, key } = await overdueLoan();
    resend = () => json(422, { name: "validation_error" });
    expect(await dailyRun(t)).toEqual(["FAILED"]);
    expect((await reminders(t))[0]).toMatchObject({
      status: "failed",
      lastErrorCode: "REJECTED",
      reportedOutcome: "FAILED",
    });
    resend = () => json(200, { id: MESSAGE_ID });
    const [failed] = await events(t);
    await t.mutation(internal.automation.replay, {
      eventId: failed!._id,
      reason: "confirmed_not_sent",
      acceptDuplicateRisk: true,
    });
    await deliver(t);
    expect((await send(t, key)).body.outcome).toBe("SENT");
    vi.setSystemTime(RUN + DAY);
    expect(await dailyRun(t)).toEqual(["SENT"]);
  });

  it("never emails an unverified address", async () => {
    verification = "unverified";
    const { t } = await overdueLoan();
    expect(await dailyRun(t)).toEqual(["SKIPPED"]);
    expect((await reminders(t))[0]!.lastErrorCode).toBe("NO_EMAIL");
    expect(emails()).toEqual([]);
  });

  it("saves each result once, and refuses wrong ones", async () => {
    const { t, key } = await overdueLoan();
    expect((await report(t, key, "SENT")).status).toBe(409);
    await send(t, key);
    for (const wrong of ["FAILED", "SKIPPED"]) {
      expect((await report(t, key, wrong)).status).toBe(409);
    }
    expect((await report(t, key, "SENT")).body.result).toBe("recorded");
    const [saved] = await reminders(t);
    vi.setSystemTime(RUN + 60_000);
    // Also works while reminders are off, so no result is lost.
    vi.stubEnv("OVERDUE_REMINDERS_START_AT", "");
    expect((await report(t, key, "SENT")).body.result).toBe("unchanged");
    expect((await report(t, key, "RETRYING")).body.result).toBe("unchanged");
    expect((await reminders(t))[0]).toEqual(saved);
  });
});

describe("health and cleanup", () => {
  it("reports a missed daily run", async () => {
    const { t } = await overdueLoan();
    const health = async () =>
      (
        await t.fetch("/automation/health", {
          headers: { Authorization: `Bearer ${HEALTH}` },
        })
      ).status;
    expect(await health()).toBe(200);
    vi.setSystemTime(DUE + 27 * HOUR);
    expect(await health()).toBe(503);
    expect(await dailyRun(t)).toEqual(["SENT"]);
    expect(await health()).toBe(200);
    vi.setSystemTime(DUE + 60 * HOUR);
    expect(await health()).toBe(503);
    vi.stubEnv("OVERDUE_REMINDERS_START_AT", "");
    expect(await health()).toBe(200);
    expect(
      (await t.query(internal.automation.status, {})).remindersStartAt,
    ).toBeNull();
  });

  it("deletes a reminder together with its event after 90 days", async () => {
    const { t } = await overdueLoan();
    await dailyRun(t);
    vi.setSystemTime(RUN + 89 * DAY);
    await t.mutation(internal.automation.cleanup, {});
    expect(await reminders(t)).toHaveLength(1);
    vi.setSystemTime(RUN + 91 * DAY);
    await t.mutation(internal.automation.cleanup, {});
    expect(await reminders(t)).toEqual([]);
    expect(await events(t)).toEqual([]);
  });
});
