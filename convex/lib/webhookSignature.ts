/**
 * HMAC-SHA256 over the exact body bytes, as lowercase hex (Phase 10). The
 * timestamp, purpose and event are inside the body, so they are signed too.
 * The key is the secret's UTF-8 bytes, like n8n's Crypto node.
 *
 * Tested with the real development n8n. Repeat that test after n8n updates.
 */
export const SIGNATURE_HEADER = "X-LendLoop-Signature";

const SIGNATURE = /^[0-9a-f]{64}$/;

type Bytes = Uint8Array<ArrayBuffer>;

function importKey(secret: string, usage: "sign" | "verify") {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    [usage],
  );
}

export async function signBody(secret: string, body: Bytes): Promise<string> {
  const key = await importKey(secret, "sign");
  const signature = await crypto.subtle.sign("HMAC", key, body);
  return Array.from(new Uint8Array(signature), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

/** Web Crypto's `verify` does the comparison. */
export async function verifyBody(
  secret: string,
  body: Bytes,
  signature: string | null,
): Promise<boolean> {
  if (signature === null || !SIGNATURE.test(signature)) return false;
  const expected = new Uint8Array(32);
  for (let i = 0; i < expected.length; i++) {
    expected[i] = Number.parseInt(signature.slice(i * 2, i * 2 + 2), 16);
  }
  const key = await importKey(secret, "verify");
  return crypto.subtle.verify("HMAC", key, expected, body);
}

/** Compares two tokens through their hashes, without stopping early. */
export async function tokensMatch(a: string, b: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);
  const left = new Uint8Array(hashA);
  const right = new Uint8Array(hashB);
  let difference = left.length ^ right.length;
  for (let i = 0; i < left.length; i++) {
    difference |= (left[i] ?? 0) ^ (right[i] ?? 0);
  }
  return difference === 0;
}
