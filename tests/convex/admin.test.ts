// @vitest-environment edge-runtime
import { convexTest, type TestConvex } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api, internal } from "@convex/_generated/api";
import type { Doc, Id } from "@convex/_generated/dataModel";
import schema from "@convex/schema";

import { member, modules, type Member } from "./helpers";

/**
 * Admin dashboard (Phase 9). The clock is fixed at 2026-11-28 10:00 UTC.
 */
const NOW = new Date("2026-11-28T10:00:00Z");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

type T = TestConvex<typeof schema>;
type Status = Doc<"borrowRequests">["status"];
const page = { numItems: 50, cursor: null };

async function userId(t: T, name: string): Promise<Id<"users">> {
  return t.run(async (ctx) => {
    const user = await ctx.db
      .query("users")
      .withIndex("by_clerkId", (q) => q.eq("clerkId", `user_${name}`))
      .unique();
    if (!user) throw new Error(`no user ${name}`);
    return user._id;
  });
}

async function listingOf(
  t: T,
  ownerId: Id<"users">,
  extra: Partial<Doc<"listings">> = {},
): Promise<Id<"listings">> {
  return t.run((ctx) =>
    ctx.db.insert("listings", {
      ownerId,
      name: "Step Ladder",
      category: "diy",
      condition: "good",
      description: "Aluminium step ladder, three steps.",
      locationLabel: "Patershol, Gent",
      status: "active",
      createdAt: 1,
      updatedAt: 1,
      ...extra,
    }),
  );
}

async function row(
  t: T,
  listingId: Id<"listings">,
  borrowerId: Id<"users">,
  status: Status,
  extra: Partial<Doc<"borrowRequests">> = {},
) {
  return t.run(async (ctx) => {
    const listing = await ctx.db.get(listingId);
    return ctx.db.insert("borrowRequests", {
      listingId,
      ownerId: listing!.ownerId,
      borrowerId,
      startDate: "2026-12-01",
      endDate: "2026-12-04",
      status,
      timeZone: "Europe/Brussels",
      createdAt: 1,
      updatedAt: 1,
      ...extra,
    });
  });
}

async function setup() {
  const t = convexTest(schema, modules);
  const admin = await member(t, "dave");
  const owner = await member(t, "olive");
  const borrower = await member(t, "bruno");
  const adminId = await userId(t, "dave");
  const ownerId = await userId(t, "olive");
  const borrowerId = await userId(t, "bruno");
  await t.mutation(internal.admin.setRole, { userId: adminId, role: "admin" });
  const listingId = await listingOf(t, ownerId, { name: "Hedge Trimmer" });
  const seedOwnerId = await t.run((ctx) =>
    ctx.db.insert("users", {
      clerkId: "seed:marc",
      seedKey: "marc",
      name: "Marc Soler",
      role: "user",
      isTrustedLender: true,
      createdAt: 1,
      updatedAt: 1,
    }),
  );
  const demoListingId = await listingOf(t, seedOwnerId, {
    seedKey: "projector",
    name: "Projector",
  });
  return {
    t,
    admin,
    owner,
    borrower,
    adminId,
    ownerId,
    borrowerId,
    listingId,
    seedOwnerId,
    demoListingId,
  };
}

async function expectCode(promise: Promise<unknown>, c: string) {
  await expect(promise).rejects.toEqual(
    expect.objectContaining({ data: expect.objectContaining({ code: c }) }),
  );
}

const auditRows = (t: T) =>
  t.run((ctx) => ctx.db.query("adminAuditLogs").collect());

/** Every admin function, called with valid-looking arguments. */
function adminCalls(
  who: Member | T,
  ids: { listingId: Id<"listings">; userId: Id<"users"> },
) {
  return [
    who.query(api.admin.overview, {}),
    who.query(api.admin.listings, { paginationOpts: page }),
    who.query(api.admin.listing, { id: ids.listingId }),
    who.query(api.admin.loans, { paginationOpts: page }),
    who.query(api.admin.users, { paginationOpts: page }),
    who.query(api.admin.user, { id: ids.userId }),
    who.query(api.admin.auditLog, { paginationOpts: page }),
    who.mutation(api.admin.removeListing, {
      id: ids.listingId,
      reason: "Spam listing",
    }),
    who.mutation(api.admin.grantTrustedLender, { userId: ids.userId }),
    who.mutation(api.admin.revokeTrustedLender, {
      userId: ids.userId,
      reason: "Testing access",
    }),
  ];
}

