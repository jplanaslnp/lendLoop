// @vitest-environment edge-runtime
import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";

import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { linkName } from "@convex/lib/profileLinks";
import schema from "@convex/schema";

const modules = import.meta.glob("../../convex/**/*.ts");
const issuer = "https://example.clerk.accounts.dev";

async function setup() {
  const t = convexTest(schema, modules);
  const viewer = t.withIdentity({ subject: "user_viewer", issuer });
  await viewer.mutation(api.users.ensureCurrent, {});
  const ids = await t.run(async (ctx) => {
    const ownerId = await ctx.db.insert("users", {
      clerkId: "user_olive",
      name: "Olive Owner",
      email: "olive@member-mail.dev",
      role: "admin",
      isTrustedLender: true,
      createdAt: 1,
      updatedAt: 1,
    });
    const addListing = (name: string, status: "active" | "archived") =>
      ctx.db.insert("listings", {
        ownerId,
        name,
        category: "diy",
        condition: "good",
        description: "A useful tool.",
        locationLabel: "Patershol, Gent",
        status,
        createdAt: 1,
        updatedAt: 1,
      });
    const listingId = await addListing("Ladder", "active");
    await addListing("Old saw", "archived");
    return { ownerId, listingId };
  });
  return { t, viewer, ...ids };
}

describe("profiles.get", () => {
  it("shows a member only the allowed fields and active listings", async () => {
    const { viewer, ownerId, listingId } = await setup();
    expect(await viewer.query(api.profiles.get, { id: ownerId })).toEqual({
      displayName: "Olive O.",
      imageUrl: null,
      isTrustedLender: true,
      area: "Patershol, Gent",
      items: [
        {
          id: listingId,
          name: "Ladder",
          category: "diy",
          mainPhoto: null,
          availability: "available",
        },
      ],
    });
  });

  it("shows a member who has no listings", async () => {
    const { t, viewer, ownerId, listingId } = await setup();
    await t.run((ctx) => ctx.db.patch(listingId, { status: "removed" }));
    expect(await viewer.query(api.profiles.get, { id: ownerId })).toMatchObject(
      { displayName: "Olive O.", area: null, items: [] },
    );
  });

  it("returns null to visitors without an enabled profile", async () => {
    const { t, viewer, ownerId } = await setup();
    const id = ownerId as string;
    expect(await t.query(api.profiles.get, { id })).toBeNull();
    const noProfile = t.withIdentity({ subject: "user_new", issuer });
    expect(await noProfile.query(api.profiles.get, { id })).toBeNull();

    await t.run(async (ctx) => {
      const row = await ctx.db
        .query("users")
        .withIndex("by_clerkId", (q) => q.eq("clerkId", "user_viewer"))
        .unique();
      await ctx.db.patch(row!._id, { disabledAt: 1 });
    });
    expect(await viewer.query(api.profiles.get, { id })).toBeNull();
  });

  it("returns null for disabled, malformed and other-table IDs", async () => {
    const { t, viewer, ownerId, listingId } = await setup();
    const otherIds: string[] = ["", "nope", "x".repeat(65), listingId];
    for (const id of otherIds) {
      expect(await viewer.query(api.profiles.get, { id })).toBeNull();
    }
    await t.run((ctx) =>
      ctx.db.patch(ownerId as Id<"users">, { disabledAt: 1 }),
    );
    expect(await viewer.query(api.profiles.get, { id: ownerId })).toBeNull();
  });
});

describe("profile links", () => {
  const profileCode = "k7m2p9xq";

  it("find the profile by the code, whatever the name says", async () => {
    const { t, viewer, ownerId } = await setup();
    await t.run((ctx) => ctx.db.patch(ownerId, { profileCode }));
    for (const id of [
      profileCode,
      `${profileCode}-olive-owner`,
      `${profileCode}-olive`,
      `${profileCode}-someone-else`,
      ownerId,
    ]) {
      expect(await viewer.query(api.profiles.get, { id })).toMatchObject({
        displayName: "Olive O.",
      });
    }
    for (const id of ["olive", "k7m2p9xr-olive", `x${profileCode}`]) {
      expect(await viewer.query(api.profiles.get, { id })).toBeNull();
    }
    const id = `${profileCode}-olive`;
    expect(await t.query(api.profiles.get, { id })).toBeNull();
  });

  it("use the code and full name, or the ID when there's no code", async () => {
    const { t, viewer, ownerId, listingId } = await setup();
    const link = () => viewer.query(api.listings.get, { id: listingId });
    expect(await link()).toMatchObject({ owner: { profileId: ownerId } });
    await t.run((ctx) => ctx.db.patch(ownerId, { profileCode }));
    expect(await link()).toMatchObject({
      owner: {
        displayName: "Olive O.",
        profileId: `${profileCode}-olive-owner`,
      },
    });
    expect(
      JSON.stringify(await t.query(api.listings.get, { id: listingId })),
    ).not.toContain(profileCode);
  });

  it("get one code per member, which never changes", async () => {
    const { t, viewer } = await setup();
    const codeOf = (subject: string) =>
      t.run(async (ctx) => {
        const user = await ctx.db
          .query("users")
          .withIndex("by_clerkId", (q) => q.eq("clerkId", subject))
          .unique();
        return user?.profileCode;
      });
    const first = await codeOf("user_viewer");
    expect(first).toMatch(/^[2-9b-df-hjkmnp-tv-z]{8}$/);

    const renamed = t.withIdentity({
      subject: "user_viewer",
      issuer,
      name: "New Name",
    });
    await renamed.mutation(api.users.ensureCurrent, {});
    expect(await codeOf("user_viewer")).toBe(first);

    const other = t.withIdentity({ subject: "user_other", issuer });
    await other.mutation(api.users.ensureCurrent, {});
    expect(await codeOf("user_other")).not.toBe(first);

    // An account from before codes existed gets one at the next sign-in.
    await t.run(async (ctx) => {
      const user = await ctx.db
        .query("users")
        .withIndex("by_clerkId", (q) => q.eq("clerkId", "user_viewer"))
        .unique();
      await ctx.db.patch(user!._id, { profileCode: undefined });
    });
    await viewer.mutation(api.users.ensureCurrent, {});
    expect(await codeOf("user_viewer")).toMatch(/^[2-9b-z]{8}$/);
  });

  it.each([
    ["José Pérez", "jose-perez"],
    ["  Jaume   Planas  Lanaspa ", "jaume-planas-lanaspa"],
    ["Martin Luther King Jr.", "martin-luther-king-jr"],
    ["Anne-Marie Dupont", "anne-marie-dupont"],
    ["O’Neil", "oneil"],
    ["someone@member-mail.dev", ""],
    ["Ana ana@member-mail.dev", "ana"],
    ["jaume1990", ""],
    [`${"a".repeat(49)} Perez`, "a".repeat(49)],
    ["a".repeat(120), "a".repeat(50)],
    ["李 雷", ""],
    ["", ""],
  ])("turn %j into %j", (name, expected) => {
    expect(linkName(name)).toBe(expected);
  });
});
