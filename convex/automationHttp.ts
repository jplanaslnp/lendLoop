import { internal } from "./_generated/api";
import { httpAction } from "./_generated/server";
import { readEndpointConfig, readHealthToken } from "./lib/automationConfig";
import { MAX_ATTEMPTS } from "./lib/automationRules";
import { readLimited } from "./lib/requestBody";
import {
  SIGNATURE_HEADER,
  tokensMatch,
  verifyBody,
} from "./lib/webhookSignature";

/**
 * Incoming endpoints for n8n and an uptime monitor (Phase 10). Without
 * valid settings they answer 404. n8n only takes part in mock mode: in
 * real-email mode its claims are refused, and it can't report a result.
 *
 * Claims and results are checked in this order: size, HMAC over the exact
 * bytes, then strict JSON. The database is only used after that. Answers are
 * fixed codes without CORS or caching, and nothing is logged.
 */
const BODY_MAX_BYTES = 4096;
export const CLOCK_TOLERANCE_MS = 5 * 60_000;
const EVENT_ID = /^[A-Za-z0-9_]{1,64}$/;
const OUTCOMES = ["SENT", "TEMPORARY", "REJECTED", "UNKNOWN"] as const;
const HEADERS = { "Cache-Control": "no-store" };

type Outcome = (typeof OUTCOMES)[number];
type Purpose = "claim" | "result";
type Message = { eventId: string; attempt: number; outcome: Outcome | null };

export function reply(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...HEADERS, "Content-Type": "application/json" },
  });
}

function empty(status: number) {
  return new Response(null, { status, headers: HEADERS });
}

const FIELDS: Record<Purpose, readonly string[]> = {
  claim: ["v", "environment", "purpose", "eventId", "attempt", "timestamp"],
  result: [
    "v",
    "environment",
    "purpose",
    "eventId",
    "attempt",
    "timestamp",
    "outcome",
  ],
};

function isOutcome(value: unknown): value is Outcome {
  return OUTCOMES.some((outcome) => outcome === value);
}

/** The message, if it has exactly the expected fields and values. */
function parseMessage(
  bytes: Uint8Array,
  purpose: Purpose,
  environment: string,
  now: number,
): Message | "INVALID" | "STALE" {
  let parsed: unknown;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    parsed = JSON.parse(text);
  } catch {
    return "INVALID";
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return "INVALID";
  }
  const message = new Map<string, unknown>(Object.entries(parsed));
  const fields = FIELDS[purpose];
  if (
    message.size !== fields.length ||
    !fields.every((field) => message.has(field))
  ) {
    return "INVALID";
  }
  const eventId = message.get("eventId");
  const attempt = message.get("attempt");
  const timestamp = message.get("timestamp");
  const outcome = message.get("outcome");
  if (
    message.get("v") !== 1 ||
    message.get("environment") !== environment ||
    message.get("purpose") !== purpose ||
    typeof eventId !== "string" ||
    !EVENT_ID.test(eventId) ||
    typeof attempt !== "number" ||
    !Number.isInteger(attempt) ||
    attempt < 1 ||
    attempt > MAX_ATTEMPTS ||
    typeof timestamp !== "number" ||
    !Number.isSafeInteger(timestamp)
  ) {
    return "INVALID";
  }
  if (purpose === "result" && !isOutcome(outcome)) return "INVALID";
  if (Math.abs(now - timestamp) > CLOCK_TOLERANCE_MS) return "STALE";
  return { eventId, attempt, outcome: isOutcome(outcome) ? outcome : null };
}

/**
 * The exact bytes of a correctly signed request, or the response to send
 * instead. Also used by convex/reminderHttp.ts (Phase 11).
 */
export async function readVerified(
  request: Request,
): Promise<{ bytes: Uint8Array<ArrayBuffer>; environment: string } | Response> {
  const config = readEndpointConfig();
  if (!config) return empty(404);
  const bytes = await readLimited(request, BODY_MAX_BYTES);
  if (bytes === "too_large") return reply(413, { code: "TOO_LARGE" });
  const signature = request.headers.get(SIGNATURE_HEADER);
  if (!(await verifyBody(config.secret, bytes, signature))) {
    return reply(401, { code: "UNAUTHORIZED" });
  }
  return { bytes, environment: config.environment };
}

/** A verified message, or the response to send instead. */
async function readMessage(
  request: Request,
  purpose: Purpose,
): Promise<Message | Response> {
  const verified = await readVerified(request);
  if (verified instanceof Response) return verified;
  const { bytes, environment } = verified;
  const message = parseMessage(bytes, purpose, environment, Date.now());
  if (message === "INVALID") return reply(400, { code: "INVALID" });
  if (message === "STALE") return reply(401, { code: "STALE" });
  return message;
}

export const claimEvent = httpAction(async (ctx, request) => {
  const message = await readMessage(request, "claim");
  if (message instanceof Response) return message;
  const result = await ctx.runMutation(internal.automation.claim, {
    eventId: message.eventId,
    attempt: message.attempt,
  });
  return result === "refused"
    ? reply(409, { code: "REFUSED" })
    : reply(200, { result });
});

export const reportResult = httpAction(async (ctx, request) => {
  const message = await readMessage(request, "result");
  if (message instanceof Response) return message;
  if (message.outcome === null) return reply(400, { code: "INVALID" });
  const result = await ctx.runMutation(internal.automation.recordResult, {
    eventId: message.eventId,
    attempt: message.attempt,
    outcome: message.outcome,
  });
  return result === "refused"
    ? reply(409, { code: "REFUSED" })
    : reply(200, { result });
});

/** 200 when healthy, 503 otherwise; never any details. */
export const health = httpAction(async (ctx, request) => {
  const token = readHealthToken();
  if (!token) return empty(404);
  const provided = request.headers.get("Authorization") ?? "";
  if (!(await tokensMatch(provided, `Bearer ${token}`))) return empty(401);
  const healthy = await ctx.runQuery(internal.automation.healthy, {
    now: Date.now(),
  });
  return empty(healthy ? 200 : 503);
});