describe("access", () => {
  it("tells the UI who is an admin, without errors for anyone", async () => {
    const { t, admin, owner } = await setup();
    expect(await admin.query(api.admin.whoami, {})).toEqual({ isAdmin: true });
    expect(await owner.query(api.admin.whoami, {})).toEqual({ isAdmin: false });
    expect(await t.query(api.admin.whoami, {})).toEqual({ isAdmin: false });
  });

  it("rejects signed-out callers on every admin function", async () => {
    const { t, listingId, borrowerId } = await setup();
    for (const call of adminCalls(t, { listingId, userId: borrowerId })) {
      await expectCode(call, "UNAUTHENTICATED");
    }
  });

  it("rejects regular members, Trusted Lenders and disabled admins", async () => {
    const {
      t,
      admin,
      owner,
      borrower,
      adminId,
      ownerId,
      listingId,
      borrowerId,
    } = await setup();
    await admin.mutation(api.admin.grantTrustedLender, { userId: ownerId });
    // Trusted Lender grants no admin permissions.
    for (const who of [owner, borrower]) {
      for (const call of adminCalls(who, { listingId, userId: borrowerId })) {
        await expectCode(call, "FORBIDDEN");
      }
    }
    await t.run((ctx) => ctx.db.patch(adminId, { disabledAt: 1 }));
    await expectCode(admin.query(api.admin.overview, {}), "FORBIDDEN");
    // Nothing changed through the refused calls.
    expect((await t.run((ctx) => ctx.db.get(listingId)))?.status).toBe(
      "active",
    );
    expect(await auditRows(t)).toHaveLength(2); // setRole + grant
  });

  it("can't be granted from the client: roles change only internally", async () => {
    const { borrower, borrowerId } = await setup();
    const names = Object.keys(
      (await import("@convex/admin")) as Record<string, unknown>,
    );
    expect(names).toContain("setRole");
    // setRole is internal: the public API has no role mutation.
    await expect(
      borrower.mutation(
        "admin:setRole" as unknown as typeof api.admin.grantTrustedLender,
        { userId: borrowerId },
      ),
    ).rejects.toThrow();
    expect(await borrower.query(api.admin.whoami, {})).toEqual({
      isAdmin: false,
    });
  });
});

describe("overview statistics", () => {
  it("counts real data only, using index ranges", async () => {
    const { t, admin, ownerId, borrowerId, listingId, demoListingId } =
      await setup();
    await listingOf(t, ownerId, { status: "archived" });
    await listingOf(t, ownerId, { status: "archived" });
    await listingOf(t, ownerId, { status: "removed" });
    await row(t, listingId, borrowerId, "pending");
    await row(t, listingId, borrowerId, "borrowed");
    await row(t, listingId, borrowerId, "overdue");
    await row(t, listingId, borrowerId, "return_pending");
    await row(t, listingId, borrowerId, "returned");
    await row(t, listingId, borrowerId, "approved");
    await t.run((ctx) => ctx.db.patch(borrowerId, { isTrustedLender: true }));
    void demoListingId; // the demo listing and its trusted demo owner are excluded

    expect(await admin.query(api.admin.overview, {})).toEqual({
      activeListings: 1,
      archivedListings: 2,
      removedListings: 1,
      totalRequests: 6,
      pendingRequests: 1,
      activeLoans: 3,
      overdueLoans: 1,
      trustedLenders: 1,
    });
  });
});

