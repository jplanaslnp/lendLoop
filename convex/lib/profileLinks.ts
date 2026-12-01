import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

/**
 * Profile links look like `/users/k7m2p9xq-marc-soler`. Only the code before
 * the first "-" finds the profile. The full name is decoration: it can
 * repeat, change or be missing. Codes are not secrets and grant no access
 * (convex/profiles.ts checks the viewer). The project owner chose to show
 * full names in links (docs/DECISIONS.md, "Member profiles").
 */

/** No vowels (so no words), and no 0/1/l, which are easy to misread. */
const ALPHABET = "23456789bcdfghjkmnpqrstvwxyz";
const CODE_LENGTH = 8;
const CODE = new RegExp(`^[${ALPHABET}]{${CODE_LENGTH}}$`);
/** With the code, stays under the 64 characters convex/profiles.ts accepts. */
const NAME_PART_MAX = 50;
const MAX_TRIES = 10;

function randomCode(): string {
  let code = "";
  for (let i = 0; i < CODE_LENGTH; i++) {
    code += ALPHABET.charAt(Math.floor(Math.random() * ALPHABET.length));
  }
  return code;
}

function findByCode(ctx: QueryCtx, code: string): Promise<Doc<"users"> | null> {
  return ctx.db
    .query("users")
    .withIndex("by_profileCode", (q) => q.eq("profileCode", code))
    .unique();
}

/**
 * An unused code. The check and the caller's write are one Convex
 * transaction, so two people can't get the same code at the same time.
 */
export async function newProfileCode(ctx: MutationCtx): Promise<string> {
  for (let i = 0; i < MAX_TRIES; i++) {
    const code = randomCode();
    if (!(await findByCode(ctx, code))) return code;
  }
  throw new Error("Could not create a unique profile code.");
}

/**
 * The full name for a link: "José Pérez" → "jose-perez". Leaves out words
 * that can't be written in plain letters or could be something else, such
 * as an email.
 */
export function linkName(name: string): string {
  return name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => /^[a-z]+(?:['’-][a-z]+)*\.?$/.test(word))
    .join("-")
    .replace(/['’.]/g, "")
    .slice(0, NAME_PART_MAX)
    .replace(/-+$/, "");
}

/**
 * The part of a profile link after `/users/`. Demo neighbours use their seed
 * key. Members without a code yet (it's added when they next open LendLoop
 * signed in) use their Convex ID.
 */
export function profileLinkId(user: Doc<"users">): string {
  if (user.seedKey !== undefined) return user.seedKey;
  if (user.profileCode === undefined) return user._id;
  const name = linkName(user.name);
  return name ? `${user.profileCode}-${name}` : user.profileCode;
}

/** The user a link points to. Older links with a Convex ID still work. */
export async function findByProfileLink(
  ctx: QueryCtx,
  id: string,
): Promise<Doc<"users"> | null> {
  const code = id.split("-", 1)[0] ?? "";
  if (CODE.test(code)) return findByCode(ctx, code);
  const userId = ctx.db.normalizeId("users", id);
  return userId ? ctx.db.get(userId) : null;
}
