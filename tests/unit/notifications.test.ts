import { describe, expect, it } from "vitest";

import type { Id } from "@convex/_generated/dataModel";
import {
  parseAppUrl,
  parseWebhookUrl,
  readAutomationConfig,
  readDeliveryConfig,
  readEndpointConfig,
  readHealthToken,
  readStartAt,
} from "@convex/lib/automationConfig";
import { TRANSITIONS, type TransitionName } from "@convex/lib/lifecycle";
import { NAME_MAX } from "@convex/lib/listingRules";
import {
  checkRecipient,
  classifyNotification,
  isNotificationCurrent,
  notificationKey,
  NOTIFICATION_STATUS,
  OUTDATED_AFTER_MS,
  recipientIdFor,
  type Notification,
  type NotificationKind,
} from "@convex/lib/notifications";
import {
  formatLoanDates,
  renderNotification,
  safeItemName,
} from "@convex/lib/notificationTemplates";

/** Phase 10 outbox rules, email templates and settings (pure functions). */

const KINDS = Object.keys(NOTIFICATION_STATUS) as NotificationKind[];

describe("who is notified", () => {
  it("tells the owner about a new request", () => {
    expect(
      classifyNotification({ from: null, to: "pending", actor: "borrower" }),
    ).toEqual({ kind: "request_created", recipientRole: "owner" });
  });

  it("covers every lifecycle transition; overdue uses daily reminders instead", () => {
    const expected: Record<TransitionName, Notification | null> = {
      approve: { kind: "request_approved", recipientRole: "borrower" },
      decline: { kind: "request_declined", recipientRole: "borrower" },
      markReady: { kind: "ready_for_pickup", recipientRole: "borrower" },
      confirmPickup: { kind: "pickup_confirmed", recipientRole: "owner" },
      markReturned: { kind: "return_marked", recipientRole: "owner" },
      confirmReturn: { kind: "return_confirmed", recipientRole: "borrower" },
      cancelByBorrower: {
        kind: "cancelled_by_borrower",
        recipientRole: "owner",
      },
      cancelByOwner: { kind: "cancelled_by_owner", recipientRole: "borrower" },
      markOverdue: null,
    };
    for (const name of Object.keys(TRANSITIONS) as TransitionName[]) {
      const { from, to, actor } = TRANSITIONS[name];
      for (const status of from) {
        expect(
          classifyNotification({ from: status, to, actor }),
          `${name} from ${status}`,
        ).toEqual(expected[name]);
      }
    }
  });

  it("tells the borrower about automatic declines and unavailable items", () => {
    expect(
      classifyNotification({
        from: "pending",
        to: "declined",
        actor: "system",
        reason: "dates_taken",
      }),
    ).toEqual({ kind: "request_dates_taken", recipientRole: "borrower" });
    for (const change of [
      { actor: "owner", reason: "listing_archived" },
      { actor: "system", reason: "listing_removed" },
    ] as const) {
      expect(
        classifyNotification({ from: "pending", to: "cancelled", ...change }),
      ).toEqual({ kind: "listing_unavailable", recipientRole: "borrower" });
    }
  });

  it("notifies nobody, without throwing, for impossible combinations", () => {
    for (const change of [
      { from: "approved", to: "pending", actor: "borrower" },
      { from: null, to: "pending", actor: "system" },
      { from: "pending", to: "approved", actor: "borrower" },
      { from: "pending", to: "declined", actor: "system" },
      { from: "pending", to: "cancelled", actor: "system" },
      {
        from: "pending",
        to: "cancelled",
        actor: "borrower",
        reason: "listing_removed",
      },
    ] as const) {
      expect(classifyNotification(change)).toBeNull();
    }
  });

  it("skips a notice only if the recipient knows, or it misleads or is old", () => {
    const approved = {
      kind: "request_approved",
      recipientRole: "borrower",
      currentStatus: "ready_for_pickup",
      laterActors: ["owner"],
      ageMs: 4_000,
    } as const;
    // The owner moved on quickly, so the borrower still needs to hear.
    expect(isNotificationCurrent(approved)).toBe(true);
    expect(
      isNotificationCurrent({ ...approved, ageMs: OUTDATED_AFTER_MS }),
    ).toBe(true);
    for (const changes of [
      { laterActors: ["owner", "borrower"], currentStatus: "borrowed" },
      { laterActors: ["owner"], currentStatus: "cancelled" },
      { laterActors: ["system"], currentStatus: "declined" },
      { ageMs: OUTDATED_AFTER_MS + 1 },
    ] as const) {
      expect(isNotificationCurrent({ ...approved, ...changes })).toBe(false);
    }
    // The current status always counts, however late the notice is.
    for (const kind of KINDS) {
      expect(
        isNotificationCurrent({
          kind,
          recipientRole: "owner",
          currentStatus: NOTIFICATION_STATUS[kind],
          laterActors: [],
          ageMs: 10 * OUTDATED_AFTER_MS,
        }),
      ).toBe(true);
    }
  });

  it("takes the recipient from the request, with one key per event and role", () => {
    const request = {
      ownerId: "owner-id" as Id<"users">,
      borrowerId: "borrower-id" as Id<"users">,
    };
    expect(recipientIdFor(request, "owner")).toBe("owner-id");
    expect(recipientIdFor(request, "borrower")).toBe("borrower-id");
    const eventId = "event-id" as Id<"requestEvents">;
    expect(notificationKey(eventId, "owner")).toBe(
      "request-event:event-id:owner:v1",
    );
    expect(notificationKey(eventId, "owner")).not.toBe(
      notificationKey(eventId, "borrower"),
    );
  });
});

