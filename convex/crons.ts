import { cronJobs } from "convex/server";

import { internal } from "./_generated/api";

const crons = cronJobs();

/** Removes photos that were uploaded but never published (after 24 h). */
crons.daily(
  "delete unpublished photo uploads",
  { hourUTC: 3, minuteUTC: 17 },
  internal.uploads.cleanupPendingUploads,
  {},
);

// Borrowed loans whose due date has passed become overdue (Phase 8).
crons.hourly(
  "mark overdue loans",
  { minuteUTC: 5 },
  internal.loans.markOverdueLoans,
  {},
);

// Backup only: delivery normally starts from one shared wake-up (Phase 10,
// convex/lib/automationWake.ts). While delivery is off, this does nothing.
crons.hourly(
  "check notification delivery",
  { minuteUTC: 23 },
  internal.automation.processBatch,
  {},
);

// Deletes old outbox events after 90 days, even while delivery is off.
crons.daily(
  "clean up notification events",
  { hourUTC: 3, minuteUTC: 37 },
  internal.automation.cleanup,
  {},
);

export default crons;
