import { emailEnv, emailSettingsReady, type EmailEnv } from "./emailConfig";

/**
 * Automation settings (Phase 10), read from the Convex deployment
 * environment. Delivery is off unless every check passes. Only development is
 * approved, in two modes: `mock` (the default, through n8n) and `resend`
 * (real email, sent by Convex without n8n; see emailConfig.ts). Any other value, or an
 * incomplete email setup, turns delivery off instead of falling back. Recording outbox events doesn't
 * depend on any of this. Every setting is unset until an operator adds it;
 * `readDeliveryConfig` is what the sender needs before it may start.
 */
export type AutomationEnv = EmailEnv & {
  AUTOMATION_ENABLED?: string;
  NOTIFICATION_MODE?: string;
  AUTOMATION_START_AT?: string;
  EMAIL_START_AT?: string;
  LENDLOOP_N8N_TO_CONVEX_HMAC_SECRET?: string;
  AUTOMATION_HEALTH_TOKEN?: string;
  N8N_WEBHOOK_URL?: string;
  N8N_WEBHOOK_TOKEN?: string;
  LENDLOOP_CONVEX_TO_N8N_HMAC_SECRET?: string;
};

export type DeliveryMode = "mock" | "resend";

export type AutomationConfig =
  | {
      enabled: false;
      reason:
        | "OFF"
        | "ENVIRONMENT_NOT_APPROVED"
        | "MODE_NOT_APPROVED"
        | "START_TIME_INVALID"
        | "EMAIL_SETTINGS_INVALID";
    }
  | {
      enabled: true;
      environment: "development";
      mode: DeliveryMode;
      /** Null when missing or invalid; only mock mode allows that. */
      appUrl: string | null;
      /** Events for changes made before this instant are never processed. */
      startAt: number;
    };

/**
 * The app's origin for email links, or null. HTTPS only (plain HTTP just
 * for localhost), with no credentials, path, query or fragment.
 */
export function parseAppUrl(value: string | undefined): string | null {
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const secure =
    url.protocol === "https:" ||
    (url.protocol === "http:" && url.hostname === "localhost");
  if (
    !secure ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    return null;
  }
  return url.origin;
}

const UTC_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;

/**
 * When automation was first turned on (`AUTOMATION_START_AT`, a UTC time such
 * as "2026-12-01T09:00:00Z"), or null when it is missing, invalid or still in
 * the future. Set it once: don't move it earlier or reset it after a pause.
 *
 * Real email also needs `EMAIL_START_AT`, and the later time counts, so
 * switching from mock to real email never emails old events. Set it to the
 * current time whenever real email is turned on; never move it earlier.
 */
export function readStartAt(env: AutomationEnv, now: number): number | null {
  const startAt = parseStart(env.AUTOMATION_START_AT, now);
  if (startAt === null || env.NOTIFICATION_MODE !== "resend") return startAt;
  const emailStartAt = parseStart(env.EMAIL_START_AT, now);
  return emailStartAt === null ? null : Math.max(startAt, emailStartAt);
}

/** A UTC time that isn't in the future, or null. */
export function parseStart(
  value: string | undefined,
  now: number,
): number | null {
  if (!value || !UTC_TIME.test(value)) return null;
  const at = Date.parse(value);
  // The second check rejects impossible dates that roll over.
  if (
    !Number.isFinite(at) ||
    new Date(at).toISOString().slice(0, 19) !== value.slice(0, 19)
  ) {
    return null;
  }
  return at > 0 && at <= now ? at : null;
}

export const SECRET_MIN_BYTES = 32;

/** The secret when it is long enough; randomness can't be checked here. */
function usableSecret(value: string | undefined): string | null {
  return value && new TextEncoder().encode(value).length >= SECRET_MIN_BYTES
    ? value
    : null;
}

/**
 * What the signed endpoints need, or null. Separate from
 * `readAutomationConfig` so results of claimed attempts can still be
 * recorded while automation is paused.
 */
export function readEndpointConfig(
  env: AutomationEnv = deploymentEnv(),
): { environment: "development"; secret: string } | null {
  const secret = usableSecret(env.LENDLOOP_N8N_TO_CONVEX_HMAC_SECRET);
  return env.AUTOMATION_ENV === "development" && secret
    ? { environment: "development", secret }
    : null;
}

export function readHealthToken(
  env: AutomationEnv = deploymentEnv(),
): string | null {
  return usableSecret(env.AUTOMATION_HEALTH_TOKEN);
}

