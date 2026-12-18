-- Provision only through trusted identity infrastructure after authentication.
-- No application login receives direct access or permission to issue sessions.
CREATE TABLE poggle.review_sessions (
  workspace_id uuid NOT NULL REFERENCES poggle.workspaces,
  session_id uuid NOT NULL DEFAULT gen_random_uuid(),
  digest text NOT NULL UNIQUE CHECK (digest ~ '^[a-f0-9]{64}$'),
  organization text NOT NULL CHECK (length(organization) BETWEEN 1 AND 128),
  installation text NOT NULL CHECK (length(installation) BETWEEN 1 AND 256),
  principal text NOT NULL CHECK (length(principal) BETWEEN 1 AND 256),
  client_id text NOT NULL CHECK (length(client_id) BETWEEN 1 AND 256),
  grant_id text NOT NULL CHECK (length(grant_id) BETWEEN 1 AND 256),
  issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  PRIMARY KEY (workspace_id,session_id),
  CHECK (isfinite(issued_at) AND isfinite(expires_at) AND expires_at>issued_at)
);
ALTER TABLE poggle.review_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE poggle.review_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON poggle.review_sessions
  USING (workspace_id=nullif(current_setting('poggle.workspace_id',true),'')::uuid);
REVOKE ALL ON poggle.review_sessions FROM PUBLIC;

CREATE FUNCTION poggle.guard_review_session() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP='DELETE' OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
    OR (to_jsonb(NEW)-'revoked_at') IS DISTINCT FROM (to_jsonb(OLD)-'revoked_at') THEN
    RAISE EXCEPTION 'Review sessions can only be revoked once';
  END IF;
  NEW.revoked_at := clock_timestamp();
  RETURN NEW;
END;
$$;
CREATE TRIGGER guard BEFORE UPDATE OR DELETE ON poggle.review_sessions
  FOR EACH ROW EXECUTE FUNCTION poggle.guard_review_session();

-- Keep historical reviews readable without manufacturing session evidence.
ALTER TABLE poggle.eval_reviews ADD COLUMN session_id uuid,
  ADD FOREIGN KEY (workspace_id,session_id) REFERENCES poggle.review_sessions(workspace_id,session_id),
  ADD CONSTRAINT session_required CHECK (session_id IS NOT NULL) NOT VALID;

CREATE FUNCTION poggle.review_session(w uuid, token_hash text, finalize boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE s poggle.review_sessions%ROWTYPE; observed timestamptz;
BEGIN
  IF w IS DISTINCT FROM nullif(current_setting('poggle.workspace_id',true),'')::uuid THEN
    RETURN NULL;
  END IF;
  IF finalize IS TRUE THEN
    SELECT * INTO s FROM poggle.review_sessions
      WHERE workspace_id=w AND digest=token_hash FOR SHARE;
  ELSE
    SELECT * INTO s FROM poggle.review_sessions WHERE workspace_id=w AND digest=token_hash;
  END IF;
  observed := clock_timestamp();
  IF s.session_id IS NULL OR s.revoked_at IS NOT NULL
    OR observed<s.issued_at OR observed>=s.expires_at THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('sessionId',s.session_id,'organization',s.organization,
    'installation',s.installation,'reviewerId',s.principal,'clientId',s.client_id,
    'grantId',s.grant_id,'expiresAt',floor(extract(epoch FROM s.expires_at)));
END;
$$;
REVOKE ALL ON FUNCTION poggle.review_session(uuid,text,boolean) FROM PUBLIC;

-- Last consistency check for new rows, including a session revoked in this
-- transaction. The trusted writer still owns authentication and independence.
CREATE FUNCTION poggle.enforce_review_session() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE deadline timestamptz; issued timestamptz; observed timestamptz;
BEGIN
  SELECT s.expires_at,s.issued_at INTO deadline,issued
    FROM poggle.review_sessions s JOIN poggle.workspaces w USING (workspace_id)
    WHERE s.workspace_id=NEW.workspace_id AND s.session_id=NEW.session_id
      AND s.organization=w.organization AND s.installation=NEW.installation
      AND s.principal=NEW.reviewer AND s.client_id=NEW.client_id AND s.grant_id=NEW.grant_id
      AND s.revoked_at IS NULL FOR SHARE OF s,w;
  observed := clock_timestamp();
  IF deadline IS NULL OR observed<issued OR observed>=deadline THEN
    RAISE EXCEPTION 'Unconfirmed review session';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION poggle.enforce_review_session() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER confirm_review_session AFTER INSERT ON poggle.eval_reviews
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION poggle.enforce_review_session();
