-- =============================================================================
-- Admetos event bus: a transactional outbox for the events Poggle publishes
-- Migration: 20261211000001_admetos_outbox.sql
--
-- Poggle publishes session.started, session.ended, log_entry.created
-- (importance 5 and up) and note.created (src/lib/admetos/bus.ts
-- POGGLE_EVENTS). Until now the service that made the change handed it to
-- Inngest after its write had committed, so a crash between the commit and
-- the hand-off lost the event.
--
-- Here every publishable change writes one admetos_outbox row from a trigger
-- on the table it changes, so the row commits if and only if the change does.
-- The app then sends it (src/server/services/admetos_outbox_service.ts): a
-- fast path right after the request, and a drain that runs every minute
-- (src/lib/inngest/functions/drain_admetos_outbox.ts) and picks up anything
-- the fast path never reached.
--
--   - admetos_outbox: one row per change. idempotency_key is
--     '<event>:<record id>:<when, epoch ms>', so the same change can never be
--     queued twice, and the CloudEvents id the app derives from the same three
--     values is the same on every resend.
--   - admetos_outbox_enqueue: writes a row when the workspace's owner signed
--     in with Admetos and has an org; any other workspace publishes nothing,
--     as before. It never fails the change it records: an error is raised as
--     a warning and the change commits without its event.
--   - triggers on agent_sessions (insert; update to ended), session_events
--     (insert, importance 5 and up) and notes (insert).
--
-- Columns the drain owns:
--   attempts         sends claimed so far. A claim is a conditional update on
--                    the attempts the claimer read, so two workers never send
--                    the same row at once.
--   next_attempt_at  when the row is next due. A claim pushes it out by a
--                    lease; a failed send by an exponential backoff. NULL
--                    with sent_at NULL is a dead letter: kept for inspection,
--                    never claimed again.
--   sent_at          when the outbox finished with the row: published, or
--                    settled without publishing because the answer was no
--                    (the bus refused, the record is gone, the bus is off).
--                    last_error then says which.
--   last_error       a short reason in Poggle's own words, never a response
--                    body.
-- Sent rows are pruned after 7 days; unsent rows are kept.
--
-- Closed to every role but the service role.
-- =============================================================================