/** This deployment's automation settings, read by name. */
export function deploymentEnv(): AutomationEnv {
  return {
    ...emailEnv(),
    AUTOMATION_ENABLED: process.env.AUTOMATION_ENABLED,
    NOTIFICATION_MODE: process.env.NOTIFICATION_MODE,
    AUTOMATION_START_AT: process.env.AUTOMATION_START_AT,
    EMAIL_START_AT: process.env.EMAIL_START_AT,
    LENDLOOP_N8N_TO_CONVEX_HMAC_SECRET:
      process.env.LENDLOOP_N8N_TO_CONVEX_HMAC_SECRET,
    AUTOMATION_HEALTH_TOKEN: process.env.AUTOMATION_HEALTH_TOKEN,
    N8N_WEBHOOK_URL: process.env.N8N_WEBHOOK_URL,
    N8N_WEBHOOK_TOKEN: process.env.N8N_WEBHOOK_TOKEN,
    LENDLOOP_CONVEX_TO_N8N_HMAC_SECRET:
      process.env.LENDLOOP_CONVEX_TO_N8N_HMAC_SECRET,
  };
}

export function readAutomationConfig(
  now: number,
  env: AutomationEnv = deploymentEnv(),
): AutomationConfig {
  if (env.AUTOMATION_ENABLED !== "true") {
    return { enabled: false, reason: "OFF" };
  }
  if (env.AUTOMATION_ENV !== "development") {
    return { enabled: false, reason: "ENVIRONMENT_NOT_APPROVED" };
  }
  const mode = env.NOTIFICATION_MODE ?? "mock";
  if (mode !== "mock" && mode !== "resend") {
    return { enabled: false, reason: "MODE_NOT_APPROVED" };
  }
  const startAt = readStartAt(env, now);
  if (startAt === null) {
    return { enabled: false, reason: "START_TIME_INVALID" };
  }
  const appUrl = parseAppUrl(env.APP_PUBLIC_URL);
  if (mode === "resend" && (appUrl === null || !emailSettingsReady(env))) {
    return { enabled: false, reason: "EMAIL_SETTINGS_INVALID" };
  }
  return {
    enabled: true,
    environment: "development",
    mode,
    appUrl,
    startAt,
  };
}

/** A production-style n8n webhook path with a long random part. */
const WEBHOOK_PATH = /^\/webhook\/[A-Za-z0-9_-]{20,128}$/;

/**
 * The n8n webhook URL, or null. HTTPS only, written exactly as it will be
 * requested: no credentials, query, fragment or `/webhook-test/`.
 */
export function parseWebhookUrl(value: string | undefined): string | null {
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  return url.protocol === "https:" &&
    url.username === "" &&
    url.password === "" &&
    // Not `search`/`hash`: both are empty for a bare "?" or "#".
    !/[?#]/.test(value) &&
    WEBHOOK_PATH.test(url.pathname) &&
    url.href === value
    ? url.href
    : null;
}

export type DeliveryConfig = {
  environment: "development";
  url: string;
  /** Signs a short-lived access token (JWT); never sent itself. */
  accessSecret: string;
  hmacSecret: string;
};

/**
 * Everything needed to send mock events to n8n and receive their claims, or
 * null. Always null in real-email mode, which never contacts n8n. The
 * sender checks this before it starts any event, so a missing setting can't
 * use up attempts. All four secrets must be different.
 */
export function readDeliveryConfig(
  now: number,
  env: AutomationEnv = deploymentEnv(),
): DeliveryConfig | null {
  const automation = readAutomationConfig(now, env);
  const endpoints = readEndpointConfig(env);
  const url = parseWebhookUrl(env.N8N_WEBHOOK_URL);
  const accessSecret = usableSecret(env.N8N_WEBHOOK_TOKEN);
  const hmacSecret = usableSecret(env.LENDLOOP_CONVEX_TO_N8N_HMAC_SECRET);
  const healthToken = readHealthToken(env);
  if (
    !automation.enabled ||
    automation.mode !== "mock" ||
    !endpoints ||
    !url ||
    !accessSecret ||
    !hmacSecret ||
    !healthToken
  ) {
    return null;
  }
  const secrets = [accessSecret, hmacSecret, endpoints.secret, healthToken];
  if (new Set(secrets).size !== secrets.length) return null;
  return {
    environment: automation.environment,
    url,
    accessSecret,
    hmacSecret,
  };
}

/** Whether events can be delivered now, in the current mode. */
export function canDeliver(now: number): boolean {
  const automation = readAutomationConfig(now);
  return (
    automation.enabled &&
    (automation.mode === "resend" || readDeliveryConfig(now) !== null)
  );
}
