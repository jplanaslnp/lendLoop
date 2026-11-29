/**
 * One HTTPS request with a time limit. Redirects aren't followed, and
 * nothing is logged: an error message could contain an address or a key.
 * Null means no complete answer, so a request may still have been handled.
 */
export async function requestJson(
  url: string,
  init: { method?: string; headers: Record<string, string>; body?: string },
  timeoutMs: number,
): Promise<{ status: number; body: unknown } | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      ...init,
      // Resend refuses requests without one.
      headers: { ...init.headers, "User-Agent": "LendLoop/1.0" },
      redirect: "manual",
      signal: controller.signal,
    });
    const text = await response.text();
    let body: unknown = null;
    try {
      body = JSON.parse(text);
    } catch {
      // Some errors have no JSON body; the status still counts.
    }
    return { status: response.status, body };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
