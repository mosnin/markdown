import {isPrismaVerificationEnabled} from "@/server/prisma-postgres/db";
import {prismaVerification} from "@/server/prisma-postgres/verification";
import { isDeepStrictEqual } from "node:util";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  apply,
  blocked,
  command,
  type Snapshot,
} from "@/lib/assurance/process";
import { admetosOrgForWorkspace } from "./admetos_bus_service";
import { z } from "zod";

type Actor = {
  workspaceId: string;
  userId: string | null;
  clientId: string | null;
};
type Row = {
  actor: string | null;
  client_id: string | null;
  seq: number;
  command: z.infer<typeof command>;
  snapshot: Snapshot;
  created_at: string;
  run: string;
  check_id: string | null;
  drift: boolean;
};
const select =
  "actor,client_id,seq,command,snapshot,created_at,run,check_id,drift";
function query(workspace: string) {
  return createAdminClient()
    .from("assurance_events")
    .select(select)
    .eq("workspace_id", workspace);
}
async function signals(workspace: string, run: string) {
  const db = createAdminClient();
  const [a, b] = await Promise.all([
    db
      .from("state_checks")
      .select("id,subject,effect,result,created_at")
      .eq("workspace_id", workspace)
      .eq("run_ref", run)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(1)
      .maybeSingle(),
    db
      .from("context_records")
      .select("id")
      .eq("workspace_id", workspace)
      .eq("run_ref", run)
      .eq("drift_status", "drifted")
      .limit(1)
      .maybeSingle(),
  ]);
  if (a.error || b.error) throw Error("Cannot resolve workspace checks");
  return { check: a.data, drift: !!b.data };
}
export async function inspect(
  workspace: string,
  run: string,
  before = 2147483647,
) {
  if (isPrismaVerificationEnabled()) return prismaVerification().inspect(workspace,run,before);
  z.uuid().parse(run);
  const { data, error } = await query(workspace)
    .eq("run", run)
    .lt("seq", before)
    .order("seq", { ascending: false })
    .limit(50);
  if (error) throw Error("Cannot read checkpoints");
  const rows = (data ?? []) as Row[];
  const sig = await signals(workspace, run);
  const head = rows[0];
  return {
    rows,
    ...sig,
    hold: head
      ? blocked(head.snapshot, Date.now(), sig.check, sig.drift)
      : undefined,
  };
}
export async function recent(workspace: string) {
  if (isPrismaVerificationEnabled()) return prismaVerification().recent(workspace);
  const { data, error } = await query(workspace)
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) throw Error("Cannot read processes");
  const seen = new Set<string>();
  return (data as Row[]).filter((r) => !seen.has(r.run) && !!seen.add(r.run));
}
export async function record(actor: Actor, input: unknown, human = false) {
  if (isPrismaVerificationEnabled()) return prismaVerification().record(actor,input,human);
  const c = command.parse(input);
  if (
    !actor.userId ||
    (!human && ["approve","reject", "resume", "complete", "canary"].includes(c.action))
  )
    throw Error("Human review required");
  const w = actor.workspaceId;
  const old = await query(w).eq("request", c.request).maybeSingle();
  if (old.error) throw Error("Cannot check request");
  if (old.data) {
    if (
      old.data.actor !== actor.userId ||
      old.data.client_id !== actor.clientId ||
      !isDeepStrictEqual(c, old.data.command)
    )
      throw Error("Request conflict");
    return old.data;
  }
  const { rows, check, drift } = await inspect(w, c.run);
  if ((rows[0]?.seq ?? 0) !== c.expected) throw Error("Stale revision");
  const bound = c.action === "open" ? c.contract : rows[0]?.snapshot.contract;
  if (c.action !== "stop" &&
      (!bound || bound.org !== await admetosOrgForWorkspace(createAdminClient(), w)))
    throw Error("Assurance requires the linked workspace organization");
  const snapshot = apply(
    rows[0]?.snapshot ?? null,
    c,
    actor.userId,
    Date.now(),
    check,
    drift,
  );
  const result = await createAdminClient()
    .from("assurance_events")
    .insert({
      workspace_id: w,
      run: c.run,
      seq: c.expected + 1,
      request: c.request,
      actor: actor.userId,
      client_id: actor.clientId,
      command: c,
      snapshot,
      check_id: check?.id ?? null,
      drift,
    })
    .select(select)
    .single();
  if (result.error)
    throw Error("Could not append checkpoint. Reload the current revision.");
  return result.data;
}
