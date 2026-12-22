export type Eng01Surface = "ui" | "api" | "mcp";

export type Eng01ExpectedRecord = {
  recordId: string;
  operation: string;
  subjectRevision: string;
  nativeRevision: string;
  grantVersion: number;
  ownerGeneration: string;
  receipt: string;
  effectId: string;
  chargeId: string;
};

export type Eng01Observation = Partial<Eng01ExpectedRecord> & {
  recordId: string;
  surface: Eng01Surface;
  effectCount?: number;
  chargeCount?: number;
  acknowledged?: boolean;
};

export type Eng01Coverage = {
  due: number;
  graded: number;
  ungraded: number;
  coverageBasisPoints: number;
};

export type Eng01EvidenceResult = {
  verdict: "pass" | "hold" | "fail";
  reasons: string[];
  diagnostics: string[];
  coverage: Eng01Coverage;
};

const surfaces: readonly Eng01Surface[] = ["ui", "api", "mcp"];
const fields: readonly (keyof Eng01ExpectedRecord)[] = [
  "operation",
  "subjectRevision",
  "nativeRevision",
  "grantVersion",
  "ownerGeneration",
  "receipt",
  "effectId",
  "chargeId",
];

function coverage(due: number, graded: number): Eng01Coverage {
  if (!Number.isSafeInteger(due) || due < 0 || !Number.isSafeInteger(graded) || graded < 0 || graded > due) {
    throw new Error("Invalid ENG01 coverage counts");
  }
  return {
    due,
    graded,
    ungraded: due - graded,
    coverageBasisPoints: due === 0 ? 10_000 : Math.floor((graded * 10_000) / due),
  };
}

function fingerprint(observation: Eng01Observation): string {
  return JSON.stringify([
    ...fields.map((field) => observation[field]),
    observation.effectCount,
    observation.chargeCount,
    observation.acknowledged,
  ]);
}

/**
 * Reconcile Poggle's own UI, API and MCP observations against an independently
 * supplied record basis. Missing mandatory proof holds. A present contradiction
 * fails. Lost acknowledgement is diagnostic once one effect and one charge are
 * proven on every surface, so telemetry loss cannot turn delivery into replay.
 */
export function reconcileEng01Evidence(
  expected: readonly Eng01ExpectedRecord[],
  observed: readonly Eng01Observation[],
  counts: { due: number; graded: number },
): Eng01EvidenceResult {
  const reasons: string[] = [];
  const diagnostics: string[] = [];
  let failed = false;
  let held = false;

  const expectedIds = new Set<string>();
  for (const record of expected) {
    if (expectedIds.has(record.recordId)) throw new Error(`Duplicate expected ENG01 record ${record.recordId}`);
    expectedIds.add(record.recordId);

    for (const surface of surfaces) {
      const rows = observed.filter((row) => row.recordId === record.recordId && row.surface === surface);
      if (rows.length === 0) {
        held = true;
        reasons.push(`${record.recordId}:${surface}:missing observation`);
        continue;
      }
      const distinct = new Set(rows.map(fingerprint));
      if (distinct.size > 1) {
        failed = true;
        reasons.push(`${record.recordId}:${surface}:conflicting observations`);
        continue;
      }
      const row = rows[0];
      for (const field of fields) {
        const actual = row[field];
        if (actual === undefined || actual === null || actual === "") {
          held = true;
          reasons.push(`${record.recordId}:${surface}:missing ${field}`);
        } else if (actual !== record[field]) {
          failed = true;
          reasons.push(`${record.recordId}:${surface}:contradicted ${field}`);
        }
      }
      for (const field of ["effectCount", "chargeCount"] as const) {
        const actual = row[field];
        if (actual === undefined) {
          held = true;
          reasons.push(`${record.recordId}:${surface}:missing ${field}`);
        } else if (actual !== 1) {
          failed = true;
          reasons.push(`${record.recordId}:${surface}:${field}=${actual}`);
        }
      }
      if (row.acknowledged !== true) {
        diagnostics.push(`${record.recordId}:${surface}:acknowledgement unavailable`);
      }
    }
  }

  for (const row of observed) {
    if (!expectedIds.has(row.recordId)) diagnostics.push(`${row.recordId}:${row.surface}:unexpected record ignored`);
  }

  return {
    verdict: failed ? "fail" : held ? "hold" : "pass",
    reasons,
    diagnostics,
    coverage: coverage(counts.due, counts.graded),
  };
}
