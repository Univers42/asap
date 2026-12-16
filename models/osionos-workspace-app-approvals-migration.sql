-- osionos app approvals: which apps a scope has said yes or no to, served ONLY through the
-- bridge (scripts/bridge-app-approvals.mjs in the osionos app; asap#281, ruling apps-os AO47).
--
-- A workspace's owner or admins decide which apps its members may open. A member's share of
-- one of their own apps waits here as 'pending'; a decision makes it 'approved' or 'refused'.
-- A person's own space needs no row: adding an app there approves it there (AO48). The 'user'
-- scope kind exists so a later unit can record a personal refusal without a second table.
--
-- WHAT IT ADDS
--   public.osionos_app_approvals   primary key (scope_kind, scope_id, app_id)
--   osionos_app_approvals_app_idx  (app_id): "every scope that approved this app", read when
--                                  the app's address changes (AO52)
--   The primary key already serves "the apps of one scope" (its leading columns).
--
-- INVARIANTS THE DATABASE HOLDS, not only the bridge
--   * a pending row names no decider and no decision time; a decided row names both;
--   * only an approved row carries the digest of the address that was approved, so an
--     approval can never outlive the address it was given for without the bridge seeing it;
--   * removing the app (its osionos_pages row) removes its approvals.
--
-- NAME AND ORDER
--   The ruling calls the file osionos-app-approvals-migration.sql. That name sorts before
--   osionos-bridge-migration.sql, which creates osionos_pages, and the ledger runner
--   (scripts/apply-models.sh) applies in plain alphabetical order, so the foreign key below
--   would fail on a from-scratch database. This name sorts after it in both runners.
--
-- WHO REACHES WHAT
--   service_role  everything (the bridge)
--   anyone else   nothing; osionos-service-role-only-migration.sql repeats the revoke last
--
-- scope_id is a workspace id or a user id depending on scope_kind, so it has no foreign key
-- of its own; workspace_id is generated from it and carries the key for workspace rows. A
-- user's own rows (none are written today: adding an app to your own space needs no row) go
-- with the account, through the erasure registry.
--
-- One transaction: this database's default privileges give anon/authenticated
-- SELECT/INSERT/UPDATE/DELETE on every new public table, so a half-applied file would leave
-- the table writable with the public anon key through Kong /rest/v1. Idempotent.
--
-- DOWN (by hand): models/rollback/osionos-workspace-app-approvals-rollback.sql

BEGIN;

CREATE TABLE IF NOT EXISTS public.osionos_app_approvals (
  scope_kind              TEXT        NOT NULL CHECK (scope_kind IN ('user', 'workspace')),
  scope_id                UUID        NOT NULL,
  app_id                  UUID        NOT NULL REFERENCES public.osionos_pages(id) ON DELETE CASCADE,
  state                   TEXT        NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'approved', 'refused')),
  requested_by            UUID        NOT NULL,
  decided_by              UUID,
  approved_address_digest TEXT        CHECK (approved_address_digest ~ '^[0-9a-f]{64}$'),
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at              TIMESTAMPTZ,
  -- scope_id names a workspace or a user, so it cannot carry a foreign key itself. This column
  -- is the workspace when there is one: a deleted workspace takes its decisions with it, and a
  -- row for a workspace that does not exist is refused (23503).
  workspace_id            UUID        GENERATED ALWAYS AS (CASE WHEN scope_kind = 'workspace' THEN scope_id END) STORED
                                      REFERENCES public.osionos_workspaces(id) ON DELETE CASCADE,
  PRIMARY KEY (scope_kind, scope_id, app_id),
  CONSTRAINT osionos_app_approvals_decided
    CHECK ((state = 'pending') = (decided_by IS NULL) AND (state = 'pending') = (decided_at IS NULL)),
  CONSTRAINT osionos_app_approvals_digest
    CHECK ((state = 'approved') = (approved_address_digest IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS osionos_app_approvals_app_idx
  ON public.osionos_app_approvals (app_id);

REVOKE ALL ON public.osionos_app_approvals FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.osionos_app_approvals TO service_role;

ALTER TABLE public.osionos_app_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.osionos_app_approvals FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS osionos_app_approvals_service_role_all ON public.osionos_app_approvals;
CREATE POLICY osionos_app_approvals_service_role_all ON public.osionos_app_approvals
  FOR ALL TO service_role USING (true) WITH CHECK (true);

-- The realtime event trigger attaches a row-broadcasting trigger to every new public table.
-- Nothing consumes approval changes, and a broadcast is one more path out of the table.
DROP TRIGGER IF EXISTS osionos_app_approvals_realtime_trigger ON public.osionos_app_approvals;

COMMIT;
