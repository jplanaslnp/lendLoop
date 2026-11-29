import { paginationOptsValidator } from "convex/server";
import { ConvexError, v, type GenericValidator } from "convex/values";

import type { Doc, Id } from "./_generated/dataModel";
import {
  internalMutation,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { requestsForListing } from "./borrowRequests";
import { photosOf } from "./listings";
import { getCurrentUser, requireAdmin } from "./lib/auth";
import { applyTransition } from "./lib/history";
import { BLOCKING_STATUSES } from "./lib/requestRules";
import {
  auditActionValidator,
  borrowStatusValidator,
  cancelReasonValidator,
  categoryValidator,
  listingStatusValidator,
  requestActorValidator,
  requestReasonValidator,
  roleValidator,
} from "./schema";

/**
 * Admin dashboard (Phase 9, docs/DECISIONS.md). Every query and mutation
 * starts with `requireAdmin` (role read from Convex, never from the client).
 * Admins can read everything, remove active listings and grant or revoke
 * Trusted Lender; they cannot change loan states. Each mutation writes its
 * `adminAuditLogs` entry in the same transaction. Results never contain
 * Clerk IDs, tokens, borrowers' messages or owners' pickup notes.
 */

type AdminErrorCode =
  "NOT_FOUND" | "INVALID" | "ACTIVE_LOAN" | "NOT_ALLOWED" | "NO_CHANGE";

function adminError(code: AdminErrorCode, message: string) {
  return new ConvexError({ code, message });
}

const REASON_MIN = 3;
const REASON_MAX = 300;
const SEARCH_LIMIT = 50;

/** Trimmed reason; required ones must have 3–300 characters. */
function reasonOf(value: string | undefined, required: boolean) {
  const reason = value?.trim() ?? "";
  if (!reason) {
    if (required) throw adminError("INVALID", "Add a short reason.");
    return undefined;
  }
  const length = Array.from(reason).length;
  if (length < REASON_MIN || length > REASON_MAX) {
    throw adminError(
      "INVALID",
      `Keep the reason between ${REASON_MIN} and ${REASON_MAX} characters.`,
    );
  }
  return reason;
}

const ACTIVE_LOAN = new Set<string>(BLOCKING_STATUSES);
const ON_LOAN = new Set<string>(["borrowed", "overdue", "return_pending"]);

const isReal = (doc: { seedKey?: string }) => doc.seedKey === undefined;

/** Whether the caller is an admin (false for everyone else, no error). */
export const whoami = query({
  args: {},
  returns: v.object({ isAdmin: v.boolean() }),
  handler: async (ctx) => {
    const user = await getCurrentUser(ctx);
    return {
      isAdmin:
        user !== null && user.disabledAt === undefined && user.role === "admin",
    };
  },
});

// ---------------------------------------------------------------- overview

/** Real (non-demo) listings with this status, via the seedKey index. */
async function countListings(
  ctx: QueryCtx,
  status: Doc<"listings">["status"],
): Promise<number> {
  return (
    await ctx.db
      .query("listings")
      .withIndex("by_seedKey_and_status", (q) =>
        q.eq("seedKey", undefined).eq("status", status),
      )
      .collect()
  ).length;
}

async function countRequests(
  ctx: QueryCtx,
  status: Doc<"borrowRequests">["status"],
): Promise<number> {
  return (
    await ctx.db
      .query("borrowRequests")
      .withIndex("by_status", (q) => q.eq("status", status))
      .collect()
  ).length;
}

const ALL_STATUSES: Doc<"borrowRequests">["status"][] = [
  "pending",
  "approved",
  "ready_for_pickup",
  "borrowed",
  "overdue",
  "return_pending",
  "returned",
  "declined",
  "cancelled",
];

/**
 * Platform statistics. Each figure reads only its own index range; demo
 * listings and users are skipped by the `seedKey` index prefix (requests on
 * demo listings can't exist since Phase 7).
 */
export const overview = query({
  args: {},
  returns: v.object({
    activeListings: v.number(),
    archivedListings: v.number(),
    removedListings: v.number(),
    totalRequests: v.number(),
    pendingRequests: v.number(),
    activeLoans: v.number(),
    overdueLoans: v.number(),
    trustedLenders: v.number(),
  }),
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const byStatus = Object.fromEntries(
      await Promise.all(
        ALL_STATUSES.map(
          async (s) => [s, await countRequests(ctx, s)] as const,
        ),
      ),
    ) as Record<Doc<"borrowRequests">["status"], number>;
    const trusted = await ctx.db
      .query("users")
      .withIndex("by_seedKey_and_isTrustedLender", (q) =>
        q.eq("seedKey", undefined).eq("isTrustedLender", true),
      )
      .collect();
    return {
      activeListings: await countListings(ctx, "active"),
      archivedListings: await countListings(ctx, "archived"),
      removedListings: await countListings(ctx, "removed"),
      totalRequests: Object.values(byStatus).reduce((a, b) => a + b, 0),
      pendingRequests: byStatus.pending,
      activeLoans:
        byStatus.borrowed + byStatus.overdue + byStatus.return_pending,
      overdueLoans: byStatus.overdue,
      trustedLenders: trusted.length,
    };
  },
});

