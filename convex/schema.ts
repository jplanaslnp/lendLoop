import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

/**
 * LendLoop data model (docs/05_DATABASE_SCHEMA.md). Phase 4 created every
 * table; Phase 5 reads listings (public and member views); Phase 6 lets
 * members create, edit and archive their own listings with uploaded photos;
 * Phase 7 creates pending borrow requests; Phase 8 adds approval, pickup,
 * return, overdue and the append-only `requestEvents` history
 * (docs/DECISIONS.md).
 */

export const roleValidator = v.union(v.literal("user"), v.literal("admin"));

export const categoryValidator = v.union(
  v.literal("home"),
  v.literal("garden"),
  v.literal("sports"),
  v.literal("camping"),
  v.literal("electronics"),
  v.literal("cleaning"),
  v.literal("party"),
  v.literal("diy"),
  v.literal("kids"),
  v.literal("books"),
);

export const conditionValidator = v.union(
  v.literal("new"),
  v.literal("like_new"),
  v.literal("good"),
  v.literal("fair"),
);

export const listingStatusValidator = v.union(
  v.literal("active"),
  v.literal("removed"),
  v.literal("archived"),
);

export const requestActorValidator = v.union(
  v.literal("borrower"),
  v.literal("owner"),
  v.literal("system"),
);

export const requestReasonValidator = v.union(
  v.literal("dates_taken"),
  v.literal("listing_archived"),
  v.literal("listing_removed"),
  v.literal("due_date_passed"),
);

/** Why the system cancelled a request (owner archive / admin removal). */
export const cancelReasonValidator = v.union(
  v.literal("listing_archived"),
  v.literal("listing_removed"),
);

export const auditActionValidator = v.union(
  v.literal("listing_removed"),
  v.literal("trusted_lender_granted"),
  v.literal("trusted_lender_revoked"),
  v.literal("admin_role_granted"),
  v.literal("admin_role_revoked"),
);

export const borrowStatusValidator = v.union(
  v.literal("pending"),
  v.literal("approved"),
  v.literal("ready_for_pickup"),
  v.literal("borrowed"),
  v.literal("overdue"),
  v.literal("return_pending"),
  v.literal("returned"),
  v.literal("declined"),
  v.literal("cancelled"),
);

/** What an outbox event tells its recipient (convex/lib/notifications.ts). */
export const notificationKindValidator = v.union(
  v.literal("request_created"),
  v.literal("request_approved"),
  v.literal("request_declined"),
  v.literal("request_dates_taken"),
  v.literal("ready_for_pickup"),
  v.literal("pickup_confirmed"),
  v.literal("return_marked"),
  v.literal("return_confirmed"),
  v.literal("cancelled_by_borrower"),
  v.literal("cancelled_by_owner"),
  v.literal("listing_unavailable"),
  // Daily reminder to the borrower (Phase 11).
  v.literal("overdue_reminder"),
);

/** Every code an outbox event can record; never a raw error message. */
export const automationCodeValidator = v.union(
  // Deliberately not sent.
  v.literal("BEFORE_ACTIVATION"),
  v.literal("SUPERSEDED"),
  v.literal("RECIPIENT_MISSING"),
  v.literal("RECIPIENT_DISABLED"),
  v.literal("RECIPIENT_DEMO"),
  v.literal("OPERATOR_CANCELLED"),
  v.literal("NO_EMAIL"),
  v.literal("NOT_ALLOWED"),
  v.literal("SUPPRESSED"),
  v.literal("RECIPIENT_LIMIT"),
  v.literal("REMINDERS_OFF"),
  // Failed.
  v.literal("RECIPIENT_CHANGED"),
  v.literal("MODE_CHANGED"),
  v.literal("MISMATCH"),
  v.literal("PAYLOAD_MISSING"),
  v.literal("REJECTED"),
  v.literal("EXPIRED"),
  v.literal("ATTEMPTS_USED"),
  v.literal("UNCERTAIN"),
  // Waiting for a retry.
  v.literal("TEMPORARY"),
  v.literal("UNKNOWN"),
  v.literal("LOCK_EXPIRED"),
  v.literal("DISPATCH_FAILED"),
  v.literal("SETUP_ERROR"),
  v.literal("LOOKUP_FAILED"),
  v.literal("DAILY_LIMIT"),
  v.literal("PROVIDER_LIMIT"),
);

