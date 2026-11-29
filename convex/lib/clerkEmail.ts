import { normalizeEmail } from "./emailConfig";
import { requestJson } from "./httpJson";

/**
 * A member's current primary address, asked from Clerk right before an email
 * is sent. A changed, removed or unverified address is noticed at once, and
 * LendLoop doesn't need its own copy.
 */
export type EmailLookup =
  | { email: string }
  | {
      code:
        | "NO_EMAIL"
        | "RECIPIENT_MISSING"
        | "RECIPIENT_DISABLED"
        | "LOOKUP_FAILED"
        | "SETUP_ERROR";
    };

const TIMEOUT_MS = 3_000;

type ClerkUser = {
  id?: unknown;
  banned?: unknown;
  primary_email_address_id?: unknown;
  email_addresses?: unknown;
};

type ClerkEmail = {
  id?: unknown;
  email_address?: unknown;
  verification?: { status?: unknown } | null;
};

/** Reads only the fields it needs; anything unexpected means no email. */
export function verifiedEmailOf(user: unknown, clerkId: string): EmailLookup {
  if (typeof user !== "object" || user === null) {
    return { code: "LOOKUP_FAILED" };
  }
  const { id, banned, primary_email_address_id, email_addresses } =
    user as ClerkUser;
  if (id !== clerkId || !Array.isArray(email_addresses)) {
    return { code: "LOOKUP_FAILED" };
  }
  if (banned === true) return { code: "RECIPIENT_DISABLED" };
  if (typeof primary_email_address_id !== "string") return { code: "NO_EMAIL" };
  const primary = (email_addresses as (ClerkEmail | null)[]).find(
    (address) => address?.id === primary_email_address_id,
  );
  const email =
    primary?.verification?.status === "verified"
      ? normalizeEmail(primary.email_address)
      : null;
  return email ? { email } : { code: "NO_EMAIL" };
}

export async function findVerifiedEmail(
  secretKey: string,
  clerkId: string,
): Promise<EmailLookup> {
  if (!/^user_[A-Za-z0-9]{1,100}$/.test(clerkId)) {
    return { code: "RECIPIENT_MISSING" };
  }
  const answer = await requestJson(
    `https://api.clerk.com/v1/users/${clerkId}`,
    { headers: { Authorization: `Bearer ${secretKey}` } },
    TIMEOUT_MS,
  );
  if (!answer) return { code: "LOOKUP_FAILED" };
  if (answer.status === 200) return verifiedEmailOf(answer.body, clerkId);
  if (answer.status === 404) return { code: "RECIPIENT_MISSING" };
  return answer.status === 401 || answer.status === 403
    ? { code: "SETUP_ERROR" }
    : { code: "LOOKUP_FAILED" };
}