// ----------------------------------------------------------------- people

/** How admins see a person: enough to identify them, nothing secret. */
const personDto = v.object({
  id: v.id("users"),
  name: v.string(),
  email: v.union(v.string(), v.null()),
  role: roleValidator,
  isTrustedLender: v.boolean(),
  isDemo: v.boolean(),
  disabled: v.boolean(),
  memberSince: v.number(),
});

function toPerson(user: Doc<"users">) {
  return {
    id: user._id,
    name: user.name,
    email: user.email ?? null,
    role: user.role,
    isTrustedLender: user.isTrustedLender,
    isDemo: !isReal(user),
    disabled: user.disabledAt !== undefined,
    memberSince: user.createdAt,
  };
}

const unknownPerson = (id: Id<"users">) => ({
  id,
  name: "Unknown member",
  email: null,
  role: "user" as const,
  isTrustedLender: false,
  isDemo: false,
  disabled: true,
  memberSince: 0,
});

async function personOf(ctx: QueryCtx, id: Id<"users">) {
  const user = await ctx.db.get(id);
  return user ? toPerson(user) : unknownPerson(id);
}

// --------------------------------------------------------------- listings

const adminListingDto = v.object({
  id: v.id("listings"),
  name: v.string(),
  category: categoryValidator,
  status: listingStatusValidator,
  locationLabel: v.string(),
  photo: v.union(v.string(), v.null()),
  isDemo: v.boolean(),
  createdAt: v.number(),
  owner: personDto,
  removedAt: v.union(v.number(), v.null()),
  removalReason: v.union(v.string(), v.null()),
});

async function toAdminListing(ctx: QueryCtx, listing: Doc<"listings">) {
  const photos = await photosOf(ctx, listing);
  return {
    id: listing._id,
    name: listing.name,
    category: listing.category,
    status: listing.status,
    locationLabel: listing.locationLabel,
    photo: photos[0]?.src ?? null,
    isDemo: !isReal(listing),
    createdAt: listing.createdAt,
    owner: await personOf(ctx, listing.ownerId),
    removedAt: listing.removedAt ?? null,
    removalReason: listing.removalReason ?? null,
  };
}

const pageOf = <V extends GenericValidator>(item: V) =>
  v.object({
    page: v.array(item),
    isDone: v.boolean(),
    continueCursor: v.string(),
    splitCursor: v.optional(v.union(v.string(), v.null())),
    pageStatus: v.optional(
      v.union(
        v.literal("SplitRecommended"),
        v.literal("SplitRequired"),
        v.null(),
      ),
    ),
  });

/** All listings, newest first; optional status filter and name search. */
export const listings = query({
  args: {
    paginationOpts: paginationOptsValidator,
    status: v.optional(listingStatusValidator),
    search: v.optional(v.string()),
  },
  returns: pageOf(adminListingDto),
  handler: async (ctx, { paginationOpts, status, search }) => {
    await requireAdmin(ctx);
    const term = search?.trim().slice(0, 60) ?? "";
    const result = term
      ? await ctx.db
          .query("listings")
          .withSearchIndex("search_name", (q) =>
            status
              ? q.search("name", term).eq("status", status)
              : q.search("name", term),
          )
          .paginate(paginationOpts)
      : status
        ? await ctx.db
            .query("listings")
            .withIndex("by_status", (q) => q.eq("status", status))
            .order("desc")
            .paginate(paginationOpts)
        : await ctx.db.query("listings").order("desc").paginate(paginationOpts);
    return {
      ...result,
      page: await Promise.all(result.page.map((l) => toAdminListing(ctx, l))),
    };
  },
});

