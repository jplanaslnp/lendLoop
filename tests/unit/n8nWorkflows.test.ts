// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * The n8n exports must stay inactive and private. The Phase 10 workflow is
 * mock-only. In Phase 11, n8n drives the reminders and Convex emails them.
 * These checks read the files; they can't prove how n8n runs them.
 */
type WorkflowNode = {
  name: string;
  type: string;
  parameters: Record<string, unknown>;
  [key: string]: unknown;
};
type Workflow = {
  active: boolean;
  nodes: WorkflowNode[];
  connections: Record<string, { main: { node: string }[][] }>;
  settings: Record<string, unknown>;
  [key: string]: unknown;
};

const DIR = join(process.cwd(), "n8n", "workflows");
const FILES = readdirSync(DIR).sort();
const text = (file: string) => readFileSync(join(DIR, file), "utf8");
const load = (file: string) => JSON.parse(text(file)) as Workflow;
const main = () => load("request-notification.json");

function nodeOf(workflow: Workflow, name: string): WorkflowNode {
  const node = workflow.nodes.find((n) => n.name === name);
  if (!node) throw new Error(`no node ${name}`);
  return node;
}

/** Names of the nodes each output of `name` leads to. */
const outputs = (workflow: Workflow, name: string) =>
  (workflow.connections[name]?.main ?? []).map((o) => o.map((c) => c.node));

