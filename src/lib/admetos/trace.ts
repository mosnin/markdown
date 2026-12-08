import { logger } from "@/lib/logger";

/**
 * Every call Poggle makes to Admetos (discovery, keys, the token endpoint, the
 * event bus) carries a W3C `traceparent` and leaves one log line with the same
 * trace id, so a request can be followed across both services. A caller that
 * already has a `traceparent` (an inbound request it is serving) keeps its
 * trace id and gets a fresh span id; otherwise a new trace starts.
 *
 * Logged: method, host, path, status, duration and the trace id. Never the
 * query string, headers or body: they carry codes, secrets and tokens.
 */

const TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;

function randomHex(bytes: number): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

function nonZeroHex(bytes: number): string {
  for (;;) {
    const hex = randomHex(bytes);
    if (/[^0]/.test(hex)) return hex;
  }
}

/** A child traceparent of `parent` when it is valid, else the root of a new sampled trace. */
export function traceparent(parent?: string | null): string {
  const m = parent ? TRACEPARENT.exec(parent.trim().toLowerCase()) : null;
  const traceId = m && /[^0]/.test(m[1]!) ? m[1]! : nonZeroHex(16);
  const flags = m ? m[3]! : "01";
  return `00-${traceId}-${nonZeroHex(8)}-${flags}`;
}

export function traceIdOf(header: string): string | null {
  return TRACEPARENT.exec(header)?.[1] ?? null;
}

type LogSink = Pick<typeof logger, "info" | "warn">;

/** Wraps a fetch so each request carries a traceparent and is logged once. */
export function tracingFetch(inner?: typeof fetch, log: LogSink = logger): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    const header = traceparent(request.headers.get("traceparent"));
    request.headers.set("traceparent", header);
    const url = new URL(request.url);
    const fields = { traceparent: header, trace_id: traceIdOf(header), method: request.method, host: url.host, path: url.pathname };
    const started = Date.now();
    try {
      const res = await (inner ?? globalThis.fetch)(request);
      log.info({ ...fields, status: res.status, ms: Date.now() - started }, "admetos_call");
      return res;
    } catch (err) {
      log.warn({ ...fields, error: (err as Error)?.name ?? "Error", ms: Date.now() - started }, "admetos_call_failed");
      throw err;
    }
  };
}

/** The fetch Poggle uses for Admetos: traced and logged. */
export const admetosFetch: typeof fetch = tracingFetch();

/**
 * A fetch whose requests continue `parent` (a traceparent captured from an
 * earlier request, carried in an Inngest event) unless the call already has
 * its own. `inner` is normally `admetosFetch`, which then makes each call a
 * child span of `parent`. With no valid parent it is `inner` unchanged.
 */
export function continuingTrace(parent: string | null | undefined, inner: typeof fetch = admetosFetch): typeof fetch {
  if (!parent || !TRACEPARENT.test(parent.trim().toLowerCase())) return inner;
  return (input, init) => {
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    if (!headers.has("traceparent")) headers.set("traceparent", parent.trim().toLowerCase());
    return inner(input, { ...init, headers });
  };
}
