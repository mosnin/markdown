-- A fresh observation of one login never restores another. Earlier
-- credentials have no observations and are immediately ineligible.
CREATE TABLE poggle.session_observations (
  workspace_id uuid NOT NULL,
  session_id uuid NOT NULL,
  observed_at bigint NOT NULL CHECK (observed_at BETWEEN 1 AND 999999999999),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(workspace_id,session_id,observed_at),
  FOREIGN KEY(workspace_id,session_id) REFERENCES poggle.review_sessions
);
ALTER TABLE poggle.session_observations ENABLE ROW LEVEL SECURITY;
ALTER TABLE poggle.session_observations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON poggle.session_observations
  USING (workspace_id=nullif(current_setting('poggle.workspace_id',true),'')::uuid);
REVOKE ALL ON poggle.session_observations FROM PUBLIC;

-- Even a timely renewal can stall after the function returns. Require
-- continuous coverage through the deferred check, before the caller gets
-- a confirmed reply. A missing predecessor denotes initial authentication.
CREATE FUNCTION poggle.enforce_observation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE prior bigint; sampled bigint; deadline timestamptz;
BEGIN
  SELECT expires_at INTO deadline FROM poggle.review_sessions
    WHERE workspace_id=NEW.workspace_id AND session_id=NEW.session_id
      AND revoked_at IS NULL FOR SHARE;
  SELECT max(observed_at) INTO prior FROM poggle.session_observations
    WHERE workspace_id=NEW.workspace_id AND session_id=NEW.session_id
      AND observed_at<NEW.observed_at;
  sampled := floor(extract(epoch FROM clock_timestamp()))::bigint;
  IF deadline IS NULL OR to_timestamp(sampled)>=deadline OR sampled<NEW.observed_at
    OR sampled>=coalesce(prior,NEW.observed_at)+15 THEN
    RAISE EXCEPTION 'Login observation expired';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION poggle.enforce_observation() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER confirm_observation AFTER INSERT ON poggle.session_observations
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION poggle.enforce_observation();

-- Called under the session lock for final decisions. The last observation
-- time comes from the identity source, never the delivery or retry time.
CREATE FUNCTION poggle.fresh_until(w uuid, sid uuid) RETURNS timestamptz
LANGUAGE sql VOLATILE SET search_path = pg_catalog, pg_temp AS $$
  SELECT CASE WHEN to_timestamp(last_seen)<=clock_timestamp()
    THEN to_timestamp(last_seen+15) END
  FROM (SELECT max(observed_at) AS last_seen FROM poggle.session_observations
    WHERE workspace_id=w AND session_id=sid) history
