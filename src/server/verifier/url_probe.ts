import { ssrfCheck } from "@/app/api/agent/tools/web_fetch/route";
import { FETCH_TIMEOUT_MS, MAX_READ_BYTES, type UrlProbe } from "@/lib/verifier/effects";

/**
 * The real URL probe for `url_serves`: one GET, no redirects followed (a
 * redirect is the answer), a deadline, and at most MAX_READ_BYTES read. The
 * SSRF guard is the one the agent web_fetch tool uses: http(s) only, no
 * loopback, private, link-local or internal hostnames. The body is read only
 * when the claim names text to look for, and is never kept.
 */
export function httpUrlProbe(doFetch: typeof fetch = fetch): UrlProbe {
  return async (url, opts) => {
    const readBody = opts?.readBody ?? true;
    const guard = ssrfCheck(url);
    if (!guard.ok) return { ok: false, reason: guard.reason ?? "url not allowed" };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await doFetch(url, {
        method: "GET",
        redirect: "manual",
        headers: { "user-agent": "Poggle-Verifier/1.0", accept: "text/html,application/json,text/plain,*/*" },
        signal: controller.signal,
      });
      let text = "";
      let bytes = 0;
      if (!readBody) {
        // The status is the whole answer: never wait on a body that may not end.
        await res.body?.cancel().catch(() => {});
        return { ok: true, status: res.status, contentType: res.headers.get("content-type"), text, bytes };
      }
      const reader = res.body?.getReader();
      if (reader) {
        const decoder = new TextDecoder();
        while (bytes < MAX_READ_BYTES) {
          const { done, value } = await reader.read();
          if (done) break;
          bytes += value.byteLength;
          text += decoder.decode(value, { stream: true });
        }
        await reader.cancel().catch(() => {});
      }
      return { ok: true, status: res.status, contentType: res.headers.get("content-type"), text, bytes };
    } catch (err) {
      const reason = err instanceof Error && err.name === "AbortError" ? "timed out" : "network error";
      return { ok: false, reason };
    } finally {
      clearTimeout(timer);
    }
  };
}
