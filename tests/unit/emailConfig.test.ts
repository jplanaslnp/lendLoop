import { describe, expect, it } from "vitest";

import {
  readAutomationConfig,
  readStartAt,
} from "@convex/lib/automationConfig";
import {
  canEmail,
  normalizeEmail,
  parseFrom,
  parseTestRecipients,
  readClerkKey,
  readProviderConfig,
  readWebhookConfig,
} from "@convex/lib/emailConfig";

/** Real email settings (Phase 10). Every value is fake. */
const NOW = Date.parse("2026-12-01T10:00:00Z");
const env = {
  AUTOMATION_ENABLED: "true",
  AUTOMATION_ENV: "development",
  NOTIFICATION_MODE: "resend",
  AUTOMATION_START_AT: "2026-12-01T08:00:00Z",
  EMAIL_START_AT: "2026-12-01T09:00:00Z",
  APP_PUBLIC_URL: "http://localhost:3000",
  RESEND_API_KEY: "re_fake_test_key",
  RESEND_WEBHOOK_SECRET: `whsec_${"A".repeat(32)}`,
  EMAIL_TEST_RECIPIENTS: "Me@Example.com, me+two@example.com",
  EMAIL_HASH_SECRET: "fake-test-hash".padEnd(32, "x"),
  CLERK_SECRET_KEY: "sk_test_faketestkey",
};

describe("addresses", () => {
  it("accept one plain address, in lowercase", () => {
    expect(normalizeEmail(" Me+Tag@Example.co.uk ")).toBe(
      "me+tag@example.co.uk",
    );
    for (const value of [
      null,
      "",
      "a",
      "a@b",
      "a@@example.com",
      "a b@example.com",
      "a@example.com,b@example.com",
      "Name <a@example.com>",
      "a@example.com\nb@example.com",
      ".a@example.com",
      "a..b@example.com",
      "a@-example.com",
      "é@example.com",
      `${"a".repeat(65)}@example.com`,
      `a@${"b".repeat(250)}.com`,
    ]) {
      expect(normalizeEmail(value), String(value)).toBeNull();
    }
  });

  it("need a short, fully valid test list, with no wildcard", () => {
    expect(parseTestRecipients(env.EMAIL_TEST_RECIPIENTS)).toEqual([
      "me@example.com",
      "me+two@example.com",
    ]);
    for (const value of [
      undefined,
      "",
      "*",
      "*@example.com",
      "@example.com",
      "a@example.com,",
      "a@example.com,*",
      Array(6).fill("a@example.com").join(","),
    ]) {
      expect(parseTestRecipients(value), String(value)).toBeNull();
    }
  });

  it("use Resend's test sender unless a valid one is set", () => {
    expect(parseFrom(undefined)).toBe("LendLoop <onboarding@resend.dev>");
    expect(parseFrom("LendLoop <Hello@mail.example.com>")).toBe(
      "LendLoop <hello@mail.example.com>",
    );
    for (const value of [
      "a@example.com",
      "LendLoop <nope>",
      "Lend\nLoop <a@example.com>",
      "LendLoop <a@example.com>\nBcc: b@example.com",
    ]) {
      expect(parseFrom(value), value).toBeNull();
    }
  });
});

describe("real email", () => {
  it("turns on only in development, with every setting valid", () => {
    expect(readAutomationConfig(NOW, env)).toEqual({
      enabled: true,
      environment: "development",
      mode: "resend",
      appUrl: "http://localhost:3000",
      startAt: Date.parse(env.EMAIL_START_AT),
    });
    for (const [name, value] of [
      ["APP_PUBLIC_URL", "http://lendloop.example"],
      ["RESEND_API_KEY", "key"],
      ["RESEND_WEBHOOK_SECRET", "whsec_short"],
      ["EMAIL_TEST_RECIPIENTS", "everyone"],
      ["EMAIL_HASH_SECRET", "short"],
      ["EMAIL_FROM", "nope"],
      ["CLERK_SECRET_KEY", "sk_live_faketestkey"],
    ] as const) {
      expect(readAutomationConfig(NOW, { ...env, [name]: value })).toEqual({
        enabled: false,
        reason: "EMAIL_SETTINGS_INVALID",
      });
    }
    const production = { ...env, AUTOMATION_ENV: "production" };
    expect(readAutomationConfig(NOW, production)).toMatchObject({
      enabled: false,
    });
    expect(readProviderConfig(production)).toBeNull();
    expect(readWebhookConfig(production)).toBeNull();
    expect(readClerkKey({ CLERK_SECRET_KEY: "sk_live_fake1234" })).toBeNull();
  });

  it("reaches members only when asked to, from our own domain", () => {
    expect(readProviderConfig(env)?.audience).toBe("test");
    const own = { EMAIL_FROM: "LendLoop <hello@mail.lendloop.be>" };
    const members = { ...env, ...own, EMAIL_AUDIENCE: "members" };
    expect(readProviderConfig(members)?.audience).toBe("members");
    expect(
      readProviderConfig({ ...members, EMAIL_TEST_RECIPIENTS: "" })
        ?.testRecipients,
    ).toEqual([]);
    for (const changes of [
      { EMAIL_FROM: undefined },
      { EMAIL_AUDIENCE: "everyone" },
      { EMAIL_AUDIENCE: "Members" },
      { EMAIL_TEST_RECIPIENTS: "nope" },
      { EMAIL_AUDIENCE: "", EMAIL_TEST_RECIPIENTS: "" },
    ]) {
      expect(readProviderConfig({ ...members, ...changes })).toBeNull();
    }
    const config = readProviderConfig(members)!;
    expect(canEmail(config, "real.person@member-mail.dev")).toBe(true);
    expect(canEmail(config, "person@example.com.au")).toBe(true);
    for (const address of [
      "qa+clerk_test@member-mail.dev",
      "a@example.com",
      "a@sub.example.net",
      "a@host.test",
      "delivered@resend.dev",
    ]) {
      expect(canEmail(config, address), address).toBe(false);
    }
  });

  it("uses the later start time, only in real-email mode", () => {
    const start = (changes: object) => readStartAt({ ...env, ...changes }, NOW);
    const [early, late] = [env.AUTOMATION_START_AT, env.EMAIL_START_AT];
    expect(start({})).toBe(Date.parse(late));
    expect(start({ EMAIL_START_AT: "2026-12-01T07:00:00Z" })).toBe(
      Date.parse(early),
    );
    expect(start({ NOTIFICATION_MODE: "mock" })).toBe(Date.parse(early));
    for (const value of [undefined, "", "2026-12-01T10:00:01Z"]) {
      expect(start({ EMAIL_START_AT: value })).toBeNull();
    }
  });
});
