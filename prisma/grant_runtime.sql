-- Run as migration owner after creating an independent poggle_runtime group.
-- Grant that group to the production login. The login must not own these
-- relations, be a superuser, have BYPASSRLS, or inherit elevated roles.
GRANT USAGE ON SCHEMA poggle TO poggle_runtime;
GRANT SELECT ON poggle.workspaces, poggle.api_tokens, poggle.record_history TO poggle_runtime;
GRANT SELECT,INSERT ON poggle.record_entries,poggle.assurance_events,poggle.state_checks,poggle.drift_observations,poggle.outbox TO poggle_runtime;
GRANT UPDATE(delivered_at,lease_id,lease_until,attempts) ON poggle.outbox TO poggle_runtime;
GRANT SELECT,INSERT ON poggle.context_records,poggle.context_items TO poggle_runtime;
GRANT UPDATE(drift_status,consistent,stale,contradicted,missing,unchecked,checked_at,drifted_at,drift_snapshot) ON poggle.context_records TO poggle_runtime;
GRANT UPDATE(result,detail,evidence) ON poggle.context_items TO poggle_runtime;
REVOKE INSERT ON poggle.eval_revisions,poggle.eval_decisions FROM poggle_runtime;
GRANT SELECT ON poggle.eval_revisions,poggle.eval_decisions TO poggle_runtime;
GRANT EXECUTE ON FUNCTION poggle.evaluation_granted(uuid,text,text,text,text,text) TO poggle_runtime;
GRANT SELECT(workspace_id,run_id) ON poggle.eval_reviews TO poggle_runtime;
