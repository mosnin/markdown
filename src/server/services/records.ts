import {isPrismaVerificationEnabled} from "@/server/prisma-postgres/db";
import {prismaVerification} from "@/server/prisma-postgres/verification";
import { isDeepStrictEqual } from "node:util";
import { createAdminClient } from "@/lib/supabase/admin";
import { entry, filter, RecordConflict, validateNext } from "@/lib/records";

export async function history(workspace: string, input: unknown) {
  if (isPrismaVerificationEnabled()) return prismaVerification().history(workspace,input);
  const f = filter.parse(input);
  let q = createAdminClient()
    .from("record_history")
    .select(
      "id,origin,seq,actor,client_id,created_at,kind,subject,title,payload",
    )
    .eq("workspace_id", workspace);
  if (f.id) q = q.eq("id", f.id);
  if (f.id || f.origin) q = q.eq("origin", f.origin ?? "custom");
  if (f.revision) q = q.eq("seq", f.revision);
  if (f.subject) q = q.eq("subject", f.subject);
  if (f.kind) q = q.eq("kind", f.kind);
  if (f.before) q = q.lt("seq", f.before);
  const { data, error } = await q
    .order(f.id ? "seq" : "created_at", { ascending: false })
    .limit(50);
  if (error || !Array.isArray(data)) throw Error("Cannot read records");
  return data;
}
export async function append(
  actor: {
    workspaceId: string;
    userId: string | null;
    clientId: string | null;
  },
  input: unknown,
) {
  if (isPrismaVerificationEnabled()) return prismaVerification().append(actor,input);
  if (!actor.userId) throw Error("Sign in first");
  const c = entry.parse(input);
  const { expected, ...body } = c;
  const row = {
    ...body,
    workspace_id: actor.workspaceId,
    actor: actor.userId,
    client_id: actor.clientId,
    seq: expected + 1,
  };
  const table = () => createAdminClient().from("record_entries");
  const prior = await table()
    .select("*")
    .eq("workspace_id", actor.workspaceId)
    .eq("request", body.request)
    .maybeSingle();
  if (prior.error) throw Error("Cannot check request");
  if (prior.data) {
    const { created_at, ...saved } = prior.data;
    if (!isDeepStrictEqual(saved, row)) throw new RecordConflict("Request conflict");
    return { ...saved, created_at };
  }
  const last = await table()
    .select("seq,subject,kind")
    .eq("workspace_id", actor.workspaceId)
    .eq("id", body.id)
    .order("seq", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (last.error) throw Error("Cannot check revision");
  validateNext(c, last.data);
  const result = await table().insert(row).select("*").single();
  if (result.error || !result.data) throw Error("Cannot confirm revision");
  return result.data;
}