$$;
REVOKE ALL ON FUNCTION poggle.fresh_until(uuid,uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION poggle.sync_review_login(w uuid, org text, app text, ticket uuid, event jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  sid uuid;
  snapshot jsonb;
  doc jsonb;
  person jsonb;
  permission jsonb;
  previous bigint;
  sampled bigint;
  observed bigint;
  deadline bigint;
  denied constant jsonb := '{"status":"denied"}';
BEGIN
  IF w IS NULL OR ticket IS NULL OR
    w IS DISTINCT FROM nullif(current_setting('poggle.workspace_id',true),'')::uuid
  THEN RETURN denied; END IF;
  PERFORM 1 FROM poggle.session_issuers WHERE login_oid=(SELECT oid FROM pg_roles WHERE rolname=session_user)
    AND login_name=session_user AND workspace_id=w AND organization=org AND installation=app FOR SHARE;
  IF NOT FOUND THEN RETURN denied; END IF;

  -- Independent of directory availability, emergency stop and grant expiry.
  -- Unique index arbitration serializes a competing issue and logout.
  IF event='{"action":"logout"}'::jsonb THEN
    INSERT INTO poggle.review_logins AS l(workspace_id,installation,login_id,closed_at)
      VALUES(w,app,ticket,clock_timestamp())
      ON CONFLICT(workspace_id,installation,login_id) DO UPDATE SET closed_at=clock_timestamp()
      WHERE l.closed_at IS NULL RETURNING session_id INTO sid;
    IF sid IS NOT NULL THEN
      UPDATE poggle.review_sessions SET revoked_at=clock_timestamp()
        WHERE workspace_id=w AND session_id=sid AND revoked_at IS NULL;
    END IF;
    RETURN '{"status":"closed"}';
  END IF;

  IF event->>'action'='confirm' THEN
    IF (event->>'observedAt' ~ '^[1-9][0-9]{0,11}$'
      AND event->>'expiresAt' ~ '^[1-9][0-9]{0,11}$') IS NOT TRUE THEN RETURN denied; END IF;
    observed := (event->>'observedAt')::bigint;
    -- Serialize with logout in login then session order. Never renew
    -- beyond the original hard deadline or after a gap in observations.
    SELECT session_id INTO sid FROM poggle.review_logins
      WHERE workspace_id=w AND installation=app AND login_id=ticket
        AND closed_at IS NULL FOR UPDATE;
    IF sid IS NULL THEN RETURN denied; END IF;
    SELECT floor(extract(epoch FROM expires_at))::bigint INTO deadline
      FROM poggle.review_sessions WHERE workspace_id=w AND session_id=sid
        AND organization=org AND installation=app AND revoked_at IS NULL
        AND principal=event->>'reviewerId' AND client_id=event->>'clientId'
        AND grant_id=event->>'grantId' AND expires_at<=to_timestamp((event->>'expiresAt')::bigint)
      FOR UPDATE;
    IF deadline IS NULL THEN RETURN denied; END IF;
    SELECT max(observed_at) INTO previous FROM poggle.session_observations
      WHERE workspace_id=w AND session_id=sid;
    sampled := floor(extract(epoch FROM clock_timestamp()))::bigint;
    IF previous IS NULL OR observed<previous OR observed>sampled
       OR sampled>=least(previous+15,deadline) THEN RETURN denied; END IF;
    IF observed>previous THEN
      INSERT INTO poggle.session_observations(workspace_id,session_id,observed_at)
        VALUES(w,sid,observed);
    END IF;
    RETURN jsonb_build_object('status','confirmed','freshUntil',least(deadline,observed+15));
  END IF;

  IF (event->>'action'='issue' AND event->>'digest' ~ '^[a-f0-9]{64}$'
    AND event->>'observedAt' ~ '^[1-9][0-9]{0,11}$'
    AND event->>'expiresAt' ~ '^[1-9][0-9]{0,11}$') IS NOT TRUE THEN RETURN denied; END IF;

  snapshot := poggle.local_authority(w,true);
  doc := snapshot->'document';
  IF (snapshot->'stopped'='false'::jsonb AND doc->>'organization'=org AND doc->>'installation'=app
    AND doc->>'workspace'=w::text AND doc->>'observedAt' ~ '^[1-9][0-9]{0,11}$'
    AND doc->>'validUntil' ~ '^[1-9][0-9]{0,11}$') IS NOT TRUE THEN RETURN denied; END IF;
  PERFORM 1 FROM poggle.workspaces WHERE workspace_id=w AND organization=org FOR SHARE;
  IF NOT FOUND THEN RETURN denied; END IF;

  -- This pilot only mints credentials for direct human grants.
  person := (SELECT p FROM jsonb_array_elements(doc->'principals') p WHERE p->>'id'=event->>'reviewerId');
  permission := (SELECT g FROM jsonb_array_elements(doc->'grants') g WHERE g->>'id'=event->>'grantId');
  IF (person @> '{"kind":"human","status":"active"}' AND
    permission @> '{"revoked":false,"parent":null,"scopes":["evals:review"]}' AND
    permission->>'holder'=person->>'id' AND permission->>'clientId'=event->>'clientId'
    AND permission->>'notBefore' ~ '^[0-9]{1,12}$' AND permission->>'expiresAt' ~ '^[1-9][0-9]{0,11}$')
    IS NOT TRUE THEN RETURN denied; END IF;

  observed := (event->>'observedAt')::bigint;
  sampled := floor(extract(epoch FROM clock_timestamp()))::bigint;
  deadline := least(observed+120,(event->>'expiresAt')::bigint,
    (doc->>'validUntil')::bigint,(permission->>'expiresAt')::bigint);
  IF observed NOT BETWEEN sampled-14 AND sampled OR deadline<=sampled
    OR (permission->>'notBefore')::bigint>sampled OR (doc->>'observedAt')::bigint>sampled
  THEN RETURN denied; END IF;

  -- Reserve first. Losing a race must never leave a usable orphan credential.
  INSERT INTO poggle.review_logins(workspace_id,installation,login_id,session_id)
    VALUES(w,app,ticket,gen_random_uuid()) ON CONFLICT DO NOTHING RETURNING session_id INTO sid;
  IF sid IS NULL THEN RETURN '{"status":"consumed"}'; END IF;
  INSERT INTO poggle.review_sessions
    (workspace_id,session_id,digest,organization,installation,principal,client_id,grant_id,expires_at)
    VALUES(w,sid,event->>'digest',org,app,person->>'id',permission->>'clientId',permission->>'id',to_timestamp(deadline));
  sampled := floor(extract(epoch FROM clock_timestamp()))::bigint;
  IF sampled>=deadline OR observed NOT BETWEEN sampled-14 AND sampled THEN RAISE EXCEPTION 'Login expired'; END IF;
  INSERT INTO poggle.session_observations(workspace_id,session_id,observed_at)
    VALUES(w,sid,observed);
  RETURN jsonb_build_object('status','issued','freshUntil',least(deadline,observed+15),'sessionId',sid,'expiresAt',deadline);
END;
$$;
REVOKE ALL ON FUNCTION poggle.sync_review_login(uuid,text,text,uuid,jsonb) FROM PUBLIC;

CREATE OR REPLACE FUNCTION poggle.review_session(w uuid, token_hash text, finalize boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE s poggle.review_sessions%ROWTYPE; observed timestamptz; freshness timestamptz;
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
  freshness := poggle.fresh_until(w,s.session_id);
  observed := clock_timestamp();
  IF freshness IS NULL OR observed>=freshness OR s.session_id IS NULL OR s.revoked_at IS NOT NULL
    OR observed<s.issued_at OR observed>=s.expires_at THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('sessionId',s.session_id,'organization',s.organization,
    'installation',s.installation,'reviewerId',s.principal,'clientId',s.client_id,
    'grantId',s.grant_id,'expiresAt',floor(extract(epoch FROM least(s.expires_at,freshness))));
END;
$$;
REVOKE ALL ON FUNCTION poggle.review_session(uuid,text,boolean) FROM PUBLIC;

-- Last consistency check for new rows, including a session revoked in this
-- transaction. The trusted writer still owns authentication and independence.
CREATE OR REPLACE FUNCTION poggle.enforce_review_session() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE deadline timestamptz; issued timestamptz; observed timestamptz; freshness timestamptz;
BEGIN
  SELECT s.expires_at,s.issued_at INTO deadline,issued
    FROM poggle.review_sessions s JOIN poggle.workspaces w USING (workspace_id)
    WHERE s.workspace_id=NEW.workspace_id AND s.session_id=NEW.session_id
      AND s.organization=w.organization AND s.installation=NEW.installation
      AND s.principal=NEW.reviewer AND s.client_id=NEW.client_id AND s.grant_id=NEW.grant_id
      AND s.revoked_at IS NULL FOR SHARE OF s,w;
  freshness := poggle.fresh_until(NEW.workspace_id,NEW.session_id);
  observed := clock_timestamp();
  IF freshness IS NULL OR observed>=freshness OR deadline IS NULL OR observed<issued OR observed>=deadline THEN
    RAISE EXCEPTION 'Unconfirmed review session';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION poggle.enforce_review_session() FROM PUBLIC;
