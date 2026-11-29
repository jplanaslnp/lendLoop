/**
 * Real email settings (Phase 10), read from the Convex deployment
 * environment. Real email only works in development for now. By default it
 * only goes to the listed test addresses; `EMAIL_AUDIENCE=members` opens it
 * to members with a verified address, and needs our own sending domain.
 */
export type EmailEnv = {
  AUTOMATION_ENV?: string;
  APP_PUBLIC_URL?: string;
  RESEND_API_KEY?: string;
  RESEND_WEBHOOK_SECRET?: string;
  EMAIL_FROM?: string;
  EMAIL_AUDIENCE?: string;
  EMAIL_TEST_RECIPIENTS?: string;
  EMAIL_HASH_SECRET?: string;
  CLERK_SECRET_KEY?: string;
};

export function emailEnv(): EmailEnv {
  return {
    AUTOMATION_ENV: process.env.AUTOMATION_ENV,
    APP_PUBLIC_URL: process.env.APP_PUBLIC_URL,
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    RESEND_WEBHOOK_SECRET: process.env.RESEND_WEBHOOK_SECRET,
    EMAIL_FROM: process.env.EMAIL_FROM,
    EMAIL_AUDIENCE: process.env.EMAIL_AUDIENCE,
    EMAIL_TEST_RECIPIENTS: process.env.EMAIL_TEST_RECIPIENTS,
    EMAIL_HASH_SECRET: process.env.EMAIL_HASH_SECRET,
    CLERK_SECRET_KEY: process.env.CLERK_SECRET_KEY,
  };
}

const EMAIL_MAX = 254;
const MAX_TEST_RECIPIENTS = 5;
/** Plain ASCII addresses: no names, quotes, line breaks or "*". */
const EMAIL =
  /^[a-z0-9!#$%&'+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/;

/** The address in lowercase, or null when it isn't one plain address. */
export function normalizeEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  return email.length <= EMAIL_MAX &&
    email.indexOf("@") <= 64 &&
    EMAIL.test(email)
    ? email
    : null;
}

/** The listed test addresses, or null if the list or any entry is invalid. */
export function parseTestRecipients(
  value: string | undefined,
): string[] | null {
  if (!value) return null;
  const emails = value.split(",").map(normalizeEmail);
  const valid = emails.filter((email): email is string => email !== null);
  return valid.length === emails.length && valid.length <= MAX_TEST_RECIPIENTS
    ? valid
    : null;
}

/** Reserved domains, Resend's test inboxes and Clerk's test accounts. */
const NOT_REAL =
  /\+clerk_test@|[@.](?:example\.(?:com|net|org)|resend\.dev|example|test|invalid|localhost)$/;

/** Whether a normalized address may be emailed. */
export function canEmail(
  config: Pick<ProviderConfig, "audience" | "testRecipients">,
  email: string,
): boolean {
  return config.audience === "members"
    ? !NOT_REAL.test(email)
    : config.testRecipients.includes(email);
}

/** Resend's shared test sender; it can only email the account's owner. */
const DEFAULT_FROM = "LendLoop <onboarding@resend.dev>";

export function parseFrom(value: string | undefined): string | null {
  if (!value) return DEFAULT_FROM;
  const match = /^([A-Za-z0-9 ]{1,40}) <([^<>]+)>$/.exec(value);
  const email = normalizeEmail(match?.[2]);
  return match && email ? `${match[1]} <${email}>` : null;
}

const HASH_SECRET_MIN_BYTES = 32;

function hashSecret(env: EmailEnv): string | null {
  const value = env.EMAIL_HASH_SECRET;
  return value &&
    new TextEncoder().encode(value).length >= HASH_SECRET_MIN_BYTES
    ? value
    : null;
}

export type ProviderConfig = {
  environment: "development";
  apiKey: string;
  from: string;
  audience: "test" | "members";
  /** Never empty for the `test` audience. */
  testRecipients: string[];
  hashSecret: string;
};

/** What sending through Resend needs, or null. */
export function readProviderConfig(
  env: EmailEnv = emailEnv(),
): ProviderConfig | null {
  const apiKey = env.RESEND_API_KEY;
  const from = parseFrom(env.EMAIL_FROM);
  const audience = env.EMAIL_AUDIENCE || "test";
  const testRecipients =
    audience === "members" && !env.EMAIL_TEST_RECIPIENTS
      ? []
      : parseTestRecipients(env.EMAIL_TEST_RECIPIENTS);
  const secret = hashSecret(env);
  if (
    env.AUTOMATION_ENV !== "development" ||
    !apiKey ||
    !/^re_[A-Za-z0-9_]{8,}$/.test(apiKey) ||
    !from ||
    (audience !== "test" && audience !== "members") ||
    // Resend's shared sender can't reach members, and it tracks opens.
    (audience === "members" && from.endsWith("@resend.dev>")) ||
    !testRecipients ||
    !secret
  ) {
    return null;
  }
  return {
    environment: "development",
    apiKey,
    from,
    audience,
    testRecipients,
    hashSecret: secret,
  };
}

/** A Clerk **development** key; a live key is refused. */
export function readClerkKey(env: EmailEnv = emailEnv()): string | null {
  const key = env.CLERK_SECRET_KEY;
  return key && /^sk_test_[A-Za-z0-9]{8,}$/.test(key) ? key : null;
}

/**
 * What the Resend webhook needs, or null. It doesn't depend on the delivery
 * mode, so late bounces still arrive in mock mode or during a pause.
 */
export function readWebhookConfig(env: EmailEnv = emailEnv()): {
  environment: "development";
  secret: string;
  hashSecret: string;
} | null {
  const secret = env.RESEND_WEBHOOK_SECRET;
  const hash = hashSecret(env);
  return env.AUTOMATION_ENV === "development" &&
    secret &&
    /^whsec_[A-Za-z0-9+/]{24,}={0,2}$/.test(secret) &&
    hash
    ? { environment: "development", secret, hashSecret: hash }
    : null;
}

/** True when everything real email needs is valid. */
export function emailSettingsReady(env: EmailEnv = emailEnv()): boolean {
  return (
    readProviderConfig(env) !== null &&
    readClerkKey(env) !== null &&
    readWebhookConfig(env) !== null
  );
}