const requestCountsDto = v.object({
  pending: v.number(),
  activeLoans: v.number(),
  finished: v.number(),
});

/** One listing with its request summary and what blocks its removal. */
export const listing = query({
  args: { id: v.id("listings") },
  returns: v.union(
    v.object({
      listing: adminListingDto,
      requests: requestCountsDto,
      removable: v.boolean(),
    }),
    v.null(),
  ),
  handler: async (ctx, { id }) => {
    await requireAdmin(ctx);
    const listing = await ctx.db.get(id);
    if (!listing) return null;
    const requests = await requestsForListing(ctx, id);
    const counts = {
      pending: requests.filter((r) => r.status === "pending").length,
      activeLoans: requests.filter((r) => ACTIVE_LOAN.has(r.status)).length,
      finished: requests.filter(
        (r) => r.status !== "pending" && !ACTIVE_LOAN.has(r.status),
      ).length,
    };
    return {
      listing: await toAdminListing(ctx, listing),
      requests: counts,
      removable:
        listing.status === "active" &&
        isReal(listing) &&
        counts.activeLoans === 0,
    };
  },
});

async function writeAudit(
  ctx: MutationCtx,
  entry: Omit<Doc<"adminAuditLogs">, "_id" | "_creationTime">,
) {
  await ctx.db.insert("adminAuditLogs", entry);
}

/**
 * Removes any active, non-demo listing. Refused while it has an arranged or
 * running loan (no loan is ever changed). Pending requests are cancelled
 * (`listing_removed`, actor `system`); photos and all history are kept.
 */
export const removeListing = mutation({
  args: { id: v.id("listings"), reason: v.string() },
  returns: v.null(),
  handler: async (ctx, { id, reason: rawReason }) => {
    const admin = await requireAdmin(ctx);
    const reason = reasonOf(rawReason, true);
    const listing = await ctx.db.get(id);
    if (!listing || listing.status !== "active") {
      throw adminError("NOT_FOUND", "Only active listings can be removed.");
    }
    if (!isReal(listing)) {
      throw adminError(
        "NOT_ALLOWED",
        "Demo listings are managed by the seed script.",
      );
    }
    const requests = await requestsForListing(ctx, id);
    const active = requests.filter((r) => ACTIVE_LOAN.has(r.status));
    if (active.length > 0) {
      throw adminError(
        "ACTIVE_LOAN",
        active.some((r) => ON_LOAN.has(r.status))
          ? "This item is on loan. It can be removed once the loan is returned."
          : "A loan is arranged for this item. It can be removed once that loan is cancelled or returned.",
      );
    }

    const now = Date.now();
    await ctx.db.patch(id, {
      status: "removed",
      removedAt: now,
      removedBy: admin._id,
      removalReason: reason,
      updatedAt: now,
    });
    let cancelled = 0;
    for (const request of requests) {
      if (request.status !== "pending") continue;
      await applyTransition(
        ctx,
        request,
        "cancelled",
        { role: "system" },
        {
          patch: { cancelledAt: now, cancelReason: "listing_removed" },
          reason: "listing_removed",
          at: now,
        },
      );
      cancelled++;
    }
    await writeAudit(ctx, {
      adminUserId: admin._id,
      action: "listing_removed",
      targetType: "listing",
      targetId: id,
      reason,
      details: {
        listingName: listing.name,
        pendingRequestsCancelled: cancelled,
      },
      createdAt: now,
    });
    return null;
  },
});

// ------------------------------------------------------------------ loans

const adminHistoryDto = v.object({
  from: v.union(borrowStatusValidator, v.null()),
  to: borrowStatusValidator,
  actor: requestActorValidator,
  at: v.number(),
  reason: v.union(requestReasonValidator, v.null()),
});

