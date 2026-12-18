-- Optional. Run as the migration owner after creating a separate NOLOGIN
-- group. Only a trusted server login with the runtime group may also hold
-- this group. Never grant this group to the shared poggle_runtime role.
REVOKE INSERT ON poggle.eval_reviews FROM poggle_review_writer;
GRANT SELECT ON poggle.eval_reviews TO poggle_review_writer;
GRANT EXECUTE ON FUNCTION poggle.review_session(uuid,text,boolean) TO poggle_review_writer;
GRANT EXECUTE ON FUNCTION poggle.stage_review(uuid,uuid,uuid,text,text,text,text,text,text,text,text,uuid,text) TO poggle_review_writer;
GRANT EXECUTE ON FUNCTION poggle.review_key_current(uuid,text,text,jsonb,boolean) TO poggle_review_writer;
GRANT EXECUTE ON FUNCTION poggle.pin_operator(uuid,uuid,text,bytea) TO poggle_review_writer;
GRANT EXECUTE ON FUNCTION poggle.approval_continuity(uuid,uuid,text,text,jsonb) TO poggle_review_writer;
