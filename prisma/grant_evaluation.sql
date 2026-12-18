-- Only the trusted evaluation service login holds this NOLOGIN group
-- alongside runtime. Never grant it to the shared runtime group.
GRANT EXECUTE ON FUNCTION poggle.stage_revision(uuid,text,text,text,text,integer,text,jsonb) TO poggle_evaluation_writer;
GRANT EXECUTE ON FUNCTION poggle.stage_decision(uuid,text,text,text,text,uuid,uuid,uuid,text,jsonb,jsonb) TO poggle_evaluation_writer;
