-- The rollback of models/osionos-workspace-app-approvals-migration.sql (asap#281, the
-- per-scope app approvals).
--
-- THE RUNNER NEVER PICKS THIS FILE UP
--   The runner's glob is "${MODELS_DIR}"/*.sql and this file lives in the
--   models/rollback/ subdirectory, which that glob does not reach. A rollback is
--   run by hand, by the deploy owner.
--
-- IDEMPOTENT: IF EXISTS shaped, so it can be applied twice.
--
-- WHAT A ROLLBACK COSTS
--   Every workspace's decisions are forgotten: each pending request, each approval and each
--   refusal. No app, page or personal space is touched. Roll the bridge back first: a bridge
--   that still serves the approval routes answers 502 on them once the table is gone.

SET lock_timeout = '5s';

DROP TABLE IF EXISTS public.osionos_app_approvals;
