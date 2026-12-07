import { v, type Infer } from "convex/values";

import { internal } from "./_generated/api";
import {
  internalAction,
  internalMutation,
  type ActionCtx,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { readAutomationConfig } from "./lib/automationConfig";
import {
  deliveryDeadline,
  EMAIL_CONCURRENCY,
  EMAIL_DAILY_LIMIT,
  EMAIL_LIMIT_WINDOW_MS,
  EMAIL_RECIPIENT_LIMIT,
  sentCanResolve,
  type Closing,
} from "./lib/automationRules";
import {
  claimableEvent,
  close,
  findPayload,
  markClaimed,
  markSent,
  modeChanged,
  problemWith,
  retryOrClose,
  type AutomationEvent,
} from "./lib/automationState";
import { findVerifiedEmail } from "./lib/clerkEmail";
import { canEmail, readClerkKey, readProviderConfig } from "./lib/emailConfig";
import { renderNotification } from "./lib/notificationTemplates";
import { idempotencyKeyFor, sendEmail } from "./lib/resend";
import { signBody } from "./lib/webhookSignature";

/**
 * Real email (Phase 10), sent by Convex without n8n: `sendBatch` gets the
 * events that `automation:processBatch` locked. For each event, in order:
 *
 *   prepare (checks) -> Clerk (address) -> begin (checks again, claims and
 *   freezes the email) -> Resend -> finish (result)
 *
 * The claim is saved before Resend is called. If anything stops after that,
 * the email may have been sent, so every retry uses the same content and
 * idempotency key, and only within 23 hours (Resend keeps keys for 24).
 * Pause delivery and let open events finish before changing the Resend
 * account: its keys don't carry over.
 */
type Attempt = { eventId: string; attempt: number };
const attemptArgs = { eventId: v.string(), attempt: v.number() };

/** The address as a keyed hash, so suppressions never store it. */
export function hashAddress(secret: string, email: string): Promise<string> {
  return signBody(secret, new TextEncoder().encode(email));
}

/** The checks `prepare` and `begin` share. */
async function checkAttempt(
  ctx: QueryCtx,
  { eventId, attempt }: Attempt,
  now: number,
) {
  const config = readAutomationConfig(now);
  if (!config.enabled || config.mode !== "resend" || !config.appUrl) {
    return null;
  }
  const event = await claimableEvent(ctx, eventId, attempt, now);
  if (!event) return null;
  const stop = (problem: Closing) => ({ event, problem });
  if (now >= deliveryDeadline(event)) {
    return stop({ status: "failed", code: "EXPIRED" });
  }
  if (modeChanged(event, "resend")) {
    return stop({ status: "failed", code: "MODE_CHANGED" });
  }
  const checked = await problemWith(ctx, event, config.startAt);
  if ("problem" in checked) return stop(checked.problem);
  return { event, appUrl: config.appUrl, ...checked };
}

export const prepare = internalMutation({
  args: attemptArgs,
  returns: v.union(
    v.literal("stop"),
    v.literal("refused"),
    v.object({ clerkId: v.string() }),
  ),
  handler: async (ctx, args) => {
    const now = Date.now();
    const checked = await checkAttempt(ctx, args, now);
    if (!checked) return "refused";
    if ("problem" in checked) {
      await close(ctx, checked.event, checked.problem, now);
      return "stop";
    }
    return { clerkId: checked.recipient.clerkId };
  },
});

const lookupValidator = v.union(
  v.object({ email: v.string(), addressHash: v.string() }),
  v.object({
    code: v.union(
      v.literal("NO_EMAIL"),
      v.literal("RECIPIENT_MISSING"),
      v.literal("RECIPIENT_DISABLED"),
      v.literal("LOOKUP_FAILED"),
      v.literal("SETUP_ERROR"),
    ),
  }),
);

/**
 * Checks everything again with the address, then uses up the attempt's only
 * claim and returns the frozen email. Nothing is sent unless this commits.
 */
export const begin = internalMutation({
  args: { ...attemptArgs, lookup: lookupValidator },
  returns: v.union(
    v.literal("stop"),
    v.literal("refused"),
    v.object({
      from: v.string(),
      to: v.string(),
      subject: v.string(),
      text: v.string(),
      html: v.string(),
    }),
  ),
  handler: async (ctx, { lookup, ...args }) => {
    const now = Date.now();
    const checked = await checkAttempt(ctx, args, now);
    const provider = readProviderConfig();
    if (!checked || !provider) return "refused";
    const { event } = checked;
    const stop = async (problem: Closing) => {
      await close(ctx, event, problem, now);
      return "stop" as const;
    };
    if ("problem" in checked) return stop(checked.problem);

    if ("code" in lookup) {
      if (lookup.code === "LOOKUP_FAILED" || lookup.code === "SETUP_ERROR") {
        await retryOrClose(ctx, event, lookup.code, now);
        return "stop";
      }
      return stop({ status: "skipped", code: lookup.code });
    }
    const { email: to, addressHash } = lookup;
    if (!canEmail(provider, to)) {
      return stop({ status: "skipped", code: "NOT_ALLOWED" });
    }
    if (await findSuppression(ctx, addressHash)) {
      return stop({ status: "skipped", code: "SUPPRESSED" });
    }

    let payload = await findPayload(ctx, event._id);
    if (event.firstClaimedAt !== undefined) {
      // Content must not change between attempts, so it's never rebuilt.
      if (!payload?.to || !payload.from) {
        return stop({ status: "failed", code: "PAYLOAD_MISSING" });
      }
      if (payload.to !== to) {
        return stop({ status: "failed", code: "RECIPIENT_CHANGED" });
      }
    } else {
      const limit = await reachedLimit(ctx, event, now);
      if (limit === "RECIPIENT_LIMIT") {
        return stop({ status: "skipped", code: limit });
      }
      if (limit) {
        await retryOrClose(ctx, event, limit, now);
        return "stop";
      }
      const payloadId = await ctx.db.insert("automationPayloads", {
        eventId: event._id,
        from: provider.from,
        to,
        ...renderNotification({
          kind: event.kind,
          itemName: checked.listing.name,
          startDate: checked.request.startDate,
          endDate: checked.request.endDate,
          appUrl: checked.appUrl,
        }),
        createdAt: now,
      });
      payload = await ctx.db.get(payloadId);
    }
    if (!payload?.from) throw new Error("The email wasn't saved.");
    await markClaimed(ctx, event, args.attempt, "resend", now);
    const { from, subject, text, html } = payload;
    return { from, to, subject, text, html };
  },
});

/** Counts first claims in the last 24 hours, so retries don't count twice. */
async function reachedLimit(
  ctx: QueryCtx,
  event: AutomationEvent,
  now: number,
): Promise<"RECIPIENT_LIMIT" | "DAILY_LIMIT" | null> {
  const since = now - EMAIL_LIMIT_WINDOW_MS;
  const toRecipient = await ctx.db
    .query("automationEvents")
    .withIndex("by_recipient_and_mode_and_firstClaimedAt", (q) =>
      q
        .eq("recipientUserId", event.recipientUserId)
        .eq("deliveryMode", "resend")
        .gt("firstClaimedAt", since),
    )
    .take(EMAIL_RECIPIENT_LIMIT);
  if (toRecipient.length >= EMAIL_RECIPIENT_LIMIT) return "RECIPIENT_LIMIT";
  const all = await ctx.db
    .query("automationEvents")
    .withIndex("by_deliveryMode_and_firstClaimedAt", (q) =>
      q.eq("deliveryMode", "resend").gt("firstClaimedAt", since),
    )
    .take(EMAIL_DAILY_LIMIT);
  return all.length >= EMAIL_DAILY_LIMIT ? "DAILY_LIMIT" : null;
}

const outcomeValidator = v.union(
  v.object({ outcome: v.literal("SENT"), providerMessageId: v.string() }),
  v.object({
    outcome: v.union(
      v.literal("TEMPORARY"),
      v.literal("PROVIDER_LIMIT"),
      v.literal("SETUP_ERROR"),
      v.literal("REJECTED"),
      v.literal("UNKNOWN"),
      v.literal("CONFLICT"),
    ),
  }),
);

/** Records Resend's answer, even while delivery is paused. */
export const finish = internalMutation({
  args: { ...attemptArgs, result: outcomeValidator },
  returns: v.null(),
  handler: async (ctx, { eventId, attempt, result }) => {
    const now = Date.now();
    const id = ctx.db.normalizeId("automationEvents", eventId);
    const event = id ? await ctx.db.get(id) : null;
    if (
      !event ||
      event.deliveryMode !== "resend" ||
      !event.claimedAttempts?.includes(attempt)
    ) {
      return null;
    }
    if (result.outcome === "SENT") {
      await confirmAccepted(ctx, event, result.providerMessageId, now);
      return null;
    }
    if (event.status !== "processing" || event.attemptCount !== attempt) {
      return null;
    }
    const failed = { status: "failed", code: "REJECTED" } as const;
    switch (result.outcome) {
      case "REJECTED":
        await close(ctx, event, failed, now);
        break;
      case "CONFLICT":
        // An earlier request with this key exists, so it may have been sent.
        await close(ctx, { ...event, mayHaveSent: true }, failed, now);
        break;
      case "UNKNOWN":
        await retryOrClose(
          ctx,
          { ...event, mayHaveSent: true },
          "UNKNOWN",
          now,
        );
        break;
      default:
        await retryOrClose(ctx, event, result.outcome, now);
    }
    return null;
  },
});

/**
 * Resend accepted the email, according to its answer or a signed webhook.
 * That settles the event unless an operator already handled it.
 */
async function confirmAccepted(
  ctx: MutationCtx,
  event: AutomationEvent,
  providerMessageId: string,
  now: number,
): Promise<void> {
  if (sentCanResolve(event)) {
    await markSent(ctx, event, now, providerMessageId);
  } else if (event.providerMessageId === undefined) {
    await ctx.db.patch(event._id, { providerMessageId, updatedAt: now });
  }
}

/** Sends one locked event's email (see the top of this file). */
export async function deliverEmail(
  ctx: ActionCtx,
  attempt: Attempt,
): Promise<void> {
  const provider = readProviderConfig();
  const clerkKey = readClerkKey();
  if (!provider || !clerkKey) return;

  const prepared = await ctx.runMutation(
    internal.emailDelivery.prepare,
    attempt,
  );
  if (typeof prepared === "string") return;

  const found = await findVerifiedEmail(clerkKey, prepared.clerkId);
  const lookup: Infer<typeof lookupValidator> =
    "email" in found
      ? {
          email: found.email,
          addressHash: await hashAddress(provider.hashSecret, found.email),
        }
      : found;
  const message = await ctx.runMutation(internal.emailDelivery.begin, {
    ...attempt,
    lookup,
  });
  if (typeof message === "string") return;

  const result = await sendEmail(provider, message, {
    idempotencyKey: idempotencyKeyFor(attempt.eventId),
    eventId: attempt.eventId,
  });
  await ctx.runMutation(internal.emailDelivery.finish, { ...attempt, result });
}

/**
 * Sends one batch, a few emails at a time. If one fails unexpectedly, the
 * others continue. If it never runs or stops partway, the locks expire and
 * the events retry safely.
 */
export const sendBatch = internalAction({
  args: {
    batch: v.array(
      v.object({ eventId: v.id("automationEvents"), attempt: v.number() }),
    ),
  },
  returns: v.null(),
  handler: async (ctx, { batch }): Promise<null> => {
    const queue = [...batch];
    const worker = async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        try {
          await deliverEmail(ctx, next);
        } catch {
          // Not logged: an error could contain an address. The lock expires.
        }
      }
    };
    await Promise.all(Array.from({ length: EMAIL_CONCURRENCY }, worker));
    return null;
  },
});