/** What Resend last reported about an email it accepted. */
export const deliveryStatusValidator = v.union(
  v.literal("sent"),
  v.literal("delayed"),
  v.literal("delivered"),
  v.literal("suppressed"),
  v.literal("failed"),
  v.literal("bounced"),
  v.literal("complained"),
);

/** Why an operator handled a failed event. */
export const operatorReasonValidator = v.union(
  v.literal("setup_fixed"),
  v.literal("confirmed_not_sent"),
  v.literal("confirmed_sent"),
  v.literal("no_longer_needed"),
);

export default defineSchema({
  /** Application profile keyed by the Clerk subject (`sub`). */
  users: defineTable({
    clerkId: v.string(),
    name: v.string(),
    /** Verified primary email from the Clerk token, when Clerk provides it. */
    email: v.optional(v.string()),
    /** Never settable by clients; defaults to "user". */
    role: roleValidator,
    /** Admin-controlled only. */
    isTrustedLender: v.boolean(),
    createdAt: v.number(),
    updatedAt: v.number(),
    disabledAt: v.optional(v.number()),
    /** Avatar path or URL, shown to signed-in members only. */
    imageUrl: v.optional(v.string()),
    /**
     * Set only on fictional development seed users (convex/seed.ts). Such
     * rows are never treated as a signed-in identity (convex/lib/auth.ts).
     */
    seedKey: v.optional(v.string()),
    /**
     * Random, unique and permanent code for the profile link
     * (convex/lib/profileLinks.ts). Set by the server when a member signs
     * in; seed users have none. Not a secret.
     */
    profileCode: v.optional(v.string()),
    /**
     * When this member last opened Borrowing / Lending. Notifications for
     * them created later light the dot on that tab (convex/activity.ts).
     */
    borrowingSeenAt: v.optional(v.number()),
    lendingSeenAt: v.optional(v.number()),
  })
    .index("by_clerkId", ["clerkId"])
    .index("by_profileCode", ["profileCode"])
    .index("by_seedKey", ["seedKey"])
    // Phase 9: real (seedKey undefined) users, optionally trusted only.
    .index("by_seedKey_and_isTrustedLender", ["seedKey", "isTrustedLender"])
    .searchIndex("search_name", { searchField: "name" }),

  listings: defineTable({
    ownerId: v.id("users"),
    name: v.string(),
    category: categoryValidator,
    condition: conditionValidator,
    description: v.string(),
    /** Longer text for the product page; falls back to `description`. */
    longDescription: v.optional(v.string()),
    conditionNote: v.optional(v.string()),
    /** Optional item facts shown on the product page (e.g. Brand, Model). */
    details: v.optional(
      v.array(v.object({ label: v.string(), value: v.string() })),
    ),
    /**
     * Approximate area only, e.g. "Patershol, Gent". Public. Never an
     * address, building, floor or door (docs/DECISIONS.md, Phase 5).
     */
    locationLabel: v.string(),
    /** Photos bundled with the app (`/images/...`), used by seed data. */
    photos: v.optional(
      v.array(v.object({ path: v.string(), label: v.string() })),
    ),
    status: listingStatusValidator,
    createdAt: v.number(),
    updatedAt: v.number(),
    /** Uploaded photos in display order (main photo first). */
    imageStorageIds: v.optional(v.array(v.id("_storage"))),
    /** Set when the owner deletes the listing (status "archived"). */
    archivedAt: v.optional(v.number()),
    archivedBy: v.optional(v.id("users")),
    removedAt: v.optional(v.number()),
    removedBy: v.optional(v.id("users")),
    removalReason: v.optional(v.string()),
    /** Set only on development seed listings (convex/seed.ts). */
    seedKey: v.optional(v.string()),
  })
    .index("by_seedKey", ["seedKey"])
    // Phase 9: real (seedKey undefined) listings by status, for statistics.
    .index("by_seedKey_and_status", ["seedKey", "status"])
    .searchIndex("search_name", {
      searchField: "name",
      filterFields: ["status"],
    })
    .index("by_owner", ["ownerId"])
    .index("by_status", ["status"])
    .index("by_category_and_status", ["category", "status"])
    .index("by_owner_and_status", ["ownerId", "status"]),

  /**
   * Every uploaded photo (convex/uploads.ts). A file only reaches storage
   * after the server checked its owner, size and real image format.
   * - pending: uploaded, not on a listing yet (deleted after 24 hours)
   * - attached: shown on `listingId`
   * - retained: removed from a listing that has loan history; kept
   */
  uploads: defineTable({
    ownerId: v.id("users"),
    storageId: v.id("_storage"),
    format: v.union(v.literal("jpeg"), v.literal("png"), v.literal("webp")),
    size: v.number(),
    status: v.union(
      v.literal("pending"),
      v.literal("attached"),
      v.literal("retained"),
    ),
    listingId: v.optional(v.id("listings")),
    createdAt: v.number(),
  })
    .index("by_owner_and_status", ["ownerId", "status"])
    .index("by_status_and_createdAt", ["status", "createdAt"])
    .index("by_listing", ["listingId"])
    .index("by_storageId", ["storageId"]),

  /** One lifecycle record per request; it becomes the loan once approved. */
  borrowRequests: defineTable({
    listingId: v.id("listings"),
    /** Derived from the listing at creation, never from client input. */
    ownerId: v.id("users"),
    borrowerId: v.id("users"),
    /**
     * Half-open range of calendar days `[startDate, endDate)`, `YYYY-MM-DD`:
     * `endDate` is the day after the last day of use (Phase 7).
     */
    startDate: v.string(),
    endDate: v.string(),
    /** Borrower's declared IANA time zone (canonical), for date rules. */
    timeZone: v.optional(v.string()),
    /** Optional plain-text note to the owner (max 200 characters). */
    message: v.optional(v.string()),
    status: borrowStatusValidator,
    createdAt: v.number(),
    updatedAt: v.number(),
    approvedAt: v.optional(v.number()),
    readyAt: v.optional(v.number()),
    pickedUpAt: v.optional(v.number()),
    returnedAt: v.optional(v.number()),
    declinedAt: v.optional(v.number()),
    cancelledAt: v.optional(v.number()),
    dueAt: v.optional(v.number()),
    cancelledBy: v.optional(v.id("users")),
    /** Set when the system cancelled the request, not a person. */
    cancelReason: v.optional(cancelReasonValidator),
    /** Who approved / declined (always the owner; Phase 8). */
    approvedBy: v.optional(v.id("users")),
    declinedBy: v.optional(v.id("users")),
    /**
     * Optional plain-text note the owner adds when approving (max 200
     * characters). Shown only to the borrower, only after approval.
     */
    pickupNote: v.optional(v.string()),
    declineReason: v.optional(v.string()),
    idempotencyKey: v.optional(v.string()),
  })
    .index("by_listing", ["listingId"])
    .index("by_owner", ["ownerId"])
    .index("by_borrower", ["borrowerId"])
    .index("by_status", ["status"])
    .index("by_status_and_dueAt", ["status", "dueAt"])
    .index("by_owner_and_status", ["ownerId", "status"])
    .index("by_borrower_and_status", ["borrowerId", "status"]),

  /**
   * Append-only status history of a request (Phase 8). Only server code
   * inserts rows; nothing updates or deletes them. `actor` is the role that
   * caused the transition; `actorId` is set for people, never for `system`.
   */
  requestEvents: defineTable({
    requestId: v.id("borrowRequests"),
    /** null for the creation event. */
    from: v.union(borrowStatusValidator, v.null()),
    to: borrowStatusValidator,
    actor: requestActorValidator,
    actorId: v.optional(v.id("users")),
    at: v.number(),
    reason: v.optional(requestReasonValidator),
    /** Reconstructed from stored fields for pre-Phase 8 requests. */
    backfilled: v.optional(v.literal(true)),
  }).index("by_request", ["requestId"]),

  /**
   * Notification outbox (Phase 10). Rows are added only by
   * convex/lib/history.ts, in the same transaction as the history event they
   * describe, by the daily reminders (convex/reminders.ts, Phase 11), or by an operator's replay; only convex/automation.ts
   * and convex/emailDelivery.ts change them. They hold IDs and delivery
   * state, never names, emails or message content. Missing optional numbers sort
   * before every number in an index, so date ranges need a lower bound.
   */
  automationEvents: defineTable({
    /** One per history event and recipient, plus one per replay. */
    eventKey: v.string(),
    eventType: v.union(
      v.literal("borrow_request_created"),
      v.literal("borrow_request_status_changed"),
      v.literal("overdue_reminder"),
    ),
    kind: notificationKindValidator,
    requestId: v.id("borrowRequests"),
    requestEventId: v.id("requestEvents"),
    /** Only on overdue reminders (Phase 11). */
    reminderId: v.optional(v.id("automationReminders")),
    recipientRole: v.union(v.literal("borrower"), v.literal("owner")),
    recipientUserId: v.id("users"),
    /**
     * `sent` means the provider (or the mock) accepted it, not that it
     * reached an inbox; `skipped` means it was deliberately not sent.
     */
    status: v.union(
      v.literal("pending"),
      v.literal("processing"),
      v.literal("sent"),
      v.literal("failed"),
      v.literal("skipped"),
    ),
    attemptCount: v.number(),
    /** When a pending event is next due. */
    nextAttemptAt: v.optional(v.number()),
    /** When the current attempt's lock ends. */
    leaseExpiresAt: v.optional(v.number()),
    /** Attempts that were claimed, each at most once (MAX_ATTEMPTS in all). */
    claimedAttempts: v.optional(v.array(v.number())),
    /** Never reset: starts the provider's duplicate-protection window. */
    firstClaimedAt: v.optional(v.number()),
    /**
     * A claimed attempt ended without a clear result, so it may have been
     * sent. Never cleared; such an event is never marked `skipped`.
     */
    mayHaveSent: v.optional(v.literal(true)),
    /** Set at the first claim; it can't change after that. */
    deliveryMode: v.optional(v.union(v.literal("mock"), v.literal("resend"))),
    /** Resend's ID for the accepted email. */
    providerMessageId: v.optional(v.string()),
    /** From Resend's webhooks, which can be late, repeated or out of order. */
    deliveryStatus: v.optional(deliveryStatusValidator),
    /** When Resend first reported a problem (see the health check). */
    deliveryProblemAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
    sentAt: v.optional(v.number()),
    /** When the event was sent, failed or skipped. */
    finishedAt: v.optional(v.number()),
    /** When an operator dealt with a failure, and why. */
    acknowledgedAt: v.optional(v.number()),
    operatorReason: v.optional(operatorReasonValidator),
    /** On a replay: the failed event it repeats. */
    replayOf: v.optional(v.id("automationEvents")),
    /** On a replay: the operator accepted that it might be a duplicate. */
    duplicateRiskAccepted: v.optional(v.literal(true)),
    lastErrorCode: v.optional(automationCodeValidator),
  })
    .index("by_eventKey", ["eventKey"])
    .index("by_status_and_createdAt", ["status", "createdAt"])
    .index("by_status_and_nextAttemptAt", ["status", "nextAttemptAt"])
    .index("by_status_and_leaseExpiresAt", ["status", "leaseExpiresAt"])
    .index("by_status_and_finishedAt", ["status", "finishedAt"])
    .index("by_status_and_acknowledgedAt", ["status", "acknowledgedAt"])
    .index("by_status_and_lastErrorCode", ["status", "lastErrorCode"])
    .index("by_deliveryMode_and_firstClaimedAt", [
      "deliveryMode",
      "firstClaimedAt",
    ])
    .index("by_recipient_and_mode_and_firstClaimedAt", [
      "recipientUserId",
      "deliveryMode",
      "firstClaimedAt",
    ])
    .index("by_deliveryProblemAt", ["deliveryProblemAt"])
    .index("by_recipient_and_role_and_createdAt", [
      "recipientUserId",
      "recipientRole",
      "createdAt",
    ])
    .index("by_status_code_and_acknowledgedAt", [
      "status",
      "lastErrorCode",
      "acknowledgedAt",
      "firstClaimedAt",
    ])
    .index("by_request", ["requestId"]),

  /**
   * The one shared wake-up for delivery (convex/lib/automationWake.ts).
   * There is at most one row, and never one scheduled job per event.
   */
  automationWake: defineTable({
    at: v.number(),
    jobId: v.id("_scheduled_functions"),
  }),

  /**
   * Addresses that must not be emailed again, after a permanent bounce or a
   * complaint. Only a keyed hash (HMAC) is stored, never the address.
   */
  emailSuppressions: defineTable({
    addressHash: v.string(),
    reason: v.union(
      v.literal("bounced"),
      v.literal("complained"),
      v.literal("suppressed"),
    ),
    createdAt: v.number(),
  }).index("by_addressHash", ["addressHash"]),

  /**
   * The exact content frozen at an event's first claim, so every retry is
   * identical (Resend needs that to block duplicates). Only a real email has
   * addresses. No public function or endpoint returns it, and it is deleted
   * once the event is sent, failed or skipped.
   */
  automationPayloads: defineTable({
    eventId: v.id("automationEvents"),
    from: v.optional(v.string()),
    to: v.optional(v.string()),
    subject: v.string(),
    text: v.string(),
    html: v.string(),
    createdAt: v.number(),
  }).index("by_event", ["eventId"]),

  /**
   * Daily overdue reminders (Phase 11, convex/reminders.ts): one row per
   * loan and day. The status follows the reminder's outbox event.
   */
  automationReminders: defineTable({
    reminderKey: v.string(),
    requestId: v.id("borrowRequests"),
    borrowerId: v.id("users"),
    reminderDate: v.string(),
    status: v.union(
      v.literal("pending"),
      v.literal("sent"),
      v.literal("failed"),
      v.literal("skipped"),
    ),
    attemptCount: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
    sentAt: v.optional(v.number()),
    lastErrorCode: v.optional(v.string()),
    /** The result n8n wrote back. It never changes the status. */
    reportedOutcome: v.optional(
      v.union(
        v.literal("SENT"),
        v.literal("SKIPPED"),
        v.literal("FAILED"),
        v.literal("RETRYING"),
      ),
    ),
    reportedAt: v.optional(v.number()),
  })
    .index("by_reminderKey", ["reminderKey"])
    .index("by_request", ["requestId"]),

  /** Never exposed to standard users. */
  /**
   * Append-only record of administrative actions (Phase 9). Written only
   * inside admin mutations (convex/admin.ts), in the same transaction as the
   * action; nothing updates or deletes entries; only admins read them.
   * `adminUserId` is absent for operator actions (internal `admin:setRole`).
   */
  adminAuditLogs: defineTable({
    adminUserId: v.optional(v.id("users")),
    action: auditActionValidator,
    targetType: v.union(v.literal("listing"), v.literal("user")),
    targetId: v.string(),
    reason: v.optional(v.string()),
    /** Fixed-shape context; never free-form client data. */
    details: v.optional(
      v.object({
        listingName: v.optional(v.string()),
        pendingRequestsCancelled: v.optional(v.number()),
        previousTrustedLender: v.optional(v.boolean()),
        previousRole: v.optional(roleValidator),
      }),
    ),
    createdAt: v.number(),
  })
    .index("by_createdAt", ["createdAt"])
    .index("by_target", ["targetType", "targetId"]),
});
