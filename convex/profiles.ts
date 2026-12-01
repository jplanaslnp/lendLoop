import { v, type Infer } from "convex/values";

import { query } from "./_generated/server";
import { getActiveMember } from "./lib/auth";
import { ACTIVE_LISTINGS_MAX } from "./lib/listingRules";
import { findByProfileLink } from "./lib/profileLinks";
import { availabilityOf, photosOf, toOwner } from "./listings";
import { categoryValidator } from "./schema";

/**
 * Another member's read-only profile page. It shows only what members can
 * already see on product pages: the short name, avatar, Trusted Lender badge
 * and active listings. It never returns the full name, email, address, role,
 * Clerk ID, join date or loan history. (Profile links do include the full
 * name: convex/lib/profileLinks.ts.)
 */

const ID_MAX = 64;

const memberProfileDto = v.object({
  displayName: v.string(),
  imageUrl: v.union(v.string(), v.null()),
  isTrustedLender: v.boolean(),
  /** Approximate area of the newest active listing, if there is one. */
  area: v.union(v.string(), v.null()),
  items: v.array(
    v.object({
      id: v.id("listings"),
      name: v.string(),
      category: categoryValidator,
      mainPhoto: v.union(v.string(), v.null()),
      availability: v.union(v.literal("available"), v.literal("borrowed")),
    }),
  ),
});

export type MemberProfile = Infer<typeof memberProfileDto>;

/**
 * For signed-in, enabled members only. Anyone else gets null, the same
 * answer as for an unknown, malformed or disabled profile link. `id` only
 * chooses the profile to show; the caller comes from the verified token.
 */
export const get = query({
  args: { id: v.string() },
  returns: v.union(memberProfileDto, v.null()),
  handler: async (ctx, { id }) => {
    if (!(await getActiveMember(ctx))) return null;
    if (id.length === 0 || id.length > ID_MAX) return null;
    const user = await findByProfileLink(ctx, id);
    if (!user || user.disabledAt !== undefined) return null;

    const listings = await ctx.db
      .query("listings")
      .withIndex("by_owner_and_status", (q) =>
        q.eq("ownerId", user._id).eq("status", "active"),
      )
      .order("desc")
      .take(ACTIVE_LISTINGS_MAX);

    const items: MemberProfile["items"] = [];
    for (const listing of listings) {
      items.push({
        id: listing._id,
        name: listing.name,
        category: listing.category,
        mainPhoto: (await photosOf(ctx, listing))[0]?.src ?? null,
        availability: await availabilityOf(ctx, listing._id),
      });
    }

    const { displayName, imageUrl, isTrustedLender } = toOwner(user);
    return {
      displayName,
      imageUrl,
      isTrustedLender,
      area: listings[0]?.locationLabel ?? null,
      items,
    };
  },
});