const adminLoanDto = v.object({
  id: v.id("borrowRequests"),
  status: borrowStatusValidator,
  /** Half-open `[startDate, endDate)`. */
  startDate: v.string(),
  endDate: v.string(),
  createdAt: v.number(),
  dueAt: v.union(v.number(), v.null()),
  cancelReason: v.union(cancelReasonValidator, v.null()),
  declineReason: v.union(v.literal("dates_taken"), v.null()),
  cancelledBy: v.union(
    v.literal("borrower"),
    v.literal("owner"),
    v.literal("system"),
    v.null(),
  ),
  listing: v.object({
    id: v.id("listings"),
    name: v.string(),
    status: listingStatusValidator,
  }),
  borrower: personDto,
  owner: personDto,
  history: v.array(adminHistoryDto),
});

async function toAdminLoan(ctx: QueryCtx, r: Doc<"borrowRequests">) {
  const listing = await ctx.db.get(r.listingId);
  const events = await ctx.db
    .query("requestEvents")
    .withIndex("by_request", (q) => q.eq("requestId", r._id))
    .collect();
  return {
    id: r._id,
    status: r.status,
    startDate: r.startDate,
    endDate: r.endDate,
    createdAt: r.createdAt,
    dueAt: r.dueAt ?? null,
    cancelReason: r.cancelReason ?? null,
    declineReason:
      r.declineReason === "dates_taken" ? ("dates_taken" as const) : null,
    cancelledBy:
      r.status !== "cancelled"
        ? null
        : r.cancelledBy === r.borrowerId
          ? ("borrower" as const)
          : r.cancelledBy === r.ownerId
            ? ("owner" as const)
            : ("system" as const),
    listing: {
      id: r.listingId,
      name: listing?.name ?? "Deleted listing",
      status: listing?.status ?? ("removed" as const),
    },
    borrower: await personOf(ctx, r.borrowerId),
    owner: await personOf(ctx, r.ownerId),
    history: events
      .sort((a, b) => a.at - b.at)
      .map((e) => ({
        from: e.from,
        to: e.to,
        actor: e.actor,
        at: e.at,
        reason: e.reason ?? null,
      })),
  };
}

/**
 * Every request and loan (read-only), newest first. Optional status filter;
 * `search` matches listing names and participant names (bounded results).
 */
export const loans = query({
  args: {
    paginationOpts: paginationOptsValidator,
    status: v.optional(borrowStatusValidator),
    search: v.optional(v.string()),
  },
  returns: pageOf(adminLoanDto),
  handler: async (ctx, { paginationOpts, status, search }) => {
    await requireAdmin(ctx);
    const term = search?.trim().slice(0, 60) ?? "";
    if (!term) {
      const result = status
        ? await ctx.db
            .query("borrowRequests")
            .withIndex("by_status", (q) => q.eq("status", status))
            .order("desc")
            .paginate(paginationOpts)
        : await ctx.db
            .query("borrowRequests")
            .order("desc")
            .paginate(paginationOpts);
      return {
        ...result,
        page: await Promise.all(result.page.map((r) => toAdminLoan(ctx, r))),
      };
    }

    // Search: listings and people by name, then their requests by index.
    const found = new Map<Id<"borrowRequests">, Doc<"borrowRequests">>();
    const listings = await ctx.db
      .query("listings")
      .withSearchIndex("search_name", (q) => q.search("name", term))
      .take(SEARCH_LIMIT);
    for (const l of listings) {
      for (const r of await requestsForListing(ctx, l._id)) found.set(r._id, r);
    }
    const people = await ctx.db
      .query("users")
      .withSearchIndex("search_name", (q) => q.search("name", term))
      .take(SEARCH_LIMIT);
    for (const p of people) {
      const asBorrower = await ctx.db
        .query("borrowRequests")
        .withIndex("by_borrower", (q) => q.eq("borrowerId", p._id))
        .take(SEARCH_LIMIT);
      const asOwner = await ctx.db
        .query("borrowRequests")
        .withIndex("by_owner", (q) => q.eq("ownerId", p._id))
        .take(SEARCH_LIMIT);
      for (const r of [...asBorrower, ...asOwner]) found.set(r._id, r);
    }
    const rows = [...found.values()]
      .filter((r) => !status || r.status === status)
      .sort((a, b) => b._creationTime - a._creationTime)
      .slice(0, SEARCH_LIMIT * 2);
    return {
      page: await Promise.all(rows.map((r) => toAdminLoan(ctx, r))),
      isDone: true,
      continueCursor: "",
    };
  },
});

// ------------------------------------------------------------------ users

