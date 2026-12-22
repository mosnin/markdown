import { isPrismaVerificationEnabled } from "@/server/prisma-postgres/db";
import { prismaContext } from "@/server/prisma-postgres/context";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Belief, DriftCounts, DriftJudgement, DriftStatus } from "@/lib/ledger/drift";
import type { ClaimedEffect, StateCheck } from "@/lib/verifier/effects";
import type { ContextItem, ContextRecord, StateCheckRow } from "@/server/domain/types/context_ledger";

/**
 * The context ledger and state checks. Pure data access; the rules live in
 * src/lib/ledger, src/lib/verifier and src/server/services/context_ledger_service.ts.
 */

export interface RecordContextInput {
  workspace_id: string;
  agent_ref: string;
  run_ref: string | null;
  decision: string | null;
  subject_urn: string | null;
  decided_at: string;
  created_by: string | null;
  client_id: string | null;
  items: Belief[];
}

/** A record and its beliefs, written in one transaction (record_context). */
export async function insertContextRecord(supabase: SupabaseClient, input: RecordContextInput): Promise<string> {
  if(isPrismaVerificationEnabled())return prismaContext().insert(input);
  const { items, ...record } = input;
  const { data, error } = await supabase.rpc("record_context", { p_record: record, p_items: items });
  if (error) throw error;
  return data as string;
}

export async function getContextRecord(
  supabase: SupabaseClient,
  workspaceId: string,
  id: string,
): Promise<ContextRecord | null> {
  if(isPrismaVerificationEnabled())return prismaContext().get(workspaceId,id);
  const { data, error } = await supabase
    .from("context_records")
    .select("*")
    .eq("workspace_id", workspaceId)
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  return (data as ContextRecord | null) ?? null;
}

export async function listContextItems(supabase: SupabaseClient, recordId: string,workspaceId?:string): Promise<ContextItem[]> {
  if(isPrismaVerificationEnabled()){if(!workspaceId)throw Error("Workspace is required");return prismaContext().items(workspaceId,recordId)}
  const { data, error } = await supabase
    .from("context_items")
    .select("*")
    .eq("record_id", recordId)
    .order("position", { ascending: true })
    .limit(100);
  if (error) throw error;
  return (data ?? []) as ContextItem[];
}

export async function listContextRecords(
  supabase: SupabaseClient,
  workspaceId: string,
  opts: { agentRef?: string; runRef?: string; limit?: number } = {},
): Promise<ContextRecord[]> {
  if(isPrismaVerificationEnabled())return prismaContext().list(workspaceId,opts);
  let q = supabase
    .from("context_records")
    .select("*")
    .eq("workspace_id", workspaceId)
    .order("decided_at", { ascending: false });
  if (opts.agentRef) q = q.eq("agent_ref", opts.agentRef);
  if (opts.runRef) q = q.eq("run_ref", opts.runRef);
  const { data, error } = await q.limit(Math.min(opts.limit ?? 100, 1000));
  if (error) throw error;
  return (data ?? []) as ContextRecord[];
}

/** A drift check's results, the record's counts, and drift.detected the first time (record_context_drift). */
export async function saveDrift(
  supabase: SupabaseClient,
  recordId: string,
  summary: DriftCounts & { status: DriftStatus },
  results: (DriftJudgement & { id: string })[],
  workspaceId?:string,
): Promise<void> {
  if(isPrismaVerificationEnabled()){if(!workspaceId)throw Error("Workspace is required");return prismaContext().saveDrift(workspaceId,recordId,summary,results)}
  const { error } = await supabase.rpc("record_context_drift", {
    p_record_id: recordId,
    p_summary: summary,
    p_results: results.map((r) => ({
      id: r.id,
      result: r.result,
      detail: r.detail,
      evidence: {
        ...(r.graph_urn ? { graph_urn: r.graph_urn } : {}),
        ...(r.graph_time ? { graph_time: r.graph_time } : {}),
        ...(r.mismatches ? { mismatches: r.mismatches } : {}),
      },
    })),
  });
  if (error) throw error;
}

export interface InsertStateCheckInput {
  workspace_id: string;
  effect: ClaimedEffect;
  subject: string;
  check: StateCheck;
  agent_ref: string | null;
  run_ref: string | null;
  created_by: string | null;
  client_id: string | null;
}

export async function insertStateCheck(supabase: SupabaseClient, input: InsertStateCheckInput): Promise<StateCheckRow> {
  if(isPrismaVerificationEnabled())return prismaContext().insertCheck(input);
  const { data, error } = await supabase
    .from("state_checks")
    .insert({
      workspace_id: input.workspace_id,
      effect: input.effect.effect,
      subject: input.subject,
      claimed: input.effect,
      result: input.check.result,
      evidence: input.check.evidence,
      agent_ref: input.agent_ref,
      run_ref: input.run_ref,
      created_by: input.created_by,
      client_id: input.client_id,
    })
    .select("*")
    .single();
  if (error) throw error;
  return data as StateCheckRow;
}

export async function getStateCheck(
  supabase: SupabaseClient,
  workspaceId: string,
  id: string,
): Promise<StateCheckRow | null> {
  if(isPrismaVerificationEnabled())return prismaContext().getCheck(workspaceId,id);
  const { data, error } = await supabase
    .from("state_checks")
    .select("*")
    .eq("workspace_id", workspaceId)
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  return (data as StateCheckRow | null) ?? null;
}

export async function listStateChecks(supabase: SupabaseClient, workspaceId: string, limit = 100): Promise<StateCheckRow[]> {
  if(isPrismaVerificationEnabled())return prismaContext().listChecks(workspaceId,limit);
  const { data, error } = await supabase
    .from("state_checks")
    .select("*")
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: false })
    .limit(Math.min(limit, 500));
  if (error) throw error;
  return (data ?? []) as StateCheckRow[];
}
