-- Optional. Run as the migration owner after creating a separate NOLOGIN
-- group. Only a trusted server login with the runtime group may also hold
-- this group. Never grant this group to the shared poggle_runtime role.
GRANT SELECT, INSERT ON poggle.eval_reviews TO poggle_review_writer;
GRANT EXECUTE ON FUNCTION poggle.review_session(uuid,text,boolean) TO poggle_review_writer;
