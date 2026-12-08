-- Replay shim, run by scripts/db_test.sh just before
-- 20260412000001_skill_agent_child_containment.sql, in its transaction.
--
-- That migration creates folders_workspace_{select,insert,update,delete},
-- but 20260409000002_rls_policies.sql already created policies with the same
-- four names, so on a fresh database it fails with "policy already exists".
-- Production applied it, so its history differs from a replay here.
--
-- The current schema does not depend on which definition wins: 20260412000005
-- and 20260413000003 drop and recreate all four. Dropping the earlier
-- policies first lets the replay continue to the same end state.
DROP POLICY IF EXISTS folders_workspace_select ON public.folders;
DROP POLICY IF EXISTS folders_workspace_insert ON public.folders;
DROP POLICY IF EXISTS folders_workspace_update ON public.folders;
DROP POLICY IF EXISTS folders_workspace_delete ON public.folders;
