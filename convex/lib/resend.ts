import type { ProviderConfig } from "./emailConfig";
import { requestJson } from "./httpJson";

/** Sends one email through Resend and explains the answer. */
export type EmailMessage = {
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
};

export type SendOutcome =
  /** Resend accepted it (or had already accepted the same request). */
  | { outcome: "SENT"; providerMessageId: string }
  | {
      outcome:
        /** Certainly not sent; a quick retry may work. */
        | "TEMPORARY"
        /** Certainly not sent: the account's quota is used up. */
        | "PROVIDER_LIMIT"
        /** Certainly not sent: the key, sender or domain needs fixing. */
        | "SETUP_ERROR"
        /** Certainly not sent, and never will be as it is. */
        | "REJECTED"
        /** May have been sent: only retried with the same key and content. */
        | "UNKNOWN"
        /** This key was already used with other content: never retried. */
        | "CONFLICT";
    };

const URL_VALUE = "https://api.resend.com/emails";
const TIMEOUT_MS = 5_000;
export const MESSAGE_ID = /^[A-Za-z0-9-]{1,64}$/;

/** Fixed for each event, so Resend sends it at most once in 24 hours. */
export const idempotencyKeyFor = (eventId: string) =>
  `lendloop-event-${eventId}`;

/** https://resend.com/docs/api-reference/errors (checked 2026-11-30) */
export function outcomeFor(status: number, body: unknown): SendOutcome {
  const field = (name: "id" | "name") => {
    const value =
      typeof body === "object" && body !== null
        ? (body as Record<string, unknown>)[name]
        : undefined;
    return typeof value === "string" ? value : "";
  };
  if (status === 200) {
    const id = field("id");
    return MESSAGE_ID.test(id)
      ? { outcome: "SENT", providerMessageId: id }
      : { outcome: "UNKNOWN" };
  }
  const name = field("name");
  switch (status) {
    case 400:
    case 422:
      return { outcome: "REJECTED" };
    case 401:
    case 403:
    case 404:
    case 405:
      return { outcome: "SETUP_ERROR" };
    case 409:
      // Another 409 means the first request may still be running.
      return {
        outcome: name === "invalid_idempotent_request" ? "CONFLICT" : "UNKNOWN",
      };
    case 429:
      return {
        outcome: name.endsWith("_quota_exceeded")
          ? "PROVIDER_LIMIT"
          : "TEMPORARY",
      };
    default:
      return { outcome: "UNKNOWN" };
  }
}

export async function sendEmail(
  config: Pick<ProviderConfig, "apiKey" | "environment">,
  message: EmailMessage,
  options: { idempotencyKey: string; eventId?: string },
): Promise<SendOutcome> {
  const answer = await requestJson(
    URL_VALUE,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": options.idempotencyKey,
      },
      // Everything in this body must be the same on every retry.
      body: JSON.stringify({
        from: message.from,
        to: [message.to],
        subject: message.subject,
        text: message.text,
        html: message.html,
        // Returned in webhooks. Only an ID, never personal data.
        tags: [
          { name: "app", value: "lendloop" },
          { name: "environment", value: config.environment },
          ...(options.eventId
            ? [{ name: "event_id", value: options.eventId }]
            : []),
        ],
      }),
    },
    TIMEOUT_MS,
  );
  return answer
    ? outcomeFor(answer.status, answer.body)
    : { outcome: "UNKNOWN" };
}