describe("whether a recipient may be notified", () => {
  it("needs an enabled, real member", () => {
    expect(checkRecipient({})).toEqual({ user: {} });
    expect(checkRecipient(null)).toEqual({ code: "RECIPIENT_MISSING" });
    expect(checkRecipient({ disabledAt: 1 })).toEqual({
      code: "RECIPIENT_DISABLED",
    });
    expect(checkRecipient({ seedKey: "demo", disabledAt: 1 })).toEqual({
      code: "RECIPIENT_DEMO",
    });
  });
});

describe("email templates", () => {
  const input = {
    itemName: "Step Ladder",
    startDate: "2026-12-01",
    endDate: "2026-12-04",
    appUrl: "https://lendloop.example",
  };

  it("renders every kind with only the item, dates, status and a link", () => {
    const toOwner = new Set<NotificationKind>([
      "request_created",
      "pickup_confirmed",
      "return_marked",
      "cancelled_by_borrower",
    ]);
    const subjects = new Set<string>();
    for (const kind of KINDS) {
      const email = renderNotification({ kind, ...input });
      const link = `https://lendloop.example${
        toOwner.has(kind) ? "/lending" : "/borrowing"
      }`;
      for (const body of [email.text, email.html]) {
        expect(body).toContain("Step Ladder");
        expect(body).toContain("Dec 1, 2026 – Dec 3, 2026");
        expect(body).toContain(link);
        expect(body.match(/https?:\/\//g)).toHaveLength(1);
        expect(body).toContain("You received this service email");
      }
      expect(email.text).toContain("Item: Step Ladder");
      expect(email.text).toMatch(/Status: \S/);
      expect(email.html.length).toBeLessThan(10_000);
      // No images or other remote content.
      expect(email.html).not.toMatch(/<img|<script|<link|<style|src=|url\(/i);
      expect(email.subject).toContain("Step Ladder");
      expect(renderNotification({ kind, ...input })).toEqual(email);
      subjects.add(email.subject);
    }
    expect(KINDS).toHaveLength(12);
    expect(subjects.size).toBe(12);
  });

  it("has no link or hidden text until the app has an HTTPS address", () => {
    for (const kind of KINDS) {
      const email = renderNotification({
        kind,
        ...input,
        appUrl: "http://localhost:3000",
      });
      for (const body of [email.text, email.html]) {
        expect(body).not.toMatch(/localhost|https?:|href=|display:none/);
        expect(body).toContain("Open LendLoop in your browser");
      }
      const hosted = renderNotification({ kind, ...input });
      expect(hosted.html).not.toContain("display:none");
      expect(hosted.html).not.toContain("in your browser to continue");
    }
  });

  it("never mentions admins or removal when an item is unavailable", () => {
    const email = renderNotification({ kind: "listing_unavailable", ...input });
    expect(`${email.subject} ${email.text}`).not.toMatch(
      /admin|remov|archiv|moderat/i,
    );
  });

  it("escapes item names in HTML and keeps them on one line", () => {
    const email = renderNotification({
      kind: "request_created",
      ...input,
      itemName: '<b>Saw</b> & "Drill"\r\nBcc: someone\'s',
    });
    expect(email.html).toContain(
      "&lt;b&gt;Saw&lt;/b&gt; &amp; &quot;Drill&quot; Bcc: someone&#39;s",
    );
    expect(email.html).not.toContain("<b>");
    expect(email.subject).not.toMatch(/[\r\n]/);
  });

  it("replaces item names that email apps could turn into links", () => {
    for (const name of [
      "https://evil.example/login",
      "Free drill www.evil.com",
      "evil.com",
      "mail me@evil.com",
      "mailto:someone",
      "evil​.​com",
      "evil．com",
      "evil。com",
      "пример.рф",
      "10.0.0.1",
      "",
      "​",
    ]) {
      expect(safeItemName(name), JSON.stringify(name)).toBe("Shared item");
    }
    for (const name of [
      "Drill 3.5mm",
      "Saw (12 V)",
      "Café table",
      "Nº 2 rake",
    ]) {
      expect(safeItemName(name)).toBe(name.normalize("NFKC"));
    }
    expect(Array.from(safeItemName("x".repeat(200)))).toHaveLength(NAME_MAX);
  });

  it("shows the last day of use, across months, years and leap days", () => {
    expect(formatLoanDates("2026-12-01", "2026-12-02")).toBe("Dec 1, 2026");
    expect(formatLoanDates("2026-12-30", "2027-01-03")).toBe(
      "Dec 30, 2026 – Jan 2, 2027",
    );
    expect(formatLoanDates("2028-02-28", "2028-03-01")).toBe(
      "Feb 28, 2028 – Feb 29, 2028",
    );
    expect(() => formatLoanDates("2026-02-31", "2026-03-02")).toThrow();
  });
});

describe("automation settings", () => {
  const NOW = Date.parse("2026-12-01T10:00:00Z");
  const START = "2026-12-01T09:00:00Z";
  const on = {
    AUTOMATION_ENABLED: "true",
    AUTOMATION_ENV: "development",
    AUTOMATION_START_AT: START,
  };

  it("is off unless it is explicitly turned on", () => {
    for (const value of [undefined, "", "false", "TRUE", "1", "yes", " true"]) {
      expect(
        readAutomationConfig(NOW, { ...on, AUTOMATION_ENABLED: value }),
      ).toEqual({ enabled: false, reason: "OFF" });
    }
  });

  it("only accepts development", () => {
    for (const value of [undefined, "", "production", "staging"]) {
      expect(
        readAutomationConfig(NOW, { ...on, AUTOMATION_ENV: value }),
      ).toEqual({ enabled: false, reason: "ENVIRONMENT_NOT_APPROVED" });
    }
  });

  it("defaults to mock, and turns off for any unknown mode", () => {
    for (const value of ["", "test", "live", "MOCK", "RESEND"]) {
      expect(
        readAutomationConfig(NOW, { ...on, NOTIFICATION_MODE: value }),
      ).toEqual({ enabled: false, reason: "MODE_NOT_APPROVED" });
    }
    for (const value of [undefined, "mock"]) {
      expect(
        readAutomationConfig(NOW, { ...on, NOTIFICATION_MODE: value }),
      ).toEqual({
        enabled: true,
        environment: "development",
        mode: "mock",
        appUrl: null,
        startAt: Date.parse(START),
      });
    }
  });

  it("needs a valid UTC start time that isn't in the future", () => {
    for (const value of [
      undefined,
      "",
      "now",
      "1764579600000",
      "2026-12-01",
      "2026-12-01T09:00:00",
      "2026-12-01T09:00:00+01:00",
      "2026-02-31T09:00:00Z",
      "2026-11-30T24:00:00Z",
      "2026-12-01T10:00:01Z",
    ]) {
      expect(
        readAutomationConfig(NOW, { ...on, AUTOMATION_START_AT: value }),
        String(value),
      ).toEqual({ enabled: false, reason: "START_TIME_INVALID" });
    }
    expect(
      readStartAt({ AUTOMATION_START_AT: "2026-12-01T10:00:00.000Z" }, NOW),
    ).toBe(NOW);
  });

  it("keeps the endpoints off without development and long secrets", () => {
    const secret = "fake-test-secret".padEnd(32, "x");
    const name = "LENDLOOP_N8N_TO_CONVEX_HMAC_SECRET";
    expect(readEndpointConfig({})).toBeNull();
    expect(readEndpointConfig({ [name]: secret })).toBeNull();
    for (const env of [
      { AUTOMATION_ENV: "production", [name]: secret },
      { AUTOMATION_ENV: "development" },
      { AUTOMATION_ENV: "development", [name]: secret.slice(1) },
    ]) {
      expect(readEndpointConfig(env)).toBeNull();
    }
    expect(
      readEndpointConfig({ AUTOMATION_ENV: "development", [name]: secret }),
    ).toEqual({ environment: "development", secret });

    expect(readHealthToken({})).toBeNull();
    expect(
      readHealthToken({ AUTOMATION_HEALTH_TOKEN: secret.slice(1) }),
    ).toBeNull();
    expect(readHealthToken({ AUTOMATION_HEALTH_TOKEN: secret })).toBe(secret);
  });

  it("accepts only an exact HTTPS webhook URL with a long path", () => {
    const path = "fake-test-webhook-path";
    const valid = `https://n8n.example/webhook/${path}`;
    expect(parseWebhookUrl(valid)).toBe(valid);
    for (const value of [
      undefined,
      "",
      "not a url",
      `http://n8n.example/webhook/${path}`,
      `https://n8n.example/webhook-test/${path}`,
      `https://n8n.example/webhook/../webhook-test/${path}`,
      `https://n8n.example/x/../webhook/${path}`,
      "https://n8n.example/webhook/short",
      "https://n8n.example/",
      `https://user:pass@n8n.example/webhook/${path}`,
      `${valid}?a=1`,
      `${valid}?`,
      `${valid}#a`,
      `${valid}#`,
      `${valid}/`,
      ` ${valid}`,
    ]) {
      expect(parseWebhookUrl(value), String(value)).toBeNull();
    }
  });

  it("needs every delivery setting, and four different secrets", () => {
    const secret = (name: string) => `fake-test-${name}`.padEnd(40, "x");
    const complete = {
      ...on,
      N8N_WEBHOOK_URL: "https://n8n.example/webhook/fake-test-webhook-path",
      N8N_WEBHOOK_TOKEN: secret("access"),
      LENDLOOP_CONVEX_TO_N8N_HMAC_SECRET: secret("outgoing"),
      LENDLOOP_N8N_TO_CONVEX_HMAC_SECRET: secret("incoming"),
      AUTOMATION_HEALTH_TOKEN: secret("health"),
    };
    expect(readDeliveryConfig(NOW, complete)).toEqual({
      environment: "development",
      url: complete.N8N_WEBHOOK_URL,
      accessSecret: complete.N8N_WEBHOOK_TOKEN,
      hmacSecret: complete.LENDLOOP_CONVEX_TO_N8N_HMAC_SECRET,
    });
    expect(readDeliveryConfig(NOW, {})).toBeNull();
    for (const name of Object.keys(complete) as (keyof typeof complete)[]) {
      for (const value of [undefined, "", "short"]) {
        expect(
          readDeliveryConfig(NOW, { ...complete, [name]: value }),
          `${name}=${value}`,
        ).toBeNull();
      }
    }
    expect(
      readDeliveryConfig(NOW, { ...complete, NOTIFICATION_MODE: "live" }),
    ).toBeNull();

    const secrets = [
      "N8N_WEBHOOK_TOKEN",
      "LENDLOOP_CONVEX_TO_N8N_HMAC_SECRET",
      "LENDLOOP_N8N_TO_CONVEX_HMAC_SECRET",
      "AUTOMATION_HEALTH_TOKEN",
    ] as const;
    for (const a of secrets) {
      for (const b of secrets) {
        if (a === b) continue;
        expect(
          readDeliveryConfig(NOW, { ...complete, [a]: complete[b] }),
          `${a} = ${b}`,
        ).toBeNull();
      }
    }
  });

  it("accepts only a plain app origin for links", () => {
    expect(parseAppUrl("https://lendloop.example/")).toBe(
      "https://lendloop.example",
    );
    expect(parseAppUrl("http://localhost:3000")).toBe("http://localhost:3000");
    for (const value of [
      undefined,
      "",
      "not a url",
      "http://lendloop.example",
      "javascript:alert(1)",
      "https://user:pass@lendloop.example",
      "https://lendloop.example/path",
      "https://lendloop.example/?a=1",
      "https://lendloop.example/#a",
    ]) {
      expect(parseAppUrl(value), String(value)).toBeNull();
    }
  });
});