// ------------------------------------------------------ delivery updates

function findSuppression(ctx: QueryCtx, addressHash: string) {
  return ctx.db
    .query("emailSuppressions")
    .withIndex("by_addressHash", (q) => q.eq("addressHash", addressHash))
    .first();
}

/** Updates can be late or out of order: only a higher rank replaces one. */
const RANK = {
  sent: 1,
  delayed: 2,
  delivered: 3,
  suppressed: 4,
  failed: 4,
  bounced: 4,
  complained: 5,
} as const;
type DeliveryStatus = keyof typeof RANK;
const PROBLEMS: readonly DeliveryStatus[] = [
  "suppressed",
  "failed",
  "bounced",
  "complained",
];

/**
 * Records one verified Resend webhook (convex/emailWebhook.ts). Repeats
 * change nothing. `suppress` stops further email to that address.
 */
export const recordDelivery = internalMutation({
  args: {
    eventId: v.union(v.string(), v.null()),
    providerMessageId: v.string(),
    status: v.union(
      v.literal("sent"),
      v.literal("delayed"),
      v.literal("delivered"),
      v.literal("suppressed"),
      v.literal("failed"),
      v.literal("bounced"),
      v.literal("complained"),
    ),
    suppress: v.union(
      v.null(),
      v.object({
        addressHash: v.string(),
        reason: v.union(
          v.literal("bounced"),
          v.literal("complained"),
          v.literal("suppressed"),
        ),
      }),
    ),
  },
  returns: v.null(),
  handler: async (ctx, { eventId, providerMessageId, status, suppress }) => {
    const now = Date.now();
    if (suppress && !(await findSuppression(ctx, suppress.addressHash))) {
      await ctx.db.insert("emailSuppressions", { ...suppress, createdAt: now });
    }

    const id = eventId ? ctx.db.normalizeId("automationEvents", eventId) : null;
    const event = id ? await ctx.db.get(id) : null;
    if (
      !event ||
      event.deliveryMode !== "resend" ||
      (event.providerMessageId !== undefined &&
        event.providerMessageId !== providerMessageId)
    ) {
      return null;
    }
    await confirmAccepted(ctx, event, providerMessageId, now);
    const previous = event.deliveryStatus;
    if (previous === undefined || RANK[status] > RANK[previous]) {
      await ctx.db.patch(event._id, {
        deliveryStatus: status,
        ...(PROBLEMS.includes(status) && event.deliveryProblemAt === undefined
          ? { deliveryProblemAt: now }
          : {}),
        updatedAt: now,
      });
    }
    return null;
  },
});

/** Lets an address be emailed again. Returns whether it was suppressed. */
export const removeSuppression = internalMutation({
  args: { addressHash: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { addressHash }) => {
    const row = await findSuppression(ctx, addressHash);
    if (row) await ctx.db.delete(row._id);
    return row !== null;
  },
});