describe("listing moderation", () => {
  it("removes another member's listing, cancels pending requests and audits it", async () => {
    const { t, admin, adminId, borrower, borrowerId, listingId } =
      await setup();
    const pending = await borrower.mutation(api.borrowRequests.create, {
      listingId,
      startDate: "2026-12-01",
      endDate: "2026-12-04",
      timeZone: "Europe/Brussels",
      idempotencyKey: "admin-key-0001",
    });
    const finished = await row(t, listingId, borrowerId, "returned", {
      startDate: "2026-11-10",
      endDate: "2026-11-12",
    });

    await admin.mutation(api.admin.removeListing, {
      id: listingId,
      reason: "  Prohibited item  ",
    });

    expect(await t.run((ctx) => ctx.db.get(listingId))).toMatchObject({
      status: "removed",
      removedBy: adminId,
      removedAt: expect.any(Number),
      removalReason: "Prohibited item",
    });
    expect(await t.run((ctx) => ctx.db.get(pending))).toMatchObject({
      status: "cancelled",
      cancelReason: "listing_removed",
    });
    const events = await t.run((ctx) =>
      ctx.db
        .query("requestEvents")
        .withIndex("by_request", (q) => q.eq("requestId", pending))
        .collect(),
    );
    expect(events.at(-1)).toMatchObject({
      to: "cancelled",
      actor: "system",
      reason: "listing_removed",
    });
    // History is preserved: the finished loan is untouched.
    expect((await t.run((ctx) => ctx.db.get(finished)))?.status).toBe(
      "returned",
    );
    // Hidden from everyone afterwards.
    expect(await t.query(api.listings.get, { id: listingId })).toBeNull();

    const audit = (await auditRows(t)).filter(
      (e) => e.action === "listing_removed",
    );
    expect(audit).toEqual([
      expect.objectContaining({
        adminUserId: adminId,
        targetType: "listing",
        targetId: listingId,
        reason: "Prohibited item",
        details: { listingName: "Hedge Trimmer", pendingRequestsCancelled: 1 },
        createdAt: expect.any(Number),
      }),
    ]);
  });

  it.each<Status>([
    "approved",
    "ready_for_pickup",
    "borrowed",
    "overdue",
    "return_pending",
  ])("is refused while a loan is %s, changing nothing", async (status) => {
    const { t, admin, borrowerId, listingId } = await setup();
    const loan = await row(t, listingId, borrowerId, status);
    await expectCode(
      admin.mutation(api.admin.removeListing, {
        id: listingId,
        reason: "Spam listing",
      }),
      "ACTIVE_LOAN",
    );
    expect((await t.run((ctx) => ctx.db.get(listingId)))?.status).toBe(
      "active",
    );
    expect((await t.run((ctx) => ctx.db.get(loan)))?.status).toBe(status);
    expect(
      (await auditRows(t)).filter((e) => e.action === "listing_removed"),
    ).toEqual([]);
    const detail = await admin.query(api.admin.listing, { id: listingId });
    expect(detail?.removable).toBe(false);
  });

  it("requires a reason and refuses demo, archived and already removed listings", async () => {
    const { t, admin, ownerId, listingId, demoListingId } = await setup();
    for (const reason of ["", "  ", "x", "y".repeat(301)]) {
      await expectCode(
        admin.mutation(api.admin.removeListing, { id: listingId, reason }),
        "INVALID",
      );
    }
    await expectCode(
      admin.mutation(api.admin.removeListing, {
        id: demoListingId,
        reason: "Spam listing",
      }),
      "NOT_ALLOWED",
    );
    const archived = await listingOf(t, ownerId, { status: "archived" });
    await expectCode(
      admin.mutation(api.admin.removeListing, {
        id: archived,
        reason: "Spam listing",
      }),
      "NOT_FOUND",
    );
    await admin.mutation(api.admin.removeListing, {
      id: listingId,
      reason: "Spam listing",
    });
    await expectCode(
      admin.mutation(api.admin.removeListing, {
        id: listingId,
        reason: "Spam listing",
      }),
      "NOT_FOUND",
    );
  });

  it("does not let members remove other people's listings", async () => {
    const { borrower, listingId } = await setup();
    await expectCode(
      borrower.mutation(api.myListings.archive, { id: listingId }),
      "NOT_FOUND",
    );
    await expectCode(
      borrower.mutation(api.admin.removeListing, {
        id: listingId,
        reason: "Spam listing",
      }),
      "FORBIDDEN",
    );
  });

  it("lists and searches all listings, flagging demo ones", async () => {
    const { admin, ownerId, t } = await setup();
    await listingOf(t, ownerId, { name: "Camping Chair", status: "archived" });
    const all = await admin.query(api.admin.listings, { paginationOpts: page });
    expect(all.page.map((l) => [l.name, l.isDemo]).sort()).toEqual([
      ["Camping Chair", false],
      ["Hedge Trimmer", false],
      ["Projector", true],
    ]);
    const archived = await admin.query(api.admin.listings, {
      paginationOpts: page,
      status: "archived",
    });
    expect(archived.page.map((l) => l.name)).toEqual(["Camping Chair"]);
    const found = await admin.query(api.admin.listings, {
      paginationOpts: page,
      search: "hedge",
    });
    expect(found.page.map((l) => l.name)).toEqual(["Hedge Trimmer"]);
    expect(found.page[0]?.owner).toMatchObject({ name: "Olive Tester" });
    expect(JSON.stringify(found)).not.toMatch(/clerkId|user_olive/);
  });
});

