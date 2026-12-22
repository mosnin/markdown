import Link from "next/link";
import type { EvalRun } from "@/server/domain/types/eval";
import { Verdict, percent, relative } from "@/components/evals/verdict";

export function RecentRuns({ runs }: { runs: readonly Pick<EvalRun, "id" | "verdict" | "subject_urn" | "pass_rate" | "created_at">[] }) {
  return (
    <ul className="flex flex-col divide-y divide-hairline overflow-hidden rounded-12 border border-hairline bg-raised">
      {runs.map((run) => (
        <li key={run.id}>
          <Link
            href={`/app/evals/runs/${run.id}`}
            className="focus-ring-canvas flex items-center gap-4 px-6 py-3 outline-none transition-colors hover:bg-state-hover"
          >
            <Verdict verdict={run.verdict} className="w-12 shrink-0" />
            <span className="t-mono-micro min-w-0 truncate text-ink-2">{run.subject_urn}</span>
            <span className="t-mono-micro ml-auto shrink-0 text-ink-4">{percent(run.pass_rate)}</span>
            <span className="t-mono-micro w-16 shrink-0 text-right text-ink-4">{relative(run.created_at)}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