const userActivityDto = v.object({
  listings: v.object({
    active: v.number(),
    archived: v.number(),
    removed: v.number(),
  }),
  lent: v.object({
    total: v.number(),
    returned: v.number(),
    active: v.number(),
  }),
  borrowed: v.object({
    total: v.number(),
    returned: v.number(),
    active: v.number(),
  }),
});

/** Real members, newest first; optional Trusted Lender filter and search. */
export const users = query({
  args: {
    paginationOpts: paginationOptsValidator,
    trustedOnly: v.optional(v.boolean()),
    search: v.optional(v.string()),
  },
  returns: pageOf(personDto),
  handler: async (ctx, { paginationOpts, trustedOnly, search }) => {
    await requireAdmin(ctx);
    const term = search?.trim().slice(0, 60) ?? "";
    if (term) {
      const found = await ctx.db
        .query("users")
        .withSearchIndex("search_name", (q) => q.search("name", term))
        .take(SEARCH_LIMIT);
      return {
        page: found
          .filter((u) => isReal(u) && (!trustedOnly || u.isTrustedLender))
          .map(toPerson),
        isDone: true,
        continueCursor: "",
      };
    }
    const result = await ctx.db
      .query("users")
      .withIndex("by_seedKey_and_isTrustedLender", (q) =>
        trustedOnly
          ? q.eq("seedKey", undefined).eq("isTrustedLender", true)
          : q.eq("seedKey", undefined),
      )
      .order("desc")
      .paginate(paginationOpts);
    return { ...result, page: result.page.map(toPerson) };
  },
});

const auditDto = v.object({
  id: v.id("adminAuditLogs"),
  action: auditActionValidator,
  /** null for operator actions (internal bootstrap). */
  admin: v.union(v.object({ id: v.id("users"), name: v.string() }), v.null()),
  targetType: v.union(v.literal("listing"), v.literal("user")),
  targetId: v.string(),
  targetName: v.string(),
  reason: v.union(v.string(), v.null()),
  details: v.union(
    v.object({
      listingName: v.optional(v.string()),
      pendingRequestsCancelled: v.optional(v.number()),
      previousTrustedLender: v.optional(v.boolean()),
      previousRole: v.optional(roleValidator),
    }),
    v.null(),
  ),
  createdAt: v.number(),
});

async function toAudit(ctx: QueryCtx, e: Doc<"adminAuditLogs">) {
  const admin = e.adminUserId ? await ctx.db.get(e.adminUserId) : null;
  let targetName = e.details?.listingName ?? "";
  if (!targetName) {
    const id = ctx.db.normalizeId(
      e.targetType === "user" ? "users" : "listings",
      e.targetId,
    );
    const target = id ? await ctx.db.get(id) : null;
    targetName = target?.name ?? "Unknown";
  }
  return {
    id: e._id,
    action: e.action,
    admin: e.adminUserId
      ? { id: e.adminUserId, name: admin?.name ?? "Unknown admin" }
      : null,
    targetType: e.targetType,
    targetId: e.targetId,
    targetName,
    reason: e.reason ?? null,
    details: e.details ?? null,
    createdAt: e.createdAt,
  };
}

/** One member with activity counts and the admin actions about them. */
export const user = query({
  args: { id: v.id("users") },
  returns: v.union(
    v.object({
      user: personDto,
      activity: userActivityDto,
      audit: v.array(auditDto),
      isSelf: v.boolean(),
    }),
    v.null(),
  ),
  handler: async (ctx, { id }) => {
    const admin = await requireAdmin(ctx);
    const user = await ctx.db.get(id);
    if (!user) return null;
    const listingsOf = await ctx.db
      .query("listings")
      .withIndex("by_owner", (q) => q.eq("ownerId", id))
      .collect();
    const lent = await ctx.db
      .query("borrowRequests")
      .withIndex("by_owner", (q) => q.eq("ownerId", id))
      .collect();
    const borrowed = await ctx.db
      .query("borrowRequests")
      .withIndex("by_borrower", (q) => q.eq("borrowerId", id))
      .collect();
    const sum = (rows: Doc<"borrowRequests">[]) => ({
      total: rows.length,
      returned: rows.filter((r) => r.status === "returned").length,
      active: rows.filter((r) => ACTIVE_LOAN.has(r.status)).length,
    });
    const audit = await ctx.db
      .query("adminAuditLogs")
      .withIndex("by_target", (q) =>
        q.eq("targetType", "user").eq("targetId", id),
      )
      .order("desc")
      .take(50);
    return {
      user: toPerson(user),
      activity: {
        listings: {
          active: listingsOf.filter((l) => l.status === "active").length,
          archived: listingsOf.filter((l) => l.status === "archived").length,
          removed: listingsOf.filter((l) => l.status === "removed").length,
        },
        lent: sum(lent),
        borrowed: sum(borrowed),
      },
      audit: await Promise.all(audit.map((e) => toAudit(ctx, e))),
      isSelf: admin._id === id,
    };
  },
});

