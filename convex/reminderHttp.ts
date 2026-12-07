import { internal } from "./_generated/api";
import { httpAction } from "./_generated/server";
import { CLOCK_TOLERANCE_MS, readVerified, reply } from "./automationHttp";
import { deliverEmail } from "./emailDelivery";
import {
  parseReminderKey,
  REMINDER_OUTCOMES,
  type ReminderOutcome,
} from "./lib/reminderRules";

/**
 * Signed endpoints for n8n's daily overdue workflow (Phase 11). The size and
 * HMAC checks are shared with convex/automationHttp.ts and run first, then
 * strict JSON. Each body has its own purpose, so one request can't be reused
 * for another endpoint. Answers hold only reminder keys and fixed codes:
 * never names, addresses or content.
 */
type Purpose = "reminders-due" | "reminder-send" | "reminder-result";
type Message = { reminderKey: string; outcome: ReminderOutcome };

const BASE = ["v", "environment", "purpose", "timestamp"];
const FIELDS: Record<Purpose, readonly string[]> = {
  "reminders-due": BASE,
  "reminder-send": [...BASE, "reminderKey"],
  "reminder-result": [...BASE, "reminderKey", "outcome"],
};

function parseBody(bytes: Uint8Array): Map<string, unknown> | null {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed)
      ? new Map<string, unknown>(Object.entries(parsed))
      : null;
  } catch {
    return null;
  }
}

/**
 * The verified message, or the response to send instead. Fields that a
 * purpose doesn't have are returned empty, and its handler never reads them.
 */
async function readMessage(
  request: Request,
  purpose: Purpose,
): Promise<Message | Response> {
  const verified = await readVerified(request);
  if (verified instanceof Response) return verified;
  const body = parseBody(verified.bytes);
  const fields = FIELDS[purpose];
  const invalid = () => reply(400, { code: "INVALID" });
  const timestamp = body?.get("timestamp");
  if (
    !body ||
    body.size !== fields.length ||
    !fields.every((field) => body.has(field)) ||
    body.get("v") !== 1 ||
    body.get("environment") !== verified.environment ||
    body.get("purpose") !== purpose ||
    typeof timestamp !== "number" ||
    !Number.isSafeInteger(timestamp)
  ) {
    return invalid();
  }
  const reminderKey = body.get("reminderKey") ?? "";
  const outcome = fields.includes("outcome")
    ? REMINDER_OUTCOMES.find((value) => value === body.get("outcome"))
    : "RETRYING";
  if (
    typeof reminderKey !== "string" ||
    (fields.includes("reminderKey") && !parseReminderKey(reminderKey)) ||
    !outcome
  ) {
    return invalid();
  }
  if (Math.abs(Date.now() - timestamp) > CLOCK_TOLERANCE_MS) {
    return reply(401, { code: "STALE" });
  }
  return { reminderKey, outcome };
}

export const dueReminders = httpAction(async (ctx, request) => {
  const message = await readMessage(request, "reminders-due");
  if (message instanceof Response) return message;
  const reminderKeys = await ctx.runQuery(internal.reminders.listDue, {
    now: Date.now(),
  });
  return reminderKeys
    ? reply(200, { reminderKeys })
    : reply(409, { code: "REFUSED" });
});

/** Sends one reminder at most once, and answers with what Convex recorded. */
export const sendReminder = httpAction(async (ctx, request) => {
  const message = await readMessage(request, "reminder-send");
  if (message instanceof Response) return message;
  const { reminderKey } = message;
  const reserved = await ctx.runMutation(internal.reminders.reserve, {
    reminderKey,
  });
  if (reserved === "refused") return reply(409, { code: "REFUSED" });
  if ("outcome" in reserved) {
    return reply(200, { reminderKey, outcome: reserved.outcome });
  }
  try {
    await deliverEmail(ctx, reserved);
  } catch {
    // Not logged: an error could contain an address. The lock expires.
  }
  const outcome = await ctx.runQuery(internal.reminders.outcome, {
    reminderKey,
  });
  return reply(200, { reminderKey, outcome: outcome ?? "RETRYING" });
});

export const reportReminder = httpAction(async (ctx, request) => {
  const message = await readMessage(request, "reminder-result");
  if (message instanceof Response) return message;
  const result = await ctx.runMutation(
    internal.reminders.recordReport,
    message,
  );
  return result === "refused"
    ? reply(409, { code: "REFUSED" })
    : reply(200, { result });
});
