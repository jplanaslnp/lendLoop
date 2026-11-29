import { ConvexError, v } from "convex/values";

import { internal } from "./_generated/api";
import { internalAction } from "./_generated/server";
import { hashAddress } from "./emailDelivery";
import { parseAppUrl } from "./lib/automationConfig";
import {
  emailEnv,
  normalizeEmail,
  readProviderConfig,
  type ProviderConfig,
} from "./lib/emailConfig";
import { renderNotification } from "./lib/notificationTemplates";
import { sendEmail } from "./lib/resend";
import { notificationKindValidator } from "./schema";

/**
 * Operator tools for testing real email in development (Phase 10). Run with
 * deploy access. They only use made-up loan details, and can only email the
 * first address in EMAIL_TEST_RECIPIENTS or Resend's own test addresses.
 * They work in mock mode too, and skip the outbox and Clerk.
 */
const SIMULATIONS = {
  delivered: "delivered@resend.dev",
  bounced: "bounced@resend.dev",
  complained: "complained@resend.dev",
  suppressed: "suppressed@resend.dev",
} as const;

const PAUSE_MS = 250;

function providerOrThrow(): ProviderConfig {
  const provider = readProviderConfig();
  if (!provider) {
    throw new ConvexError({
      code: "EMAIL_SETTINGS_INVALID",
      message: "The email settings are missing or invalid.",
    });
  }
  return provider;
}

/**
 * Sends one sample of each kind. Use a new `run` name for new emails: the
 * same name with the same content is never sent twice within 24 hours.
 */
export const sendSamples = internalAction({
  args: {
    run: v.string(),
    kinds: v.array(notificationKindValidator),
    simulate: v.optional(
      v.union(
        v.literal("delivered"),
        v.literal("bounced"),
        v.literal("complained"),
        v.literal("suppressed"),
      ),
    ),
  },
  returns: v.array(v.object({ kind: v.string(), outcome: v.string() })),
  handler: async (_ctx, { run, kinds, simulate }) => {
    const provider = providerOrThrow();
    const appUrl = parseAppUrl(emailEnv().APP_PUBLIC_URL);
    const to = simulate ? SIMULATIONS[simulate] : provider.testRecipients[0];
    if (!appUrl || !to || !/^[a-z0-9-]{1,40}$/.test(run)) {
      throw new ConvexError({
        code: "INVALID",
        message: "Check APP_PUBLIC_URL and the run name.",
      });
    }
    const results = [];
    for (const kind of new Set(kinds)) {
      if (results.length > 0) {
        await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
      }
      const { outcome } = await sendEmail(
        provider,
        {
          from: provider.from,
          to,
          ...renderNotification({
            kind,
            itemName: "Sample Step Ladder",
            startDate: "2027-01-11",
            endDate: "2027-01-14",
            appUrl,
          }),
        },
        {
          idempotencyKey: `lendloop-sample-${run}-${simulate ?? "real"}-${kind}`,
        },
      );
      results.push({ kind, outcome });
    }
    return results;
  },
});

/** Lets an address be emailed again after a bounce or complaint. */
export const unsuppress = internalAction({
  args: { email: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args): Promise<boolean> => {
    const { hashSecret } = providerOrThrow();
    const email = normalizeEmail(args.email);
    if (!email) return false;
    return ctx.runMutation(internal.emailDelivery.removeSuppression, {
      addressHash: await hashAddress(hashSecret, email),
    });
  },
});
