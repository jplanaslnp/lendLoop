import { describe, expect, it } from "vitest";

import {
  attemptLimit,
  CLAIMED_WINDOW_MS,
  closingFor,
  deliveryDeadline,
  dispatchFailureFor,
  MAX_ATTEMPTS,
  planRetry,
  retryDelay,
  sentCanResolve,
  UNCLAIMED_WINDOW_MS,
} from "@convex/lib/automationRules";

/** Phase 10 retry times, limits and unclear results (pure functions). */
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

describe("retry times", () => {
  it("grows from 1 minute to 6 hours", () => {
    const delays = [1, 2, 3, 4, 5, 6, 7, 19].map((n) => retryDelay(n, 0.5));
    expect(delays).toEqual([
      1 * MINUTE,
      5 * MINUTE,
      15 * MINUTE,
      1 * HOUR,
      3 * HOUR,
      6 * HOUR,
      6 * HOUR,
      6 * HOUR,
    ]);
  });

  it("varies by at most 20% either way", () => {
    expect(retryDelay(1, 0)).toBe(0.8 * MINUTE);
    expect(retryDelay(1, 0.999999)).toBeLessThanOrEqual(1.2 * MINUTE);
    expect(retryDelay(1, 0.999999)).toBeGreaterThan(1.19 * MINUTE);
  });
});

describe("answers from n8n", () => {
  it("accepts only 202, and separates busy servers from setup errors", () => {
    expect(dispatchFailureFor(202)).toBeNull();
    for (const status of [408, 429, 500, 502, 503, 504, 599]) {
      expect(dispatchFailureFor(status), `${status}`).toBe("DISPATCH_FAILED");
    }
    for (const status of [
      0, 200, 201, 204, 301, 302, 307, 308, 400, 401, 403, 404, 413, 600,
    ]) {
      expect(dispatchFailureFor(status), `${status}`).toBe("SETUP_ERROR");
    }
  });

  it("waits about 6 hours after a setup error, whatever the attempt", () => {
    for (const attemptCount of [1, 3, 10]) {
      const event = { createdAt: 1_000, attemptCount };
      expect(planRetry(event, 2_000, 0.5, true)).toEqual({
        at: 2_000 + 6 * HOUR,
      });
    }
    const event = { createdAt: 1_000, attemptCount: 1 };
    expect(planRetry(event, 1_000 + 70 * HOUR, 0.5, true)).toEqual({
      limit: "EXPIRED",
    });
  });
});

describe("limits", () => {
  const created = { createdAt: 1_000, attemptCount: 1 };

  it("allows 72 hours unclaimed, or 23 hours after the first claim", () => {
    expect(UNCLAIMED_WINDOW_MS).toBe(72 * HOUR);
    expect(CLAIMED_WINDOW_MS).toBe(23 * HOUR);
    expect(deliveryDeadline(created)).toBe(1_000 + 72 * HOUR);
    const claimed = { ...created, firstClaimedAt: 5_000 };
    expect(deliveryDeadline(claimed)).toBe(5_000 + 23 * HOUR);
  });

  it("stops exactly at the deadline and after the last attempt", () => {
    const deadline = deliveryDeadline(created);
    expect(attemptLimit(created, deadline - 1)).toBeNull();
    expect(attemptLimit(created, deadline)).toBe("EXPIRED");
    expect(attemptLimit({ ...created, attemptCount: 19 }, 2_000)).toBeNull();
    expect(
      attemptLimit({ ...created, attemptCount: MAX_ATTEMPTS }, 2_000),
    ).toBe("ATTEMPTS_USED");
  });

  it("doesn't plan a retry that would start after the deadline", () => {
    expect(planRetry(created, 2_000, 0.5)).toEqual({ at: 2_000 + MINUTE });
    const deadline = deliveryDeadline(created);
    expect(planRetry(created, deadline - MINUTE, 0.5)).toEqual({
      limit: "EXPIRED",
    });
    expect(
      planRetry({ ...created, attemptCount: MAX_ATTEMPTS }, 2_000, 0.5),
    ).toEqual({ limit: "ATTEMPTS_USED" });
  });
});

describe("unclear results", () => {
  it("never skips an event that may have been sent", () => {
    for (const wanted of [
      { status: "skipped", code: "SUPERSEDED" },
      { status: "skipped", code: "BEFORE_ACTIVATION" },
      { status: "failed", code: "REJECTED" },
      { status: "failed", code: "EXPIRED" },
    ] as const) {
      expect(closingFor({}, wanted)).toEqual(wanted);
      expect(closingFor({ mayHaveSent: true }, wanted)).toEqual({
        status: "failed",
        code: "UNCERTAIN",
      });
    }
  });

  it("lets SENT decide only open or unhandled uncertain events", () => {
    expect(sentCanResolve({ status: "pending" })).toBe(true);
    expect(sentCanResolve({ status: "processing" })).toBe(true);
    const uncertain = { status: "failed", lastErrorCode: "UNCERTAIN" } as const;
    expect(sentCanResolve(uncertain)).toBe(true);
    expect(sentCanResolve({ ...uncertain, acknowledgedAt: 1 })).toBe(false);
    expect(
      sentCanResolve({ status: "failed", lastErrorCode: "REJECTED" }),
    ).toBe(false);
    expect(sentCanResolve({ status: "skipped" })).toBe(false);
    expect(sentCanResolve({ status: "sent" })).toBe(false);
  });
});
