-- The migration owner binds a dedicated database login to one tenant.
-- A caller controlled workspace setting alone is never a credential.
CREATE TABLE poggle.session_issuers (
  login_oid oid PRIMARY KEY,
  login_name name NOT NULL UNIQUE,
  workspace_id uuid NOT NULL REFERENCES poggle.workspaces,
  organization text NOT NULL,
  installation text NOT NULL
);

-- A logout arriving before authentication still consumes the upstream ID.
CREATE TABLE poggle.review_logins (
  workspace_id uuid NOT NULL REFERENCES poggle.workspaces,
  installation text NOT NULL,
  login_id uuid NOT NULL,
  session_id uuid,
  closed_at timestamptz,
  PRIMARY KEY(workspace_id,installation,login_id),
  FOREIGN KEY(workspace_id,session_id) REFERENCES poggle.review_sessions DEFERRABLE INITIALLY DEFERRED,
  CHECK (session_id IS NOT NULL OR closed_at IS NOT NULL)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['session_issuers','review_logins'] LOOP
    EXECUTE format('ALTER TABLE poggle.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE poggle.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('CREATE POLICY tenant ON poggle.%I
      USING (workspace_id=nullif(current_setting(''poggle.workspace_id'',true),'''')::uuid)',t);
    EXECUTE format('REVOKE ALL ON poggle.%I FROM PUBLIC',t);
  END LOOP;
END;
$$;

CREATE FUNCTION poggle.sync_review_login(w uuid, org text, app text, ticket uuid, event jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  sid uuid;
  snapshot jsonb;
  doc jsonb;
  person jsonb;
  permission jsonb;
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
  IF observed NOT BETWEEN sampled-30 AND sampled OR deadline<=sampled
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
  IF sampled>=deadline OR observed NOT BETWEEN sampled-30 AND sampled THEN RAISE EXCEPTION 'Login expired'; END IF;
  RETURN jsonb_build_object('status','issued','sessionId',sid,'expiresAt',deadline);
END;
$$;
REVOKE ALL ON FUNCTION poggle.sync_review_login(uuid,text,text,uuid,jsonb) FROM PUBLIC;
