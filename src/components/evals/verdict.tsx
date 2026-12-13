import { cn } from "@/lib/utils";

/**
 * A verdict, said as a word in its signal colour. Pass is positive, hold is
 * caution (a person decides), fail is critical. No mark beside it: the word
 * is the state.
 */
const LABEL = { pass: "Pass", hold: "Hold", fail: "Fail" } as const;
const TONE = {
  pass: "text-positive-text",
  hold: "text-caution-text",
  fail: "text-critical-text",
} as const;

export type VerdictWord = keyof typeof LABEL;

/** `inherit` takes the surrounding type, for a verdict used as a page title. */
export function Verdict({
  verdict,
  className,
  inherit = false,
}: {
  verdict: VerdictWord;
  className?: string;
  inherit?: boolean;
}) {
  return <span className={cn(!inherit && "t-body-medium", TONE[verdict], className)}>{LABEL[verdict]}</span>;
}

const RESULT = {
  pass: { label: "Pass", tone: "text-positive-text" },
  fail: { label: "Fail", tone: "text-critical-text" },
  neutral: { label: "Not checked", tone: "text-caution-text" },
} as const;

export function CaseResultWord({ result }: { result: keyof typeof RESULT }) {
  return <span className={cn("t-mono-micro", RESULT[result].tone)}>{RESULT[result].label}</span>;
}

export function percent(rate: number | null): string {
  if (rate === null) return "None checked";
  return `${Math.round(rate * 1000) / 10}%`;
}

export function relative(iso: string): string {
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (!Number.isFinite(minutes)) return "";
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}