describe("every workflow export", () => {
  it("is one of the three reviewed files", () => {
    expect(FILES).toEqual([
      "error-handler.json",
      "overdue-reminders.json",
      "request-notification.json",
    ]);
  });

  it("is inactive and saves no runs, except the error handler's alert log", () => {
    for (const file of FILES) {
      const workflow = load(file);
      expect(workflow.active, file).toBe(false);
      expect(workflow.settings, file).toEqual({
        executionOrder: "v1",
        saveDataErrorExecution: "none",
        // The error handler's saved successful runs are its logged alerts.
        saveDataSuccessExecution:
          file === "error-handler.json" ? "all" : "none",
        saveManualExecutions: false,
        saveExecutionProgress: false,
        executionTimeout: 300,
        availableInMCP: false,
        // Only the daily schedule depends on a time zone.
        ...(file === "overdue-reminders.json"
          ? { timezone: "Europe/Madrid" }
          : {}),
      });
    }
  });

  it("has no credentials, instance details, test data or real addresses", () => {
    for (const file of FILES) {
      const workflow = load(file);
      expect(Object.keys(workflow).sort(), file).toEqual([
        "active",
        "connections",
        "name",
        "nodes",
        "settings",
      ]);
      for (const node of workflow.nodes) {
        expect(node, node.name).not.toHaveProperty("credentials");
        expect(node, node.name).not.toHaveProperty("webhookId");
      }
      expect(text(file)).not.toMatch(
        /\$env|\$vars|process\.env|pinData|staticData|instanceId/,
      );
      expect(text(file)).not.toMatch(/[\w.+-]+@[\w-]+\.\w+/);
      for (const url of text(file).match(/https?:\/\/[^\s"'/]+/g) ?? []) {
        expect(url).toMatch(/^https:\/\/[A-Z-]+\.invalid$/);
      }
    }
  });

  it("uses only reviewed node types, with no code or email nodes", () => {
    const allowed = new Set(
      [
        "webhook",
        "crypto",
        "if",
        "respondToWebhook",
        "set",
        "httpRequest",
        "noOp",
        "errorTrigger",
        "scheduleTrigger",
        "splitOut",
        "stopAndError",
      ].map((type) => `n8n-nodes-base.${type}`),
    );
    for (const file of FILES) {
      for (const node of load(file).nodes) {
        expect(allowed.has(node.type), `${file}: ${node.type}`).toBe(true);
      }
      expect(text(file)).not.toMatch(/resend|smtp|sendgrid|mailgun/i);
    }
  });

  it("only links to nodes that exist", () => {
    for (const file of FILES) {
      const workflow = load(file);
      const names = new Set(workflow.nodes.map((n) => n.name));
      expect(names.size).toBe(workflow.nodes.length);
      for (const name of Object.keys(workflow.connections)) {
        expect(names.has(name), name).toBe(true);
        for (const target of outputs(workflow, name).flat()) {
          expect(names.has(target), target).toBe(true);
        }
      }
    }
  });
});

describe("the request workflow", () => {
  it("checks the token, then the raw-byte signature, before accepting", () => {
    const workflow = main();
    expect(nodeOf(workflow, "Webhook").parameters).toEqual({
      httpMethod: "POST",
      path: "REPLACE_WITH_LONG_RANDOM_PATH",
      authentication: "jwtAuth",
      responseMode: "responseNode",
      options: { rawBody: true },
    });
    expect(nodeOf(workflow, "Expected Signature").parameters).toMatchObject({
      action: "hmac",
      binaryData: true,
      binaryPropertyName: "data",
      type: "SHA256",
      encoding: "hex",
    });
    const path = [
      "Webhook",
      "Expected Signature",
      "Blind Expected",
      "Blind Received",
    ];
    for (const [index, name] of path.entries()) {
      expect(outputs(workflow, name)).toEqual([
        [path[index + 1] ?? "Is Request Valid"],
      ]);
    }
    expect(outputs(workflow, "Is Request Valid")).toEqual([
      ["Accept"],
      ["Reject"],
    ]);
    expect(nodeOf(workflow, "Accept").parameters).toEqual({
      respondWith: "noData",
      options: { responseCode: 202 },
    });
    expect(nodeOf(workflow, "Reject").parameters).toEqual({
      respondWith: "noData",
      options: { responseCode: 401 },
    });
    expect(outputs(workflow, "Reject")).toEqual([]);
  });

  it("checks the signature first, then the exact signed fields", () => {
    const rule = JSON.stringify(
      nodeOf(main(), "Is Request Valid").parameters.conditions,
    );
    for (const part of [
      "$json.expectedBlind === $json.receivedBlind",
      "/^[0-9a-f]{64}$/",
      ".length === 6",
      ".v === 1",
      "environment === 'development'",
      "purpose === 'dispatch'",
      "Number.isInteger",
      "<= 20",
      "Number.isSafeInteger",
      "<= 300000",
    ]) {
      expect(rule).toContain(part);
    }
    expect(rule.indexOf("expectedBlind")).toBeLessThan(
      rule.indexOf("Object.keys"),
    );
    expect(rule).not.toContain("||");
  });

  it("drops the request from its data before calling Convex", () => {
    const workflow = main();
    const reachable = ["Settings", "Build Claim", "Mock Step", "Build Result"];
    for (const name of reachable) {
      expect(nodeOf(workflow, name).parameters.includeOtherFields).toBe(false);
    }
  });

  it("sends the exact signed text, without redirects, retries or error runs", () => {
    const workflow = main();
    const requests = workflow.nodes.filter((n) =>
      n.type.endsWith(".httpRequest"),
    );
    expect(requests.map((n) => n.name)).toEqual(["Send Claim", "Send Result"]);
    for (const node of requests) {
      const kind = node.name === "Send Claim" ? "claim" : "result";
      expect(node).toMatchObject({
        onError: "continueRegularOutput",
        retryOnFail: false,
        parameters: {
          method: "POST",
          url: `={{ $('Settings').first().json.${kind}Url }}`,
          authentication: "none",
          contentType: "raw",
          rawContentType: "application/json",
          body: `={{ $json.${kind}Body }}`,
          options: {
            redirect: { redirect: { followRedirects: false } },
            response: { response: { fullResponse: true, neverError: true } },
            timeout: 10000,
          },
        },
      });
      const signer = node.name.replace("Send", "Sign");
      expect(nodeOf(workflow, signer).parameters.value).toBe(
        node.parameters.body,
      );
      expect(outputs(workflow, signer)).toEqual([[node.name]]);
    }
  });

  it("runs only the mock step, and only when Convex allows it", () => {
    const workflow = main();
    const rule = JSON.stringify(
      nodeOf(workflow, "Is Mock Allowed").parameters.conditions,
    );
    expect(rule).toContain("$json.statusCode === 200");
    expect(rule).toContain("$json.body?.result === 'mock'");
    expect(outputs(workflow, "Is Mock Allowed")).toEqual([
      ["Mock Step"],
      ["Done"],
    ]);
    const into = Object.keys(workflow.connections).filter((name) =>
      outputs(workflow, name).flat().includes("Mock Step"),
    );
    expect(into).toEqual(["Is Mock Allowed"]);
  });
});

describe("the overdue reminders workflow", () => {
  const reminders = () => load("overdue-reminders.json");
  const rule = (name: string) =>
    JSON.stringify(nodeOf(reminders(), name).parameters.conditions);

  it("runs once a day and has no other trigger", () => {
    const workflow = reminders();
    expect(nodeOf(workflow, "Every Day").parameters).toEqual({
      rule: {
        interval: [
          {
            field: "days",
            daysInterval: 1,
            triggerAtHour: 9,
            triggerAtMinute: 0,
          },
        ],
      },
    });
    const targets = new Set(
      Object.keys(workflow.connections).flatMap((name) =>
        outputs(workflow, name).flat(),
      ),
    );
    expect(
      workflow.nodes.map((n) => n.name).filter((name) => !targets.has(name)),
    ).toEqual(["Every Day"]);
  });

  it("gets the list, then sends and saves each reminder", () => {
    const workflow = reminders();
    const path = [
      "Every Day",
      "Settings",
      "Build Due",
      "Sign Due",
      "Get Due",
      "Is Due List Valid",
      "Any Due",
      "Split Reminders",
      "Build Send",
      "Sign Send",
      "Send Reminder",
      "Has Outcome",
      "Build Result",
      "Sign Result",
      "Save Result",
      "Is Result Saved",
      "Done",
    ];
    for (const [index, name] of path.slice(0, -1).entries()) {
      expect(outputs(workflow, name)[0], name).toEqual([path[index + 1]]);
    }
    expect(nodeOf(workflow, "Split Reminders").parameters).toEqual({
      fieldToSplitOut: "body.reminderKeys",
      include: "noOtherFields",
      options: { destinationFieldName: "reminderKey" },
    });
    for (const name of [
      "Settings",
      "Build Due",
      "Build Send",
      "Build Result",
    ]) {
      expect(nodeOf(workflow, name).parameters.includeOtherFields).toBe(false);
    }
  });

  it("sends the exact signed text, and retries only safe requests", () => {
    const workflow = reminders();
    const requests = workflow.nodes.filter((n) =>
      n.type.endsWith(".httpRequest"),
    );
    const prefixes = { "Get Due": "due", "Send Reminder": "send" } as Record<
      string,
      string
    >;
    expect(requests.map((n) => n.name)).toEqual([
      "Get Due",
      "Send Reminder",
      "Save Result",
    ]);
    for (const node of requests) {
      const prefix = prefixes[node.name] ?? "result";
      // Convex makes a repeated request harmless (tests/convex/reminders).
      expect(node).toMatchObject({
        onError: "continueRegularOutput",
        retryOnFail: true,
        maxTries: 3,
        parameters: {
          method: "POST",
          url: `={{ $('Settings').first().json.${prefix}Url }}`,
          authentication: "none",
          contentType: "raw",
          rawContentType: "application/json",
          body: `={{ $json.${prefix}Body }}`,
          options: {
            redirect: { redirect: { followRedirects: false } },
            response: { response: { fullResponse: true, neverError: true } },
          },
        },
      });
      const signer = Object.keys(workflow.connections).find((name) =>
        outputs(workflow, name).flat().includes(node.name),
      )!;
      expect(nodeOf(workflow, signer).parameters.value).toBe(
        node.parameters.body,
      );
    }
  });

  it("uses a different signed purpose for each step", () => {
    const built = (name: string) =>
      JSON.stringify(nodeOf(reminders(), name).parameters);
    expect(built("Build Due")).toContain("purpose: 'reminders-due'");
    expect(built("Build Send")).toContain("purpose: 'reminder-send'");
    expect(built("Build Result")).toContain("purpose: 'reminder-result'");
  });

  it("finishes the other reminders before marking the run as failed", () => {
    const workflow = reminders();
    for (const name of [
      "Is Due List Valid",
      "Has Outcome",
      "Is Result Saved",
    ]) {
      expect(rule(name)).toContain("$json.statusCode === 200");
      expect(outputs(workflow, name)[1], name).toEqual(["Fail Run"]);
    }
    expect(outputs(workflow, "Any Due")[1]).toEqual(["Done"]);
    expect(nodeOf(workflow, "Fail Run").parameters).toEqual({
      errorType: "errorMessage",
      errorMessage:
        "A reminder step failed. Check automation:status in Convex.",
    });
    // n8n (executionOrder v1) runs the upper branch first.
    const y = (name: string) =>
      (nodeOf(workflow, name).position as [number, number])[1];
    expect(y("Build Result")).toBeLessThan(y("Fail Run"));
    expect(y("Done")).toBeLessThan(y("Fail Run"));
  });
});

describe("the error handler", () => {
  it("keeps only the workflow name and execution ID, and sends nothing", () => {
    const workflow = load("error-handler.json");
    expect(workflow.nodes.map((n) => n.name)).toEqual([
      "Error Trigger",
      "Keep Safe Fields",
    ]);
    const { parameters } = nodeOf(workflow, "Keep Safe Fields");
    expect(parameters.includeOtherFields).toBe(false);
    const { assignments } = parameters.assignments as {
      assignments: { name: string; value: string }[];
    };
    expect(assignments.map((a) => [a.name, a.value])).toEqual([
      ["workflowName", "={{ $json.workflow.name }}"],
      ["executionId", "={{ String($json.execution?.id ?? 'none') }}"],
    ]);
    expect(outputs(workflow, "Keep Safe Fields")).toEqual([]);
  });
});