describe("global loan visibility", () => {
  it("shows every loan with history, never messages, notes or Clerk IDs", async () => {
    const { t, admin, borrower, owner, listingId } = await setup();
    const id = await borrower.mutation(api.borrowRequests.create, {
      listingId,
      startDate: "2026-12-01",
      endDate: "2026-12-04",
      timeZone: "Europe/Brussels",
      message: "Private note to the owner",
      idempotencyKey: "admin-key-0002",
    });
    await owner.mutation(api.loans.approve, {
      id,
      pickupNote: "Blue door, flat 3",
    });

    const result = await admin.query(api.admin.loans, { paginationOpts: page });
    expect(result.page).toHaveLength(1);
    expect(result.page[0]).toMatchObject({
      status: "approved",
      startDate: "2026-12-01",
      endDate: "2026-12-04",
      listing: { id: listingId, name: "Hedge Trimmer", status: "active" },
      borrower: { name: "Bruno Tester", isTrustedLender: false },
      owner: { name: "Olive Tester" },
      history: [
        { from: null, to: "pending", actor: "borrower" },
        { from: "pending", to: "approved", actor: "owner" },
      ],
    });
    const json = JSON.stringify(result);
    expect(json).not.toContain("Private note to the owner");
    expect(json).not.toContain("Blue door");
    expect(json).not.toMatch(/clerkId|user_bruno|user_olive|tokenIdentifier/);
    void t;
  });

  it("filters by status and searches by listing or participant", async () => {
    const { t, admin, borrowerId, ownerId, listingId } = await setup();
    const other = await listingOf(t, ownerId, { name: "Camping Chair" });
    await row(t, listingId, borrowerId, "pending");
    await row(t, other, borrowerId, "returned");
    const returned = await admin.query(api.admin.loans, {
      paginationOpts: page,
      status: "returned",
    });
    expect(returned.page.map((l) => l.listing.name)).toEqual(["Camping Chair"]);
    const byListing = await admin.query(api.admin.loans, {
      paginationOpts: page,
      search: "hedge",
    });
    expect(byListing.page.map((l) => l.listing.name)).toEqual([
      "Hedge Trimmer",
    ]);
    const byPerson = await admin.query(api.admin.loans, {
      paginationOpts: page,
      search: "bruno",
    });
    expect(byPerson.page).toHaveLength(2);
  });

  it("gives admins no way to change loan states", async () => {
    const { t, admin, borrowerId, listingId } = await setup();
    const id = await row(t, listingId, borrowerId, "pending");
    // Admins are not the owner: Phase 8 rules apply to them as members.
    await expectCode(admin.mutation(api.loans.approve, { id }), "NOT_FOUND");
    await expectCode(admin.mutation(api.loans.decline, { id }), "NOT_FOUND");
    await expectCode(
      admin.mutation(api.borrowRequests.cancel, { id }),
      "NOT_FOUND",
    );
    expect((await t.run((ctx) => ctx.db.get(id)))?.status).toBe("pending");
  });
});

