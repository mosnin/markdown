-- Dedicated NOLOGIN group only. Provision each service login separately.
GRANT USAGE ON SCHEMA poggle TO poggle_session_issuer;
GRANT EXECUTE ON FUNCTION poggle.sync_review_login(uuid,text,text,uuid,jsonb) TO poggle_session_issuer;
