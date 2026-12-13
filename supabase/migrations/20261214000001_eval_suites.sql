-- =============================================================================
-- Eval suites and the verification gate
-- Migration: 20261214000001_eval_suites.sql
--
-- Poggle verifies: a product asks `verify(urn, suite)` and gets pass, hold or
-- fail with evidence per case. Additive only: four new tables, one function,
-- one trigger, and two new event types on the Admetos outbox.
--
--   eval_suites   a named set of cases in a workspace, with the pass rate it
--                 needs (pass_threshold) and the run it is compared against
--                 (baseline_run_id).
--   eval_cases    one input and how to judge its output: `expected` alone
--                 means equals, `grader` names a check (equals, contains,
--                 regex, json_schema, numeric, model). `must` fails the gate
--                 whatever the pass rate.
--   eval_runs     one verification of one subject (any Admetos URN) against
--                 a suite, with its verdict and counts. Never updated.
--   eval_results  the evidence: one row per case with its result and why.
--                 Never updated.
--
-- Writes go through the service role (the app checks membership and role);
-- members read their workspace's rows. A run and its results are written by
-- record_eval_run in one transaction, so a run never exists without its
-- evidence, and a run that passed or failed queues
-- verification.passed / verification.failed in the Admetos outbox in that same
-- transaction. A held run publishes nothing: it is still waiting on someone.
-- =============================================================================

CREATE TABLE public.eval_suites (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid        NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  slug            text        NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,59}$'),
  name            text        NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  description     text        CHECK (description IS NULL OR char_length(description) <= 2000),
  pass_threshold  numeric     NOT NULL DEFAULT 1 CHECK (pass_threshold >= 0 AND pass_threshold <= 1),
  baseline_run_id uuid,
  created_by      uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, slug)
);

CREATE TABLE public.eval_cases (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  suite_id      uuid        NOT NULL REFERENCES public.eval_suites(id) ON DELETE CASCADE,
  workspace_id  uuid        NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  key           text        NOT NULL CHECK (key ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$'),
  input         jsonb,
  expected      jsonb,
  grader        jsonb       CHECK (grader IS NULL OR jsonb_typeof(grader) = 'object'),
  must          boolean     NOT NULL DEFAULT false,
  position      integer     NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (expected IS NOT NULL OR grader IS NOT NULL),
  UNIQUE (suite_id, key)
);

CREATE INDEX eval_cases_suite_idx ON public.eval_cases (suite_id, position);

CREATE TABLE public.eval_runs (
  id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  suite_id            uuid        NOT NULL REFERENCES public.eval_suites(id) ON DELETE CASCADE,
  workspace_id        uuid        NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  subject_urn         text        NOT NULL CHECK (char_length(subject_urn) BETWEEN 1 AND 256),
  verdict             text        NOT NULL CHECK (verdict IN ('pass', 'hold', 'fail')),
  passed              integer     NOT NULL CHECK (passed >= 0),
  failed              integer     NOT NULL CHECK (failed >= 0),
  unevaluable         integer     NOT NULL CHECK (unevaluable >= 0),
  total               integer     NOT NULL CHECK (total >= 0),
  pass_rate           numeric     CHECK (pass_rate IS NULL OR (pass_rate >= 0 AND pass_rate <= 1)),
  baseline_pass_rate  numeric     CHECK (baseline_pass_rate IS NULL OR (baseline_pass_rate >= 0 AND baseline_pass_rate <= 1)),
  regressed           boolean     NOT NULL DEFAULT false,
  reasons             jsonb       NOT NULL DEFAULT '[]'::jsonb,
  -- Who asked: the person, and for an MCP or API caller the client it used.
  created_by          uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  client_id           text        CHECK (client_id IS NULL OR char_length(client_id) <= 200),
  created_at          timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX eval_runs_suite_idx ON public.eval_runs (suite_id, created_at DESC);
CREATE INDEX eval_runs_workspace_idx ON public.eval_runs (workspace_id, created_at DESC);
CREATE INDEX eval_runs_subject_idx ON public.eval_runs (workspace_id, subject_urn, created_at DESC);

ALTER TABLE public.eval_suites
  ADD CONSTRAINT eval_suites_baseline_run_fkey
  FOREIGN KEY (baseline_run_id) REFERENCES public.eval_runs(id) ON DELETE SET NULL;

CREATE TABLE public.eval_results (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id      uuid        NOT NULL REFERENCES public.eval_runs(id) ON DELETE CASCADE,
  case_id     uuid        REFERENCES public.eval_cases(id) ON DELETE SET NULL,
  case_key    text        NOT NULL,
  grader      text        NOT NULL,
  must        boolean     NOT NULL DEFAULT false,
  result      text        NOT NULL CHECK (result IN ('pass', 'fail', 'neutral')),
  detail      text        NOT NULL CHECK (char_length(detail) <= 500),
  output      jsonb,
  position    integer     NOT NULL DEFAULT 0
);

CREATE INDEX eval_results_run_idx ON public.eval_results (run_id, position);

CREATE TRIGGER eval_suites_set_updated_at
  BEFORE UPDATE ON public.eval_suites
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Access: members read, the service role writes.
-- ---------------------------------------------------------------------------

ALTER TABLE public.eval_suites  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.eval_cases   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.eval_runs    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.eval_results ENABLE ROW LEVEL SECURITY;

REVOKE INSERT, UPDATE, DELETE ON public.eval_suites  FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.eval_cases   FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.eval_runs    FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.eval_results FROM anon, authenticated;

CREATE POLICY eval_suites_member_select
  ON public.eval_suites FOR SELECT TO authenticated
  USING (public.owns_workspace(workspace_id));

CREATE POLICY eval_cases_member_select
  ON public.eval_cases FOR SELECT TO authenticated
  USING (public.owns_workspace(workspace_id));

CREATE POLICY eval_runs_member_select
  ON public.eval_runs FOR SELECT TO authenticated
  USING (public.owns_workspace(workspace_id));

CREATE POLICY eval_results_member_select
  ON public.eval_results FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.eval_runs r
     WHERE r.id = eval_results.run_id
       AND public.owns_workspace(r.workspace_id)
  ));