describe("Trusted Lender", () => {
  it("grants and revokes with audit entries", async () => {
    const { t, admin, adminId, ownerId } = await setup();
    await admin.mutation(api.admin.grantTrustedLender, {
      userId: ownerId,
      reason: "Lent 10 items without issues",
    });
    expect((await t.run((ctx) => ctx.db.get(ownerId)))?.isTrustedLender).toBe(
      true,
    );
    await admin.mutation(api.admin.revokeTrustedLender, {
      userId: ownerId,
      reason: "Item returned damaged",
    });
    expect((await t.run((ctx) => ctx.db.get(ownerId)))?.isTrustedLender).toBe(
      false,
    );
    const trust = (await auditRows(t)).filter((e) =>
      e.action.startsWith("trusted_lender"),
    );
    expect(
      trust.map((e) => [
        e.action,
        e.adminUserId,
        e.targetId,
        e.reason,
        e.details,
      ]),
    ).toEqual([
      [
        "trusted_lender_granted",
        adminId,
        ownerId,
        "Lent 10 items without issues",
        { previousTrustedLender: false },
      ],
      [
        "trusted_lender_revoked",
        adminId,
        ownerId,
        "Item returned damaged",
        { previousTrustedLender: true },
      ],
    ]);
  });

  it("refuses self-changes, no-ops, demo users and a missing revoke reason", async () => {
    const { t, admin, adminId, ownerId, seedOwnerId } = await setup();
    await expectCode(
      admin.mutation(api.admin.grantTrustedLender, { userId: adminId }),
      "NOT_ALLOWED",
    );
    await expectCode(
      admin.mutation(api.admin.revokeTrustedLender, {
        userId: ownerId,
        reason: "Not trusted",
      }),
      "NO_CHANGE",
    );
    await admin.mutation(api.admin.grantTrustedLender, { userId: ownerId });
    await expectCode(
      admin.mutation(api.admin.grantTrustedLender, { userId: ownerId }),
      "NO_CHANGE",
    );
    await expectCode(
      admin.mutation(api.admin.revokeTrustedLender, {
        userId: ownerId,
        reason: "",
      }),
      "INVALID",
    );
    await expectCode(
      admin.mutation(api.admin.grantTrustedLender, { userId: seedOwnerId }),
      "NOT_FOUND",
    );
    // Only the one successful grant was audited (plus the setRole bootstrap).
    expect(await auditRows(t)).toHaveLength(2);
  });

  it("is shown to members next to the owner, never to guests", async () => {
    const { t, admin, borrower, ownerId, listingId } = await setup();
    await admin.mutation(api.admin.grantTrustedLender, { userId: ownerId });
    const asMember = await borrower.query(api.listings.get, { id: listingId });
    expect(asMember && "owner" in asMember && asMember.owner).toMatchObject({
      displayName: "Olive T.",
      isTrustedLender: true,
    });
    const asGuest = await t.query(api.listings.get, { id: listingId });
    expect(asGuest).not.toHaveProperty("owner");
    expect(JSON.stringify(asGuest)).not.toContain("isTrustedLender");
  });

  it("grants no extra permissions to the Trusted Lender", async () => {
    const { t, admin, owner, ownerId, borrowerId } = await setup();
    await admin.mutation(api.admin.grantTrustedLender, { userId: ownerId });
    const otherListing = await listingOf(t, borrowerId);
    const someoneElses = await row(t, otherListing, ownerId, "pending");
    await expectCode(
      owner.mutation(api.loans.approve, { id: someoneElses }),
      "NOT_ALLOWED",
    );
    await expectCode(
      owner.mutation(api.admin.grantTrustedLender, { userId: borrowerId }),
      "FORBIDDEN",
    );
    expect(await owner.query(api.admin.whoami, {})).toEqual({ isAdmin: false });
  });
});

