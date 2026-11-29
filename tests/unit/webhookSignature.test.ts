// @vitest-environment edge-runtime
import { createHmac } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  signBody,
  tokensMatch,
  verifyBody,
} from "@convex/lib/webhookSignature";

/**
 * Phase 10 request signatures, with fake secrets only. This doesn't replace
 * the Step 1 test on the real n8n version.
 */
const SECRET = "fake-test-secret".padEnd(40, "x");
const bytes = (text: string) => new TextEncoder().encode(text);

describe("HMAC-SHA256 signatures", () => {
  it("matches the RFC 4231 example", async () => {
    const body = bytes("what do ya want for nothing?");
    const expected =
      "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843";
    expect(await signBody("Jefe", body)).toBe(expected);
    expect(await verifyBody("Jefe", body, expected)).toBe(true);
  });

  it("matches Node's HMAC, including for non-English text and secrets", async () => {
    for (const [secret, text] of [
      [SECRET, '{"v":1}'],
      [SECRET, '{"item":"Échelle 梯子 🪜"}'],
      ["geheim-é-秘密".padEnd(40, "x"), "línea 1\r\nlínea 2"],
      [SECRET, ""],
    ] as const) {
      const expected = createHmac("sha256", secret)
        .update(text, "utf8")
        .digest("hex");
      expect(await signBody(secret, bytes(text))).toBe(expected);
      expect(await verifyBody(secret, bytes(text), expected)).toBe(true);
    }
  });

  it("rejects changed bytes, other secrets and malformed signatures", async () => {
    const body = bytes('{"v":1}');
    const signature = await signBody(SECRET, body);
    expect(await verifyBody(SECRET, bytes('{"v": 1}'), signature)).toBe(false);
    expect(await verifyBody(SECRET, bytes('{"v":1}\n'), signature)).toBe(false);
    expect(await verifyBody(`${SECRET}x`, body, signature)).toBe(false);
    const flipped = (signature[0] === "0" ? "1" : "0") + signature.slice(1);
    for (const bad of [
      null,
      "",
      flipped,
      signature.slice(1),
      `${signature}0`,
      ` ${signature}`,
      `sha256=${signature}`,
      "g".repeat(64),
      "A".repeat(64),
    ]) {
      expect(await verifyBody(SECRET, body, bad), String(bad)).toBe(false);
    }
  });
});

describe("token comparison", () => {
  it("only accepts an identical token", async () => {
    expect(await tokensMatch(SECRET, SECRET)).toBe(true);
    for (const other of ["", `${SECRET}x`, SECRET.slice(1), ` ${SECRET}`]) {
      expect(await tokensMatch(other, SECRET)).toBe(false);
    }
  });
});
