import type { GraphReader } from "@/lib/graph/graph_reader";

/** A read-only equality check. The origin and organization are server-owned.
 * Never forward these credentials to a graph-provided URL, or follow a redirect.
 */
export function operateProof(
  org: string,
  send: typeof fetch = fetch,
): NonNullable<GraphReader["confirmOperate"]> {
  return async ({ urn, event, state }) => {
    try {
      const origin = new URL(process.env.OPERATE_PROOF_ORIGIN ?? "");
      if (
        origin.protocol !== "https:" ||
        origin.username ||
        origin.password ||
        origin.href !== origin.origin + "/"
      )
        return false;
      const keys = JSON.parse(process.env.OPERATE_PROOF_KEYS ?? "{}");
      const key = keys[org];
      const id = /^urn:admetos:operate:task:([a-zA-Z0-9_-]{1,128})$/.exec(
        urn,
      )?.[1];
      if (
        !id ||
        !/^org_[A-Za-z0-9_-]{1,120}$/.test(org) ||
        typeof key !== "string" ||
        key.length < 32
      )
        return false;
      const result = await send(new URL("/admetos/task-proof", origin), {
        method: "POST",
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(4_000),
        headers: {
          "Content-Type": "application/json",
          "X-Admetos-Org": org,
          authorization: "Bearer " + key,
        },
        body: JSON.stringify({ id, event, state }),
      });
      return result.status === 204;
    } catch {
      return false;
    }
  };
}
