import { internal } from "./_generated/api";
import { httpAction } from "./_generated/server";
import { hashAddress } from "./emailDelivery";
import { normalizeEmail, readWebhookConfig } from "./lib/emailConfig";
import { readLimited } from "./lib/requestBody";
import { MESSAGE_ID } from "./lib/resend";
import { verifySvix } from "./lib/svixSignature";

/**
 * Delivery updates from Resend (Phase 10). Without valid settings this
 * answers 404. Order: size, Svix signature over the exact bytes, then JSON;
 * the database is only used after that. Nothing is logged, and the address is
 * only used to make a keyed hash. Updates for other apps or environments on
 * the same Resend account are accepted but ignored, so Resend doesn't retry.
 */
const BODY_MAX_BYTES = 64 * 1024;

type Status =
  | "sent"
  | "delayed"
  | "delivered"
  | "suppressed"
  | "failed"
  | "bounced"
  | "complained";

const STATUSES = new Map<unknown, Status>([
  ["email.sent", "sent"],
  ["email.delivery_delayed", "delayed"],
  ["email.delivered", "delivered"],
  ["email.suppressed", "suppressed"],
  ["email.failed", "failed"],
  ["email.bounced", "bounced"],
  ["email.complained", "complained"],
]);

type Json = Record<string, unknown>;

const asObject = (value: unknown): Json | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Json)
    : null;

export type DeliveryUpdate = {
  eventId: string | null;
  providerMessageId: string;
  status: Status;
  /** Set when this address must not be emailed again. */
  suppress: {
    email: string;
    reason: "bounced" | "complained" | "suppressed";
  } | null;
};

/** The update to record, or null when there's nothing to do. */
export function parseUpdate(
  value: unknown,
  environment: string,
): DeliveryUpdate | null {
  const update = asObject(value);
  const data = asObject(update?.data);
  const tags = asObject(data?.tags);
  const status = STATUSES.get(update?.type);
  if (
    !data ||
    !status ||
    tags?.app !== "lendloop" ||
    tags.environment !== environment ||
    typeof data.email_id !== "string" ||
    !MESSAGE_ID.test(data.email_id)
  ) {
    return null;
  }
  const reason =
    status === "complained" || status === "suppressed"
      ? status
      : // Other bounces (for example a full mailbox) can be temporary.
        status === "bounced" && asObject(data.bounce)?.type === "Permanent"
        ? status
        : null;
  const email =
    Array.isArray(data.to) && data.to.length === 1
      ? normalizeEmail(data.to[0])
      : null;
  return {
    eventId: typeof tags.event_id === "string" ? tags.event_id : null,
    providerMessageId: data.email_id,
    status,
    suppress: reason && email ? { email, reason } : null,
  };
}

const answer = (status: number) =>
  new Response(null, { status, headers: { "Cache-Control": "no-store" } });

export const resendWebhook = httpAction(async (ctx, request) => {
  const config = readWebhookConfig();
  if (!config) return answer(404);
  const bytes = await readLimited(request, BODY_MAX_BYTES);
  if (bytes === "too_large") return answer(413);
  const { secret, hashSecret, environment } = config;
  if (!(await verifySvix(secret, request.headers, bytes, Date.now()))) {
    return answer(401);
  }
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return answer(400);
  }
  const update = parseUpdate(value, environment);
  if (update) {
    const { suppress, ...rest } = update;
    await ctx.runMutation(internal.emailDelivery.recordDelivery, {
      ...rest,
      suppress: suppress && {
        addressHash: await hashAddress(hashSecret, suppress.email),
        reason: suppress.reason,
      },
    });
  }
  return answer(200);
});
