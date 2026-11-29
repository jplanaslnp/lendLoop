// @vitest-environment edge-runtime
import { convexTest, type TestConvex } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api, internal } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { SIGNATURE_HEADER, signBody } from "@convex/lib/webhookSignature";
import schema from "@convex/schema";

import { member, modules } from "./helpers";

/**
 * Signed claim/result endpoints and the health endpoint (Phase 10, Step 3).
 * Every secret here is fake. The clock is fixed at 2026-11-28 10:00 UTC.
 */
const NOW = new Date("2026-11-28T10:00:00Z");
const SECRET = "fake-test-hmac-secret".padEnd(40, "x");
const TOKEN = "fake-test-health-token".padEnd(40, "y");
const MINUTE = 60_000;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.stubEnv("AUTOMATION_ENABLED", "true");
  vi.stubEnv("AUTOMATION_ENV", "development");
  vi.stubEnv("AUTOMATION_START_AT", "2026-11-28T09:00:00Z");
  vi.stubEnv("LENDLOOP_N8N_TO_CONVEX_HMAC_SECRET", SECRET);
  vi.stubEnv("AUTOMATION_HEALTH_TOKEN", TOKEN);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

type T = TestConvex<typeof schema>;
type Purpose = "claim" | "result";

/** One request whose "new request" event has started its first attempt. */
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
  await borrower.mutation(api.borrowRequests.create, {
    listingId,
    startDate: "2026-12-01",
    endDate: "2026-12-04",
    timeZone: "Europe/Brussels",
    idempotencyKey: "http-00000001",
  });
  const [started] = await t.mutation(internal.automation.processBatch, {});
  return { t, eventId: started!.eventId };
}

function message(
  purpose: Purpose,
  eventId: string,
  extra: Record<string, unknown> = {},
) {
  return {
    v: 1,
    environment: "development",
    purpose,
    eventId,
    attempt: 1,
    timestamp: Date.now(),
    ...(purpose === "result" ? { outcome: "SENT" } : {}),
    ...extra,
  };
}

