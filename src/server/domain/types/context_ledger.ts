import type { BeliefKind, DriftResult, DriftStatus } from "@/lib/ledger/drift";
import type { EffectKind, Evidence, StateResult } from "@/lib/verifier/effects";

export interface ContextRecord {
  id: string;
  workspace_id: string;
  agent_ref: string;
  run_ref: string | null;
  decision: string | null;
  subject_urn: string | null;
  decided_at: string;
  items_total: number;
  drift_status: DriftStatus | null;
  consistent: number;
  stale: number;
  contradicted: number;
  missing: number;
  unchecked: number;
  checked_at: string | null;
  /** When the first check found drift, and what it saw then (never changed). */
  drifted_at: string | null;
  drift_snapshot: { stale: number; contradicted: number; missing: number; beliefs: number; urns: string[] } | null;
  created_by: string | null;
  client_id: string | null;
  created_at: string;
}

export interface ContextItem {
  id: string;
  record_id: string;
  workspace_id: string;
  kind: BeliefKind;
  ref: string;
  urn: string | null;
  hash: string;
  excerpt: string;
  observed_at: string | null;
  facts: Record<string, string | number | boolean | null> | null;
  position: number;
  result: DriftResult | null;
  detail: string | null;
  evidence: unknown;
}

export interface StateCheckRow {
  id: string;
  workspace_id: string;
  effect: EffectKind;
  subject: string;
  claimed: Record<string, unknown>;
  result: StateResult;
  evidence: Evidence[];
  agent_ref: string | null;
  run_ref: string | null;
  created_by: string | null;
  client_id: string | null;
  created_at: string;
}