SELECT public.apply_identity_gate('public.eval_suites'::regclass);
SELECT public.apply_identity_gate('public.eval_cases'::regclass);
SELECT public.apply_identity_gate('public.eval_runs'::regclass);
SELECT public.apply_identity_gate('public.eval_results'::regclass);

-- ---------------------------------------------------------------------------
-- A run and its evidence, in one transaction.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.record_eval_run(p_run jsonb, p_results jsonb)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id uuid;
BEGIN
  INSERT INTO public.eval_runs (
    suite_id, workspace_id, subject_urn, verdict, passed, failed, unevaluable,
    total, pass_rate, baseline_pass_rate, regressed, reasons, created_by, client_id
  )
  VALUES (
    (p_run ->> 'suite_id')::uuid,
    (p_run ->> 'workspace_id')::uuid,
    p_run ->> 'subject_urn',
    p_run ->> 'verdict',
    (p_run ->> 'passed')::integer,
    (p_run ->> 'failed')::integer,
    (p_run ->> 'unevaluable')::integer,
    (p_run ->> 'total')::integer,
    (p_run ->> 'pass_rate')::numeric,
    (p_run ->> 'baseline_pass_rate')::numeric,
    coalesce((p_run ->> 'regressed')::boolean, false),
    coalesce(p_run -> 'reasons', '[]'::jsonb),
    (p_run ->> 'created_by')::uuid,
    p_run ->> 'client_id'
  )
  RETURNING id INTO v_id;

  INSERT INTO public.eval_results (run_id, case_id, case_key, grader, must, result, detail, output, position)
  SELECT v_id,
         (r ->> 'case_id')::uuid,
         r ->> 'case_key',
         r ->> 'grader',
         coalesce((r ->> 'must')::boolean, false),
         r ->> 'result',
         r ->> 'detail',
         r -> 'output',
         (ord - 1)::integer
    FROM jsonb_array_elements(coalesce(p_results, '[]'::jsonb)) WITH ORDINALITY AS t(r, ord);

  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.record_eval_run(jsonb, jsonb) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_eval_run(jsonb, jsonb) TO service_role;

-- ---------------------------------------------------------------------------
-- Admetos: verification.passed and verification.failed through the outbox.
-- ---------------------------------------------------------------------------

ALTER TABLE public.admetos_outbox DROP CONSTRAINT IF EXISTS admetos_outbox_type_check;
ALTER TABLE public.admetos_outbox ADD CONSTRAINT admetos_outbox_type_check CHECK (type IN (
  'session.started', 'session.ended',
  'log_entry.created', 'note.created',
  'verification.passed', 'verification.failed'
));

CREATE OR REPLACE FUNCTION public.admetos_outbox_verification_recorded()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.admetos_outbox_enqueue(
    NEW.workspace_id,
    CASE NEW.verdict WHEN 'pass' THEN 'verification.passed' ELSE 'verification.failed' END,
    'verification', NEW.id, NEW.created_at);
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.admetos_outbox_verification_recorded() FROM public, anon, authenticated;

CREATE TRIGGER eval_runs_admetos_recorded
  AFTER INSERT ON public.eval_runs
  FOR EACH ROW
  WHEN (NEW.verdict IN ('pass', 'fail'))
  EXECUTE FUNCTION public.admetos_outbox_verification_recorded();