CREATE TABLE public.admetos_outbox (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          text        NOT NULL,
  type            text        NOT NULL CHECK (type IN (
                                'session.started', 'session.ended',
                                'log_entry.created', 'note.created'
                              )),
  subject         text        NOT NULL,
  data            jsonb       NOT NULL,
  traceparent     text        CHECK (traceparent IS NULL
                                OR traceparent ~ '^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$'),
  idempotency_key text        NOT NULL UNIQUE,
  attempts        integer     NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz,
  sent_at         timestamptz,
  last_error      text        CHECK (last_error IS NULL OR char_length(last_error) <= 200),
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- The drain's scan: unsent rows by when they are due.
CREATE INDEX admetos_outbox_due_idx
  ON public.admetos_outbox (next_attempt_at)
  WHERE sent_at IS NULL;
-- The fast path finds a change's row by its event and record.
CREATE INDEX admetos_outbox_pending_subject_idx
  ON public.admetos_outbox (type, subject)
  WHERE sent_at IS NULL;
-- Retention.
CREATE INDEX admetos_outbox_sent_idx
  ON public.admetos_outbox (sent_at)
  WHERE sent_at IS NOT NULL;

ALTER TABLE public.admetos_outbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admetos_outbox FROM anon, authenticated;
SELECT public.apply_identity_gate('public.admetos_outbox'::regclass);

-- ---------------------------------------------------------------------------
-- Queue one change. Runs inside the transaction that made it.
--
-- The org is the one the workspace owner's identity link carries, the same
-- rule as admetosOrgForWorkspace in the app; the app reads it again when it
-- sends, so an owner who has left the org since publishes nothing.
-- A fresh row is due one minute out: the request that made the change sends
-- it right away, and the drain only steps in when that never happened.
-- The request's traceparent is kept when PostgREST carries one.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.admetos_outbox_enqueue(
  p_workspace_id uuid,
  p_type         text,
  p_kind         text,
  p_record_id    uuid,
  p_at           timestamptz
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org   text;
  v_at    bigint;
  v_trace text;
BEGIN
  SELECT i.org_id INTO v_org
    FROM public.workspaces w
    JOIN public.admetos_identities i ON i.user_id = w.owner_id
   WHERE w.id = p_workspace_id
     AND i.org_id IS NOT NULL
   LIMIT 1;
  IF v_org IS NULL THEN
    RETURN;
  END IF;

  BEGIN
    v_trace := lower(nullif(current_setting('request.headers', true), '')::json ->> 'traceparent');
  EXCEPTION WHEN OTHERS THEN
    v_trace := NULL;
  END;
  IF v_trace IS NULL OR v_trace !~ '^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$' THEN
    v_trace := NULL;
  END IF;

  v_at := floor(extract(epoch FROM coalesce(p_at, now())) * 1000)::bigint;

  INSERT INTO public.admetos_outbox (
    org_id, type, subject, data, traceparent, idempotency_key, next_attempt_at
  )
  VALUES (
    v_org,
    p_type,
    'urn:admetos:poggle:' || p_kind || ':' || p_record_id::text,
    jsonb_build_object(
      'workspaceId', p_workspace_id::text,
      'event',       p_type,
      'recordId',    p_record_id::text,
      'at',          v_at
    ),
    v_trace,
    p_type || ':' || p_record_id::text || ':' || v_at::text,
    now() + interval '1 minute'
  )
  ON CONFLICT (idempotency_key) DO NOTHING;
EXCEPTION WHEN OTHERS THEN
  -- A change never fails because of the bus: the block's own work is rolled
  -- back and the change commits without its event.
  RAISE WARNING 'admetos outbox: % for % % not queued (%)', p_type, p_kind, p_record_id, SQLSTATE;
END;
$$;

REVOKE ALL ON FUNCTION public.admetos_outbox_enqueue(uuid, text, text, uuid, timestamptz)
  FROM public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Triggers. Each mirrors a call to scheduleAdmetosEvent in the app.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.admetos_outbox_session_changed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM public.admetos_outbox_enqueue(
      NEW.workspace_id, 'session.started', 'session', NEW.id, NEW.started_at);
  ELSIF NEW.status = 'ended' AND OLD.status IS DISTINCT FROM 'ended' THEN
    PERFORM public.admetos_outbox_enqueue(
      NEW.workspace_id, 'session.ended', 'session', NEW.id, NEW.ended_at);
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.admetos_outbox_log_entry_created()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.admetos_outbox_enqueue(
    NEW.workspace_id, 'log_entry.created', 'log_entry', NEW.id, NEW.occurred_at);
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.admetos_outbox_note_created()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_workspace uuid;
BEGIN
  SELECT b.workspace_id INTO v_workspace FROM public.boxes b WHERE b.id = NEW.box_id;
  IF v_workspace IS NOT NULL THEN
    PERFORM public.admetos_outbox_enqueue(
      v_workspace, 'note.created', 'note', NEW.id, NEW.created_at);
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.admetos_outbox_session_changed() FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.admetos_outbox_log_entry_created() FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.admetos_outbox_note_created() FROM public, anon, authenticated;

CREATE TRIGGER agent_sessions_admetos_started
  AFTER INSERT ON public.agent_sessions
  FOR EACH ROW EXECUTE FUNCTION public.admetos_outbox_session_changed();

CREATE TRIGGER agent_sessions_admetos_ended
  AFTER UPDATE OF status ON public.agent_sessions
  FOR EACH ROW
  WHEN (NEW.status = 'ended' AND OLD.status IS DISTINCT FROM 'ended')
  EXECUTE FUNCTION public.admetos_outbox_session_changed();

-- Only the lines every brief carries (PUBLISHED_LOG_IMPORTANCE in the app).
CREATE TRIGGER session_events_admetos_created
  AFTER INSERT ON public.session_events
  FOR EACH ROW
  WHEN (NEW.importance >= 5)
  EXECUTE FUNCTION public.admetos_outbox_log_entry_created();

CREATE TRIGGER notes_admetos_created
  AFTER INSERT ON public.notes
  FOR EACH ROW EXECUTE FUNCTION public.admetos_outbox_note_created();
