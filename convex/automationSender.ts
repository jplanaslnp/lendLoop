import { v, type Infer } from "convex/values";

import { internal } from "./_generated/api";
import { internalAction } from "./_generated/server";
import {
  readDeliveryConfig,
  type DeliveryConfig,
} from "./lib/automationConfig";
import {
  dispatchFailureFor,
  SEND_CONCURRENCY,
  SEND_TIMEOUT_MS,
  type DispatchFailure,
} from "./lib/automationRules";
import { SIGNATURE_HEADER, signBody } from "./lib/webhookSignature";

/**
 * Sends outbox events to n8n in mock mode only (Phase 10). This is the only
 * code that makes requests to n8n, and it sends no email: n8n has to claim
 * each event, and may then run the mock step.
 *
 * A request holds an event ID, an attempt number and a timestamp, and no
 * personal data. Responses aren't read, redirects aren't followed, and
 * nothing is logged (an error message could contain the URL).
 */
const startedValidator = v.object({
  eventId: v.id("automationEvents"),
  attempt: v.number(),
});
type Started = Infer<typeof startedValidator>;

/** How long an access token is valid, like the body's timestamp. */
const ACCESS_TOKEN_SECONDS = 5 * 60;

const encode = (text: string) => new TextEncoder().encode(text);

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

/**
 * A short-lived HS256 JWT for n8n's webhook JWT Auth. n8n can keep request
 * headers for a while, so the secret itself is never sent.
 */
async function accessToken(secret: string, now: number): Promise<string> {
  const header = base64Url(
    encode(JSON.stringify({ alg: "HS256", typ: "JWT" })),
  );
  const payload = base64Url(
    encode(
      JSON.stringify({ exp: Math.floor(now / 1000) + ACCESS_TOKEN_SECONDS }),
    ),
  );
  const unsigned = `${header}.${payload}`;
  const signature = await signBody(secret, encode(unsigned));
  return `${unsigned}.${base64Url(hexToBytes(signature))}`;
}

/**
 * Sends one event. Null means n8n accepted it, or that it's unclear (a
 * timeout or network error): the lock is then kept until it expires.
 */
async function send(
  config: DeliveryConfig,
  { eventId, attempt }: Started,
): Promise<DispatchFailure | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SEND_TIMEOUT_MS);
  try {
    const now = Date.now();
    const body = encode(
      JSON.stringify({
        v: 1,
        environment: config.environment,
        purpose: "dispatch",
        eventId,
        attempt,
        timestamp: now,
      }),
    );
    const response = await fetch(config.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${await accessToken(config.accessSecret, now)}`,
        "Content-Type": "application/json",
        [SIGNATURE_HEADER]: await signBody(config.hmacSecret, body),
      },
      body,
      redirect: "manual",
      signal: controller.signal,
    });
    return dispatchFailureFor(response.status);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Without these, a request could hang, so nothing may start. */
function canTimeOut(): boolean {
  return (
    typeof AbortController === "function" &&
    typeof setTimeout === "function" &&
    typeof clearTimeout === "function"
  );
}

/**
 * Sends one batch that `automation:processBatch` has already locked, a few
 * events at a time, and records all refusals in one mutation. If it never
 * runs, stops partway or has an invalid setting, the locks expire and the
 * events retry.
 */
export const run = internalAction({
  args: { batch: v.array(startedValidator) },
  returns: v.null(),
  handler: async (ctx, { batch }): Promise<null> => {
    const config = readDeliveryConfig(Date.now());
    if (!config || !canTimeOut()) return null;

    const failures: (Started & { code: DispatchFailure })[] = [];
    const queue = [...batch];
    const worker = async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const code = await send(config, next);
        if (code) failures.push({ ...next, code });
      }
    };
    await Promise.all(Array.from({ length: SEND_CONCURRENCY }, worker));

    if (failures.length > 0) {
      await ctx.runMutation(internal.automation.recordDispatchFailures, {
        failures,
      });
    }
    return null;
  },
});
