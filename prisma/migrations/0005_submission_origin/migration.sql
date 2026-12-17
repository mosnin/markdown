-- Historical decisions have no trustworthy origin. Do not backfill them.
-- The decision and origin share one INSERT, tenant policy and update denial.
ALTER TABLE poggle.eval_decisions ADD COLUMN submission_origin jsonb,
  ADD CONSTRAINT eval_origin_binding CHECK (submission_origin IS NULL OR (
    jsonb_typeof(submission_origin) = 'object'
    AND submission_origin->'version' = '1'::jsonb
    AND lower(submission_origin->'binding'->>'workspace') = workspace_id::text
    AND submission_origin->'binding'->>'runId' = run_id::text
    AND lower(submission_origin->'binding'->>'operation') = operation::text
    AND submission_origin->'binding'->>'actor' = actor
    AND submission_origin->'binding'->>'clientId' = client_id
    AND submission_origin->'binding'->>'submitterTokenDigest' ~ '^[a-f0-9]{64}$'
  ) IS TRUE);