async function post(
  t: T,
  purpose: Purpose,
  body: unknown,
  options: { secret?: string; signature?: string | null } = {},
) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  const bytes = new TextEncoder().encode(text);
  const signature =
    options.signature === undefined
      ? await signBody(options.secret ?? SECRET, bytes)
      : options.signature;
  return t.fetch(`/automation/${purpose}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(signature === null ? {} : { [SIGNATURE_HEADER]: signature }),
    },
    body: bytes,
  });
}

const eventOf = (t: T, id: Id<"automationEvents">) =>
  t.run((ctx) => ctx.db.get(id));

function getHealth(t: T, authorization?: string) {
  return t.fetch("/automation/health", {
    method: "GET",
    headers: authorization ? { Authorization: authorization } : {},
  });
}

describe("claim and result", () => {
  it("claims once, records the result, and never returns content", async () => {
    const { t, eventId } = await setup();
    const body = message("claim", eventId);

    const claimed = await post(t, "claim", body);
    expect(claimed.status).toBe(200);
    expect(claimed.headers.get("Cache-Control")).toBe("no-store");
    expect(claimed.headers.get("Access-Control-Allow-Origin")).toBeNull();
    expect(await claimed.json()).toEqual({ result: "mock" });

    // The same signed request, replayed.
    const replayed = await post(t, "claim", body);
    expect(replayed.status).toBe(409);
    expect(await replayed.json()).toEqual({ code: "REFUSED" });

    const result = message("result", eventId);
    const sent = await post(t, "result", result);
    expect(sent.status).toBe(200);
    expect(await sent.json()).toEqual({ result: "recorded" });
    const repeated = await post(t, "result", result);
    expect(await repeated.json()).toEqual({ result: "unchanged" });
    expect(await eventOf(t, eventId)).toMatchObject({
      status: "sent",
      deliveryMode: "mock",
    });
  });

  it("refuses results for unclaimed attempts and unknown events", async () => {
    const { t, eventId } = await setup();
    const before = await eventOf(t, eventId);
    for (const id of [eventId, "not_an_event"]) {
      const response = await post(t, "result", message("result", id));
      expect(response.status).toBe(409);
    }
    expect((await post(t, "claim", message("claim", "x"))).status).toBe(409);
    expect(await eventOf(t, eventId)).toEqual(before);
  });

  it("rejects missing, wrong or mismatched signatures, changing nothing", async () => {
    const { t, eventId } = await setup();
    const before = await eventOf(t, eventId);
    const body = message("claim", eventId);
    const other = await signBody(
      SECRET,
      new TextEncoder().encode(JSON.stringify({ ...body, attempt: 2 })),
    );
    for (const options of [
      { signature: null },
      { signature: "" },
      { signature: "0".repeat(64) },
      { signature: other },
      { secret: "another-fake-secret".padEnd(40, "z") },
    ]) {
      const response = await post(t, "claim", body, options);
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ code: "UNAUTHORIZED" });
    }
    // Unsigned and invalid: the signature is checked before the JSON.
    const invalid = await post(t, "claim", "{", { signature: null });
    expect(invalid.status).toBe(401);
    expect(await eventOf(t, eventId)).toEqual(before);
  });

  it("can't reuse a claim as a result, or the other way round", async () => {
    const { t, eventId } = await setup();
    const asResult = await post(t, "result", message("claim", eventId));
    const asClaim = await post(t, "claim", message("result", eventId));
    expect([asResult.status, asClaim.status]).toEqual([400, 400]);
    expect((await eventOf(t, eventId))?.claimedAttempts).toBeUndefined();
  });

  it("accepts only the exact signed fields and values", async () => {
    const { t, eventId } = await setup();
    const before = await eventOf(t, eventId);
    const valid = message("claim", eventId);
    const withoutVersion: Record<string, unknown> = { ...valid };
    delete withoutVersion.v;
    for (const body of [
      "",
      "{",
      "null",
      "[]",
      "1",
      withoutVersion,
      { ...valid, extra: true },
      { ...valid, v: 2 },
      { ...valid, v: "1" },
      { ...valid, environment: "production" },
      { ...valid, eventId: 1 },
      { ...valid, eventId: "" },
      { ...valid, eventId: "../x" },
      { ...valid, attempt: "1" },
      { ...valid, attempt: 0 },
      { ...valid, attempt: 1.5 },
      { ...valid, attempt: 21 },
      { ...valid, timestamp: String(Date.now()) },
      { ...valid, timestamp: null },
    ]) {
      const response = await post(t, "claim", body);
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect(await response.json()).toEqual({ code: "INVALID" });
    }
    for (const outcome of ["sent", "BOUNCED", null, 1]) {
      const body = message("result", eventId, { outcome });
      expect((await post(t, "result", body)).status).toBe(400);
    }
    expect(await eventOf(t, eventId)).toEqual(before);
  });

  it("rejects text that isn't valid UTF-8", async () => {
    const { t } = await setup();
    const bytes = new Uint8Array([0x7b, 0xff, 0x7d]);
    const response = await t.fetch("/automation/claim", {
      method: "POST",
      headers: { [SIGNATURE_HEADER]: await signBody(SECRET, bytes) },
      body: bytes,
    });
    expect(response.status).toBe(400);
  });

  it("only accepts timestamps within 5 minutes, in either direction", async () => {
    const { t, eventId } = await setup();
    for (const offset of [-5 * MINUTE - 1_000, 5 * MINUTE + 1_000]) {
      const timestamp = Date.now() + offset;
      const body = message("claim", eventId, { timestamp });
      const response = await post(t, "claim", body);
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ code: "STALE" });
    }
    const timestamp = Date.now() - 5 * MINUTE + 1_000;
    const body = message("claim", eventId, { timestamp });
    expect((await post(t, "claim", body)).status).toBe(200);
  });

  it("rejects bodies over 4 KB, even when they are signed", async () => {
    const { t } = await setup();
    expect((await post(t, "claim", "x".repeat(4096))).status).toBe(400);
    expect((await post(t, "claim", "x".repeat(4097))).status).toBe(413);
  });
});

describe("settings", () => {
  it("answers 404 without development and a long enough secret", async () => {
    const { t, eventId } = await setup();
    for (const [name, value] of [
      ["LENDLOOP_N8N_TO_CONVEX_HMAC_SECRET", ""],
      ["LENDLOOP_N8N_TO_CONVEX_HMAC_SECRET", "too-short"],
      ["AUTOMATION_ENV", "production"],
      ["AUTOMATION_ENV", ""],
    ] as const) {
      vi.stubEnv(name, value);
      for (const purpose of ["claim", "result"] as const) {
        const response = await post(t, purpose, message(purpose, eventId));
        expect(response.status, `${name}=${value}`).toBe(404);
        expect(await response.text()).toBe("");
      }
      vi.stubEnv("LENDLOOP_N8N_TO_CONVEX_HMAC_SECRET", SECRET);
      vi.stubEnv("AUTOMATION_ENV", "development");
    }
  });

  it("refuses claims while paused but still records claimed results", async () => {
    const { t, eventId } = await setup();
    vi.stubEnv("AUTOMATION_ENABLED", "false");
    expect((await post(t, "claim", message("claim", eventId))).status).toBe(
      409,
    );
    vi.stubEnv("AUTOMATION_ENABLED", "true");
    expect((await post(t, "claim", message("claim", eventId))).status).toBe(
      200,
    );
    vi.stubEnv("AUTOMATION_ENABLED", "false");
    const response = await post(t, "result", message("result", eventId));
    expect(await response.json()).toEqual({ result: "recorded" });
  });
});

describe("health", () => {
  it("needs its own token and returns only a status", async () => {
    const { t } = await setup();
    for (const authorization of [
      undefined,
      TOKEN,
      `Bearer ${TOKEN}x`,
      `Bearer ${SECRET}`,
    ]) {
      expect((await getHealth(t, authorization)).status).toBe(401);
    }
    const response = await getHealth(t, `Bearer ${TOKEN}`);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("");
    expect(response.headers.get("Cache-Control")).toBe("no-store");

    vi.stubEnv("AUTOMATION_ENABLED", "false");
    expect((await getHealth(t, `Bearer ${TOKEN}`)).status).toBe(503);
    vi.stubEnv("AUTOMATION_HEALTH_TOKEN", "");
    expect((await getHealth(t, `Bearer ${TOKEN}`)).status).toBe(404);
  });
});
