import type { Grading } from "./graders";

/**
 * The model grader port. A case with a `model` grader asks a model to judge
 * an output against a rubric. No vendor is required: Poggle ships no model
 * adapter in this port's first version, so by default every model-graded case
 * is `neutral` and the run says so, which holds the gate rather than passing
 * it. An adapter for a provider plugs in here and nowhere else.
 */
export type ModelGradeRequest = {
  rubric: string;
  input: unknown;
  output: unknown;
};

export interface ModelGrader {
  /** Never throws: a failure to judge is a neutral result with a reason. */
  grade(req: ModelGradeRequest): Promise<Grading>;
}

/** No model configured: the honest answer is that nobody judged it. */
export const unconfiguredModelGrader: ModelGrader = {
  async grade() {
    return { result: "neutral", detail: "no model grader is configured" };
  },
};

/**
 * A deterministic stand-in for tests and local work: `decide` answers true
 * (pass), false (fail) or null (could not judge).
 */
export function fakeModelGrader(
  decide: (req: ModelGradeRequest) => boolean | null,
): ModelGrader {
  return {
    async grade(req) {
      const verdict = decide(req);
      if (verdict === null) return { result: "neutral", detail: "the model could not judge this output" };
      return verdict
        ? { result: "pass", detail: "the model judged it meets the rubric" }
        : { result: "fail", detail: "the model judged it does not meet the rubric" };
    },
  };
}

/** Wrap an adapter so a thrown error or a slow answer becomes neutral. */
export function guardedModelGrader(inner: ModelGrader, timeoutMs = 30_000): ModelGrader {
  return {
    async grade(req) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          inner.grade(req),
          new Promise<Grading>((resolve) => {
            timer = setTimeout(
              () => resolve({ result: "neutral", detail: "the model grader did not answer in time" }),
              timeoutMs,
            );
          }),
        ]);
      } catch {
        return { result: "neutral", detail: "the model grader failed" };
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
  };
}
