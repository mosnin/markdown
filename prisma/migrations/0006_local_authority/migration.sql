-- One authoritative installation per workspace in this opt-in pilot.
-- A trusted publisher appends a complete snapshot and advances the head
-- in one transaction. No runtime role may publish or reset the stop.
CREATE TABLE poggle.authority_versions (
  workspace_id uuid NOT NULL REFERENCES poggle.workspaces,
  revision bigint NOT NULL CHECK (revision > 0),
  document jsonb NOT NULL CHECK (jsonb_typeof(document)='object'
    AND octet_length(document::text) <= 1048576),
  PRIMARY KEY (workspace_id,revision)
);
CREATE TABLE poggle.authority_heads (
  workspace_id uuid PRIMARY KEY,
  revision bigint NOT NULL,
  FOREIGN KEY (workspace_id,revision) REFERENCES poggle.authority_versions
);
CREATE TABLE poggle.authority_stops (
  workspace_id uuid PRIMARY KEY REFERENCES poggle.workspaces,
  stopped boolean NOT NULL DEFAULT true,
  generation bigint NOT NULL DEFAULT 1 CHECK (generation > 0)
);

-- Preserve the stop generation referenced by each review, even if a
-- stop is set and cleared between two reads.
CREATE TABLE poggle.authority_stop_history (
  workspace_id uuid NOT NULL REFERENCES poggle.workspaces,
  generation bigint NOT NULL,
  stopped boolean NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (workspace_id,generation)
);
CREATE FUNCTION poggle.record_authority_stop() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  INSERT INTO poggle.authority_stop_history(workspace_id,generation,stopped)
    VALUES (NEW.workspace_id,NEW.generation,NEW.stopped);
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION poggle.record_authority_stop() FROM PUBLIC;
CREATE TRIGGER record_stop AFTER INSERT OR UPDATE ON poggle.authority_stops
  FOR EACH ROW EXECUTE FUNCTION poggle.record_authority_stop();

CREATE FUNCTION poggle.guard_authority() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP='DELETE' OR TG_TABLE_NAME IN ('authority_versions','authority_stop_history') OR NEW.workspace_id<>OLD.workspace_id THEN
    RAISE EXCEPTION 'Immutable authority history';
  END IF;
  IF TG_TABLE_NAME='authority_stops' THEN
    NEW.generation := OLD.generation+1;
  ELSIF NEW.revision<=OLD.revision THEN
    RAISE EXCEPTION 'Authority revision must increase';
  END IF;
  RETURN NEW;
END;
$$;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['authority_versions','authority_heads','authority_stops','authority_stop_history'] LOOP
    EXECUTE format('ALTER TABLE poggle.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE poggle.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('CREATE POLICY tenant ON poggle.%I
      USING (workspace_id=nullif(current_setting(''poggle.workspace_id'',true),'''')::uuid)',t);
    EXECUTE format('REVOKE ALL ON poggle.%I FROM PUBLIC',t);
    EXECUTE format('CREATE TRIGGER guard BEFORE UPDATE OR DELETE ON poggle.%I
      FOR EACH ROW EXECUTE FUNCTION poggle.guard_authority()',t);
  END LOOP;
END;
$$;

-- Lock the two mutable pointers, then read the immutable version in a
-- separate statement. A head that changed during the wait can point to a
-- version invisible to the first statement snapshot.
CREATE FUNCTION poggle.local_authority(w uuid, finalize boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE rev bigint; halted boolean; gen bigint; snapshot jsonb;
BEGIN
  IF w IS DISTINCT FROM nullif(current_setting('poggle.workspace_id',true),'')::uuid THEN
    RETURN NULL;
  END IF;
  IF finalize IS TRUE THEN
    SELECT revision INTO STRICT rev FROM poggle.authority_heads WHERE workspace_id=w FOR SHARE;
    SELECT stopped,generation INTO STRICT halted,gen FROM poggle.authority_stops WHERE workspace_id=w FOR SHARE;
  ELSE
    SELECT revision INTO STRICT rev FROM poggle.authority_heads WHERE workspace_id=w;
    SELECT stopped,generation INTO STRICT halted,gen FROM poggle.authority_stops WHERE workspace_id=w;
  END IF;
  SELECT document INTO STRICT snapshot FROM poggle.authority_versions
    WHERE workspace_id=w AND revision=rev;
  RETURN jsonb_build_object('revision',rev::text || '/' || gen::text,'stopped',halted,'document',snapshot);
END;
$$;
REVOKE ALL ON FUNCTION poggle.local_authority(uuid,boolean) FROM PUBLIC;
