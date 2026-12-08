-- =============================================================================
-- Admetos membership versions: membership changes apply newest first
-- Migration: 20261213000001_admetos_membership_versions.sql
--
-- Accounts stamps membershipVersion on member.removed, member.role_changed and
-- person.erased, and on the org claim of a sign-in or person token. The bus
-- does not promise order, so without a version two role changes delivered out
-- of order leave the older one, and a token issued before a removal puts the
-- org link back when it signs in.
--
--   - admetos_membership_marks: the newest version applied per (issuer, org,
--     person). It outlives the membership and the account: nothing deletes
--     it, erasure included.
--   - admetos_admit_membership: the rule (src/lib/admetos/membership.ts).
--     A stamped change applies unless it is older than the mark, and moves the
--     mark; an unstamped one applies only while there is no mark.
--   - admetos_apply_member_change: one transaction that admits, then applies
--     the member event or the erasure exactly as before. A change that is
--     older is recorded and ignored; an erasure applies whatever its version.
--
-- All closed to every role but the service role.
-- =============================================================================

CREATE TABLE public.admetos_membership_marks (
  issuer     text        NOT NULL,
  org_id     text        NOT NULL,
  subject    text        NOT NULL,
  version    bigint      NOT NULL CHECK (version >= 1),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (issuer, org_id, subject)
);

ALTER TABLE public.admetos_membership_marks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admetos_membership_marks FROM anon, authenticated;
SELECT public.apply_identity_gate('public.admetos_membership_marks'::regclass);

-- True when a change stamped p_version (NULL: unstamped) applies; a stamped
-- one that applies moves the mark, in the caller's transaction.
CREATE OR REPLACE FUNCTION public.admetos_admit_membership(
  p_issuer  text,
  p_org_id  text,
  p_subject text,
  p_version bigint
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  moved integer;
BEGIN
  IF p_version IS NULL THEN
    RETURN NOT EXISTS (
      SELECT 1 FROM public.admetos_membership_marks
       WHERE issuer = p_issuer AND org_id = p_org_id AND subject = p_subject
    );
  END IF;
  IF p_version < 1 THEN
    RAISE EXCEPTION 'admetos_admit_membership: bad version';
  END IF;
  INSERT INTO public.admetos_membership_marks AS m (issuer, org_id, subject, version)
  VALUES (p_issuer, p_org_id, p_subject, p_version)
  ON CONFLICT (issuer, org_id, subject) DO UPDATE
    SET version = EXCLUDED.version, updated_at = now()
    WHERE m.version <= EXCLUDED.version;
  GET DIAGNOSTICS moved = ROW_COUNT;
  RETURN moved > 0;
END;
$$;

-- An Accounts member event or erasure, admitted by its version first.
-- p_kind is 'removed', 'role_changed' or 'erased'; p_role and p_reason are
-- those of admetos_apply_member_event and unused for an erasure. Returns what
-- that function or admetos_apply_person_erased returns, or {outcome:
-- 'ignored'} for an older change and {outcome: 'duplicate'} for its replay.
CREATE OR REPLACE FUNCTION public.admetos_apply_member_change(
  p_issuer   text,
  p_org_id   text,
  p_event_id text,
  p_type     text,
  p_subject  text,
  p_kind     text,
  p_role     text,
  p_reason   text,
  p_version  bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  inserted integer;
BEGIN
  IF p_kind NOT IN ('removed', 'role_changed', 'erased') THEN
    RAISE EXCEPTION 'admetos_apply_member_change: bad arguments';
  END IF;
  IF NOT public.admetos_admit_membership(p_issuer, p_org_id, p_subject, p_version) AND p_kind <> 'erased' THEN
    INSERT INTO public.admetos_inbound_events (org_id, event_id, type)
    VALUES (p_org_id, p_event_id, left(p_type, 200))
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS inserted = ROW_COUNT;
    RETURN jsonb_build_object('outcome', CASE WHEN inserted = 0 THEN 'duplicate' ELSE 'ignored' END);
  END IF;
  IF p_kind = 'erased' THEN
    RETURN public.admetos_apply_person_erased(p_issuer, p_org_id, p_event_id, p_type, p_subject);
  END IF;
  RETURN public.admetos_apply_member_event(p_issuer, p_org_id, p_event_id, p_type, p_subject, p_kind, p_role, p_reason);
END;
$$;

REVOKE ALL ON FUNCTION public.admetos_admit_membership(text, text, text, bigint) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admetos_admit_membership(text, text, text, bigint) TO service_role;
REVOKE ALL ON FUNCTION public.admetos_apply_member_change(text, text, text, text, text, text, text, text, bigint) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admetos_apply_member_change(text, text, text, text, text, text, text, text, bigint) TO service_role;
