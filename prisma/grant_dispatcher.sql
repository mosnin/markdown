-- Optional. Run as the migration owner after creating poggle_dispatcher
-- as a NOLOGIN group. Use a separate login without runtime or review grants.
GRANT USAGE ON SCHEMA poggle TO poggle_dispatcher;
GRANT SELECT(workspace_id,organization,publish_events) ON poggle.workspaces TO poggle_dispatcher;
GRANT SELECT(workspace_id,id,organization,origin,seq,created_at,delivered_at,lease_id,lease_until,attempts)
  ON poggle.outbox TO poggle_dispatcher;
GRANT UPDATE(delivered_at,lease_id,lease_until,attempts) ON poggle.outbox TO poggle_dispatcher;
