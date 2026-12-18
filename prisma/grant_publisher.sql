-- Dedicated NOLOGIN group only. No table access, bootstrap or stop controls.
GRANT USAGE ON SCHEMA poggle TO poggle_authority_publisher;
GRANT EXECUTE ON FUNCTION poggle.publish_authority(uuid,bigint,bigint,jsonb) TO poggle_authority_publisher;
