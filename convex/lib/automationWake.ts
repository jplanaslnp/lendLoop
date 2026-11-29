import { internal } from "../_generated/api";
import type { MutationCtx } from "../_generated/server";

import { canDeliver } from "./automationConfig";
import { WAKE_DELAY_MS } from "./automationRules";

/** After this, a wake-up that hasn't run is replaced. */
const OVERDUE_MS = 30_000;

/**
 * Makes sure delivery runs at `wantedAt` or soon after, with one shared
 * scheduled job instead of a timer or a job per event. An earlier wake-up is
 * kept; a later one is replaced. The job is a mutation, which Convex runs
 * exactly once, and it's scheduled in the caller's transaction.
 *
 * While delivery is off this does nothing and reads nothing, so a pause
 * costs no calls. Two changes at the same moment can conflict on the shared
 * row; Convex then retries one of them.
 */
export async function requestWake(
  ctx: MutationCtx,
  wantedAt: number,
): Promise<void> {
  const now = Date.now();
  if (!canDeliver(now)) return;
  const at = Math.max(wantedAt, now + WAKE_DELAY_MS);
  const current = await ctx.db.query("automationWake").first();
  if (current) {
    if (current.at <= at && current.at > now - OVERDUE_MS) return;
    // Only a job that hasn't started can be cancelled.
    if (current.at > now) await ctx.scheduler.cancel(current.jobId);
  }
  const jobId = await ctx.scheduler.runAt(
    at,
    internal.automation.processBatch,
    {},
  );
  if (current) await ctx.db.patch(current._id, { at, jobId });
  else await ctx.db.insert("automationWake", { at, jobId });
}

/** Forgets a wake-up that is due, because delivery is running now. */
export async function clearDueWake(
  ctx: MutationCtx,
  now: number,
): Promise<void> {
  const current = await ctx.db.query("automationWake").first();
  if (current && current.at <= now) await ctx.db.delete(current._id);
}