/** Grants or revokes Trusted Lender for another real, enabled member. */
async function setTrusted(
  ctx: MutationCtx,
  userId: Id<"users">,
  trusted: boolean,
  rawReason: string | undefined,
) {
  const admin = await requireAdmin(ctx);
  const reason = reasonOf(rawReason, !trusted);
  const target = await ctx.db.get(userId);
  if (!target || !isReal(target) || target.disabledAt !== undefined) {
    throw adminError("NOT_FOUND", "This member can’t be changed.");
  }
  if (target._id === admin._id) {
    throw adminError(
      "NOT_ALLOWED",
      "You can’t change your own Trusted Lender status.",
    );
  }
  if (target.isTrustedLender === trusted) {
    throw adminError(
      "NO_CHANGE",
      trusted
        ? "This member is already a Trusted Lender."
        : "This member isn’t a Trusted Lender.",
    );
  }
  const now = Date.now();
  await ctx.db.patch(userId, { isTrustedLender: trusted, updatedAt: now });
  await writeAudit(ctx, {
    adminUserId: admin._id,
    action: trusted ? "trusted_lender_granted" : "trusted_lender_revoked",
    targetType: "user",
    targetId: userId,
    ...(reason ? { reason } : {}),
    details: { previousTrustedLender: !trusted },
    createdAt: now,
  });
}

export const grantTrustedLender = mutation({
  args: { userId: v.id("users"), reason: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { userId, reason }) => {
    await setTrusted(ctx, userId, true, reason);
    return null;
  },
});

export const revokeTrustedLender = mutation({
  args: { userId: v.id("users"), reason: v.string() },
  returns: v.null(),
  handler: async (ctx, { userId, reason }) => {
    await setTrusted(ctx, userId, false, reason);
    return null;
  },
});

// ------------------------------------------------------------------ audit

/** The audit log, newest first (admins only). */
export const auditLog = query({
  args: { paginationOpts: paginationOptsValidator },
  returns: pageOf(auditDto),
  handler: async (ctx, { paginationOpts }) => {
    await requireAdmin(ctx);
    const result = await ctx.db
      .query("adminAuditLogs")
      .withIndex("by_createdAt")
      .order("desc")
      .paginate(paginationOpts);
    return {
      ...result,
      page: await Promise.all(result.page.map((e) => toAudit(ctx, e))),
    };
  },
});

// -------------------------------------------------------------- bootstrap

/**
 * Operator-only role assignment (CLI / Convex dashboard; never callable from
 * the browser). Demo users can't be admins. Recorded in the audit log
 * without an `adminUserId` (operator action).
 *
 *   npx convex run admin:setRole '{"userId":"<users id>","role":"admin"}'
 */
export const setRole = internalMutation({
  args: {
    userId: v.id("users"),
    role: roleValidator,
    reason: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, { userId, role, reason: rawReason }) => {
    const reason = reasonOf(rawReason, false);
    const user = await ctx.db.get(userId);
    if (!user || !isReal(user)) {
      throw adminError("NOT_FOUND", "Only real members can have roles.");
    }
    if (user.role === role) {
      throw adminError(
        "NO_CHANGE",
        `This member already has the ${role} role.`,
      );
    }
    const now = Date.now();
    await ctx.db.patch(userId, { role, updatedAt: now });
    await writeAudit(ctx, {
      action: role === "admin" ? "admin_role_granted" : "admin_role_revoked",
      targetType: "user",
      targetId: userId,
      ...(reason ? { reason } : {}),
      details: { previousRole: user.role },
      createdAt: now,
    });
    return null;
  },
});