describe("users and audit log", () => {
  it("lists real members with activity, search and the trusted filter", async () => {
    const { t, admin, ownerId, borrowerId, listingId } = await setup();
    await row(t, listingId, borrowerId, "returned");
    await row(t, listingId, borrowerId, "borrowed");
    await admin.mutation(api.admin.grantTrustedLender, { userId: ownerId });

    const all = await admin.query(api.admin.users, { paginationOpts: page });
    expect(all.page.map((u) => u.name).sort()).toEqual([
      "Bruno Tester",
      "Dave Tester",
      "Olive Tester",
    ]);
    expect(JSON.stringify(all)).not.toMatch(/clerkId|user_|seed:/);
    const trusted = await admin.query(api.admin.users, {
      paginationOpts: page,
      trustedOnly: true,
    });
    expect(trusted.page.map((u) => u.name)).toEqual(["Olive Tester"]);
    const found = await admin.query(api.admin.users, {
      paginationOpts: page,
      search: "olive",
    });
    expect(found.page.map((u) => u.name)).toEqual(["Olive Tester"]);

    const detail = await admin.query(api.admin.user, { id: ownerId });
    expect(detail).toMatchObject({
      user: { name: "Olive Tester", isTrustedLender: true, role: "user" },
      activity: {
        listings: { active: 1, archived: 0, removed: 0 },
        lent: { total: 2, returned: 1, active: 1 },
        borrowed: { total: 0, returned: 0, active: 0 },
      },
      isSelf: false,
      audit: [{ action: "trusted_lender_granted", targetName: "Olive Tester" }],
    });
  });

  it("is readable only by admins, newest first, with operator entries", async () => {
    const { t, admin, owner, ownerId, listingId } = await setup();
    await admin.mutation(api.admin.grantTrustedLender, { userId: ownerId });
    vi.setSystemTime(NOW.getTime() + 60_000);
    await admin.mutation(api.admin.removeListing, {
      id: listingId,
      reason: "Spam listing",
    });
    const log = await admin.query(api.admin.auditLog, { paginationOpts: page });
    expect(log.page.map((e) => e.action)).toEqual([
      "listing_removed",
      "trusted_lender_granted",
      "admin_role_granted",
    ]);
    // The bootstrap entry has no admin: it was an operator action.
    expect(log.page.at(-1)).toMatchObject({
      admin: null,
      targetName: "Dave Tester",
      details: { previousRole: "user" },
    });
    await expectCode(
      owner.query(api.admin.auditLog, { paginationOpts: page }),
      "FORBIDDEN",
    );
    await expectCode(
      t.query(api.admin.auditLog, { paginationOpts: page }),
      "UNAUTHENTICATED",
    );
  });

  it("is append-only: entries never change after later actions", async () => {
    const { t, admin, ownerId } = await setup();
    await admin.mutation(api.admin.grantTrustedLender, { userId: ownerId });
    const before = await auditRows(t);
    await admin.mutation(api.admin.revokeTrustedLender, {
      userId: ownerId,
      reason: "Testing history",
    });
    const after = await auditRows(t);
    expect(after.slice(0, before.length)).toEqual(before);
    expect(after).toHaveLength(before.length + 1);
  });
});

describe("operator bootstrap (internal setRole)", () => {
  it("assigns and removes the admin role, never for demo users or no-ops", async () => {
    const { t, borrowerId, seedOwnerId, borrower } = await setup();
    await t.mutation(internal.admin.setRole, {
      userId: borrowerId,
      role: "admin",
      reason: "Second moderator",
    });
    expect(await borrower.query(api.admin.whoami, {})).toEqual({
      isAdmin: true,
    });
    await expectCode(
      t.mutation(internal.admin.setRole, { userId: borrowerId, role: "admin" }),
      "NO_CHANGE",
    );
    await expectCode(
      t.mutation(internal.admin.setRole, {
        userId: seedOwnerId,
        role: "admin",
      }),
      "NOT_FOUND",
    );
    await t.mutation(internal.admin.setRole, {
      userId: borrowerId,
      role: "user",
    });
    const roleEntries = (await auditRows(t)).filter((e) =>
      e.action.startsWith("admin_role"),
    );
    expect(roleEntries.map((e) => [e.action, e.adminUserId ?? null])).toEqual([
      ["admin_role_granted", null], // setup's bootstrap admin
      ["admin_role_granted", null],
      ["admin_role_revoked", null],
    ]);
  });
});
