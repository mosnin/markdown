import { cn } from "@/lib/utils";
import type { DriftResult, DriftStatus } from "@/lib/ledger/drift";
import type { StateResult } from "@/lib/verifier/effects";

/**
 * Drift and state-check answers said as words in their signal colour, the
 * same treatment as a verdict (verdict.tsx): no mark beside them, the word is
 * the state.
 */

const BELIEF: Record<DriftResult, { label: string; tone: string }> = {
  consistent: { label: "Consistent", tone: "text-positive-text" },
  stale: { label: "Stale", tone: "text-caution-text" },
  contradicted: { label: "Contradicted", tone: "text-critical-text" },
  missing: { label: "Missing", tone: "text-critical-text" },
  unchecked: { label: "Not checked", tone: "text-ink-3" },
};

export function BeliefResultWord({ result }: { result: DriftResult | null }) {
  const r = BELIEF[result ?? "unchecked"];
  return <span className={cn("t-mono-micro", r.tone)}>{result ? r.label : "Not checked yet"}</span>;
}

const STATUS: Record<DriftStatus, { label: string; tone: string }> = {
  drifted: { label: "Drifted", tone: "text-critical-text" },
  clean: { label: "Clean", tone: "text-positive-text" },
  unchecked: { label: "Not checked", tone: "text-ink-3" },
};

export function DriftStatusWord({
  status,
  inherit = false,
  className,
}: {
  status: DriftStatus | null;
  inherit?: boolean;
  className?: string;
}) {
  const s = status ? STATUS[status] : { label: "Not checked yet", tone: "text-ink-3" };
  return <span className={cn(!inherit && "t-body-medium", s.tone, className)}>{s.label}</span>;
}

const STATE: Record<StateResult, { label: string; tone: string }> = {
  verified: { label: "Verified", tone: "text-positive-text" },
  refuted: { label: "Refuted", tone: "text-critical-text" },
  unknown: { label: "Unknown", tone: "text-caution-text" },
};

export function StateResultWord({
  result,
  inherit = false,
  className,
}: {
  result: StateResult;
  inherit?: boolean;
  className?: string;
}) {
  return <span className={cn(!inherit && "t-body-medium", STATE[result].tone, className)}>{STATE[result].label}</span>;
}

export const EFFECT_LABEL: Record<string, string> = {
  record_exists: "Record created",
  field_changed: "Field changed",
  record_deleted: "Record deleted",
  message_sent: "Message sent",
  url_serves: "URL serves",
};

export const BELIEF_KIND_LABEL: Record<string, string> = {
  context_pack: "Context pack",
  memory: "Memory",
  tool_result: "Tool result",
};
