-- =============================================================================
-- The context ledger and the state verifier
-- Migration: 20261215000001_context_ledger.sql
--
-- Additive only: three new tables, two functions, and one new event type on
-- the Admetos outbox.
--
--   context_records  one decision an agent made, and what it believed then:
--                    who (agent_ref), in which run (run_ref), when
--                    (decided_at), and, once checked against the Graph, how
--                    many beliefs drifted.
--   context_items    one belief: a context pack, a memory or a tool result,
--                    kept as a SHA-256 and a short excerpt (never the
--                    content), the record it is about (urn) and the facts
--                    the agent took from it. The drift check writes its
--                    result here.
--   state_checks     one check of a claimed effect (a field changed, a
--                    message sent, a URL serves): verified, refuted or
--                    unknown, with evidence. Never updated.
--
-- Same access as the eval tables: the workspace's owner reads, the service
-- role writes (the app checks membership, role and scope). A record and its
-- beliefs are written together by record_context; a drift check's results
-- are written by record_context_drift, which queues drift.detected in the
-- Admetos outbox in the same transaction the first time a record drifts.
-- =============================================================================

CREATE TABLE public.context_records (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id     uuid        NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  agent_ref        text        NOT NULL CHECK (char_length(agent_ref) BETWEEN 1 AND 200),
  run_ref          text        CHECK (run_ref IS NULL OR char_length(run_ref) BETWEEN 1 AND 200),
  decision         text        CHECK (decision IS NULL OR char_length(decision) <= 280),
  subject_urn      text        CHECK (subject_urn IS NULL OR char_length(subject_urn) <= 256),
  decided_at       timestamptz NOT NULL,
  items_total      integer     NOT NULL DEFAULT 0 CHECK (items_total >= 0),
  -- Set by the drift check; null until it has run.
  drift_status     text        CHECK (drift_status IS NULL OR drift_status IN ('drifted', 'clean', 'unchecked')),
  consistent       integer     NOT NULL DEFAULT 0 CHECK (consistent >= 0),
  stale            integer     NOT NULL DEFAULT 0 CHECK (stale >= 0),
  contradicted     integer     NOT NULL DEFAULT 0 CHECK (contradicted >= 0),
  missing          integer     NOT NULL DEFAULT 0 CHECK (missing >= 0),
  unchecked        integer     NOT NULL DEFAULT 0 CHECK (unchecked >= 0),
  checked_at       timestamptz,
  -- What the first check that found drift saw, written once and never
  -- changed: drift.detected is delivered from this, so a later check
  -- (say, while the Graph is down) cannot take the notification back.
  drifted_at       timestamptz,
  drift_snapshot   jsonb,
  created_by       uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  client_id        text        CHECK (client_id IS NULL OR char_length(client_id) <= 200),
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX context_records_workspace_idx ON public.context_records (workspace_id, decided_at DESC);
CREATE INDEX context_records_agent_idx ON public.context_records (workspace_id, agent_ref, decided_at DESC);
CREATE INDEX context_records_run_idx ON public.context_records (workspace_id, run_ref, decided_at DESC) WHERE run_ref IS NOT NULL;

CREATE TABLE public.context_items (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  record_id     uuid        NOT NULL REFERENCES public.context_records(id) ON DELETE CASCADE,
  workspace_id  uuid        NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  kind          text        NOT NULL CHECK (kind IN ('context_pack', 'memory', 'tool_result')),
  ref           text        NOT NULL CHECK (char_length(ref) BETWEEN 1 AND 200),
  urn           text        CHECK (urn IS NULL OR char_length(urn) <= 256),
  hash          text        NOT NULL CHECK (hash ~ '^[0-9a-f]{64}$'),
  excerpt       text        NOT NULL DEFAULT '' CHECK (char_length(excerpt) <= 280),
  observed_at   timestamptz,
  facts         jsonb       CHECK (facts IS NULL OR jsonb_typeof(facts) = 'object'),
  position      integer     NOT NULL DEFAULT 0,
  -- The drift check's answer for this belief.
  result        text        CHECK (result IS NULL OR result IN ('consistent', 'stale', 'contradicted', 'missing', 'unchecked')),
  detail        text        CHECK (detail IS NULL OR char_length(detail) <= 500),
  evidence      jsonb
);

CREATE INDEX context_items_record_idx ON public.context_items (record_id, position);

CREATE TABLE public.state_checks (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid        NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  effect        text        NOT NULL CHECK (effect IN ('record_exists', 'field_changed', 'record_deleted', 'message_sent', 'url_serves')),
  subject       text        NOT NULL CHECK (char_length(subject) BETWEEN 1 AND 2048),
  claimed       jsonb       NOT NULL CHECK (jsonb_typeof(claimed) = 'object'),
  result        text        NOT NULL CHECK (result IN ('verified', 'refuted', 'unknown')),
  evidence      jsonb       NOT NULL DEFAULT '[]'::jsonb,
  agent_ref     text        CHECK (agent_ref IS NULL OR char_length(agent_ref) <= 200),
  run_ref       text        CHECK (run_ref IS NULL OR char_length(run_ref) <= 200),
  created_by    uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  client_id     text        CHECK (client_id IS NULL OR char_length(client_id) <= 200),
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX state_checks_workspace_idx ON public.state_checks (workspace_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- Access: the workspace's owner reads, the service role writes.
-- ---------------------------------------------------------------------------

ALTER TABLE public.context_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.context_items   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.state_checks    ENABLE ROW LEVEL SECURITY;

REVOKE INSERT, UPDATE, DELETE ON public.context_records FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.context_items   FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.state_checks    FROM anon, authenticated;

CREATE POLICY context_records_member_select
  ON public.context_records FOR SELECT TO authenticated
  USING (public.owns_workspace(workspace_id));

CREATE POLICY context_items_member_select
  ON public.context_items FOR SELECT TO authenticated
  USING (public.owns_workspace(workspace_id));

CREATE POLICY state_checks_member_select
  ON public.state_checks FOR SELECT TO authenticated
  USING (public.owns_workspace(workspace_id));

SELECT public.apply_identity_gate('public.context_records'::regclass);
SELECT public.apply_identity_gate('public.context_items'::regclass);
SELECT public.apply_identity_gate('public.state_checks'::regclass);

-- ---------------------------------------------------------------------------
-- A record and its beliefs, in one transaction.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.record_context(p_record jsonb, p_items jsonb)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id uuid;
BEGIN
  INSERT INTO public.context_records (
    workspace_id, agent_ref, run_ref, decision, subject_urn, decided_at, items_total, created_by, client_id
  )
  VALUES (
    (p_record ->> 'workspace_id')::uuid,
    p_record ->> 'agent_ref',
    p_record ->> 'run_ref',
    p_record ->> 'decision',
    p_record ->> 'subject_urn',
    (p_record ->> 'decided_at')::timestamptz,
    jsonb_array_length(coalesce(p_items, '[]'::jsonb)),
    (p_record ->> 'created_by')::uuid,
    p_record ->> 'client_id'
  )
  RETURNING id INTO v_id;

  INSERT INTO public.context_items (record_id, workspace_id, kind, ref, urn, hash, excerpt, observed_at, facts, position)
  SELECT v_id,
         (p_record ->> 'workspace_id')::uuid,
         i ->> 'kind',
         i ->> 'ref',
         i ->> 'urn',
         i ->> 'hash',
         coalesce(i ->> 'excerpt', ''),
         (i ->> 'observed_at')::timestamptz,
         CASE WHEN jsonb_typeof(i -> 'facts') = 'object' THEN i -> 'facts' ELSE NULL END,
         (ord - 1)::integer
    FROM jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) WITH ORDINALITY AS t(i, ord);

  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.record_context(jsonb, jsonb) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_context(jsonb, jsonb) TO service_role;

-- ---------------------------------------------------------------------------
-- A drift check's results, and drift.detected the first time a record drifts.
-- p_results: [{ id, result, detail, evidence }]; p_summary: the counts and status.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.record_context_drift(p_record_id uuid, p_summary jsonb, p_results jsonb)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rec    public.context_records%ROWTYPE;
  v_status text := p_summary ->> 'status';
BEGIN
  SELECT * INTO v_rec FROM public.context_records WHERE id = p_record_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  UPDATE public.context_items ci
     SET result   = r ->> 'result',
         detail   = left(r ->> 'detail', 500),
         evidence = r -> 'evidence'
    FROM jsonb_array_elements(coalesce(p_results, '[]'::jsonb)) AS t(r)
   WHERE ci.id = (r ->> 'id')::uuid
     AND ci.record_id = p_record_id;

  UPDATE public.context_records
     SET drift_status = v_status,
         consistent   = (p_summary ->> 'consistent')::integer,
         stale        = (p_summary ->> 'stale')::integer,
         contradicted = (p_summary ->> 'contradicted')::integer,
         missing      = (p_summary ->> 'missing')::integer,
         unchecked    = (p_summary ->> 'unchecked')::integer,
         checked_at   = now()
   WHERE id = p_record_id;

  -- Published once per record: the first check that finds drift. What it
  -- found is kept beside the record and the event is delivered from that.
  IF v_status = 'drifted' AND v_rec.drift_snapshot IS NULL THEN
    UPDATE public.context_records
       SET drifted_at = now(),
           drift_snapshot = jsonb_build_object(
             'stale',        (p_summary ->> 'stale')::integer,
             'contradicted', (p_summary ->> 'contradicted')::integer,
             'missing',      (p_summary ->> 'missing')::integer,
             'beliefs',      v_rec.items_total,
             'urns', coalesce((
               SELECT jsonb_agg(u ORDER BY u)
                 FROM (SELECT DISTINCT ci.urn AS u
                         FROM public.context_items ci
                        WHERE ci.record_id = p_record_id
                          AND ci.urn IS NOT NULL
                          AND ci.result IN ('stale', 'contradicted', 'missing')
                        LIMIT 100) d
             ), '[]'::jsonb)
           )
     WHERE id = p_record_id;
    PERFORM public.admetos_outbox_enqueue(v_rec.workspace_id, 'drift.detected', 'context_record', v_rec.id, v_rec.decided_at);
  END IF;

  RETURN v_status;
END;
$$;

REVOKE ALL ON FUNCTION public.record_context_drift(uuid, jsonb, jsonb) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_context_drift(uuid, jsonb, jsonb) TO service_role;

-- ---------------------------------------------------------------------------
-- Admetos: drift.detected through the outbox.
-- ---------------------------------------------------------------------------

ALTER TABLE public.admetos_outbox DROP CONSTRAINT IF EXISTS admetos_outbox_type_check;
ALTER TABLE public.admetos_outbox ADD CONSTRAINT admetos_outbox_type_check CHECK (type IN (
  'session.started', 'session.ended',
  'log_entry.created', 'note.created',
  'verification.passed', 'verification.failed',
  'drift.detected'
));
