-- aa1 the per-scope app approvals (models/osionos-workspace-app-approvals-migration.sql,
-- ruling apps-os AO47): the primary key is (scope_kind, scope_id, app_id); a scope kind or a
-- state outside the lists is refused (23514); a pending row may name no decider, a decided row
-- must name one, and only an approved row carries an address digest, 64 hex characters
-- (23514); the same app twice in one scope is refused (23505); service_role, which the bridge
-- runs as, may write; anon and authenticated may not read (42501); removing the app's page
-- removes its approvals; a row for a workspace that does not exist is refused (23503), and
-- deleting a workspace removes what it decided while the app itself stays.
-- Piped between chat-autopost-checks.sql and account-checks.sql (run_checks), so
-- account-checks' isolation rows stay last.
-- Caveat: the fixtures are hand-built rows that roll back, not rows the bridge made.
BEGIN;
CREATE OR REPLACE FUNCTION pg_temp.aa_try(p_sql text, p_role text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE v_state text;
BEGIN
  EXECUTE format('SET LOCAL ROLE %I', p_role);
  BEGIN
    EXECUTE p_sql;
    v_state := 'ok';
  EXCEPTION WHEN others THEN GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
  END;
  RESET ROLE;
  RETURN v_state;
END
$$;
INSERT INTO public.osionos_workspaces (id, owner_id, name, slug)
  VALUES ('a9a9a9a9-0000-4000-8000-000000000001', 'a9a9a9a9-0000-4000-8000-0000000000a1', 'aa', 'aa-1'),
         ('a9a9a9a9-0000-4000-8000-000000000002', 'a9a9a9a9-0000-4000-8000-0000000000a1', 'aa other', 'aa-2');
INSERT INTO public.osionos_pages (id, workspace_id, title)
  VALUES ('a9a9a9a9-0000-4000-8000-0000000000b1', 'a9a9a9a9-0000-4000-8000-000000000001', 'aa app'),
         ('a9a9a9a9-0000-4000-8000-0000000000b2', 'a9a9a9a9-0000-4000-8000-000000000001', 'aa app 2'),
         ('a9a9a9a9-0000-4000-8000-0000000000b3', 'a9a9a9a9-0000-4000-8000-000000000001', 'aa app 3');
DO $$
DECLARE
  ins text := 'INSERT INTO public.osionos_app_approvals (scope_kind, scope_id, app_id, state, requested_by, decided_by, approved_address_digest, decided_at) '
           || 'VALUES (%L, ''a9a9a9a9-0000-4000-8000-000000000001'', %L, %L, ''a9a9a9a9-0000-4000-8000-0000000000a2'', %s, %s, %s)';
  other text := 'INSERT INTO public.osionos_app_approvals (scope_kind, scope_id, app_id, requested_by) '
             || 'VALUES (''workspace'', %L, %L, ''a9a9a9a9-0000-4000-8000-0000000000a2'')';
  app1 text := 'a9a9a9a9-0000-4000-8000-0000000000b1';
  app2 text := 'a9a9a9a9-0000-4000-8000-0000000000b2';
  app3 text := 'a9a9a9a9-0000-4000-8000-0000000000b3';
  who text := quote_literal('a9a9a9a9-0000-4000-8000-0000000000a1');
  digest text := quote_literal(repeat('ab', 32));
  r text[] := ARRAY[]::text[];
  pk text;
  left_rows int;
BEGIN
  SELECT string_agg(a.attname, ',' ORDER BY k.ord) INTO pk
    FROM pg_index i
    JOIN unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord) ON true
    JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
   WHERE i.indrelid = to_regclass('public.osionos_app_approvals') AND i.indisprimary;
  r := r || ('pk=' || coalesce(pk, 'missing'));
  r := r || ('pending=' || pg_temp.aa_try(format(ins, 'workspace', app1, 'pending', 'NULL', 'NULL', 'NULL'), 'service_role'));
  r := r || ('twice=' || pg_temp.aa_try(format(ins, 'workspace', app1, 'pending', 'NULL', 'NULL', 'NULL'), 'service_role'));
  r := r || ('approved=' || pg_temp.aa_try(format(ins, 'workspace', app2, 'approved', who, digest, 'now()'), 'service_role'));
  r := r || ('refused=' || pg_temp.aa_try(format(ins, 'workspace', app3, 'refused', who, 'NULL', 'now()'), 'service_role'));
  r := r || ('kind=' || pg_temp.aa_try(format(ins, 'team', app3, 'pending', 'NULL', 'NULL', 'NULL'), 'service_role'));
  r := r || ('state=' || pg_temp.aa_try(format(ins, 'user', app3, 'archived', 'NULL', 'NULL', 'NULL'), 'service_role'));
  r := r || ('pending_decider=' || pg_temp.aa_try(format(ins, 'user', app3, 'pending', who, 'NULL', 'now()'), 'service_role'));
  r := r || ('approved_no_decider=' || pg_temp.aa_try(format(ins, 'user', app3, 'approved', 'NULL', digest, 'NULL'), 'service_role'));
  r := r || ('approved_no_digest=' || pg_temp.aa_try(format(ins, 'user', app3, 'approved', who, 'NULL', 'now()'), 'service_role'));
  r := r || ('refused_digest=' || pg_temp.aa_try(format(ins, 'user', app3, 'refused', who, digest, 'now()'), 'service_role'));
  r := r || ('short_digest=' || pg_temp.aa_try(format(ins, 'user', app3, 'approved', who, quote_literal('abc'), 'now()'), 'service_role'));
  r := r || ('anon=' || pg_temp.aa_try('SELECT 1 FROM public.osionos_app_approvals', 'anon'));
  r := r || ('authenticated=' || pg_temp.aa_try('SELECT 1 FROM public.osionos_app_approvals', 'authenticated'));
  DELETE FROM public.osionos_pages WHERE id = app2::uuid;
  SELECT count(*) INTO left_rows FROM public.osionos_app_approvals WHERE app_id = app2::uuid;
  r := r || ('cascade=' || left_rows::text);
  r := r || ('ghost_workspace=' || pg_temp.aa_try(format(other, 'a9a9a9a9-0000-4000-8000-0000000000ff', app1), 'service_role'));
  r := r || ('other_workspace=' || pg_temp.aa_try(format(other, 'a9a9a9a9-0000-4000-8000-000000000002', app1), 'service_role'));
  DELETE FROM public.osionos_workspaces WHERE id = 'a9a9a9a9-0000-4000-8000-000000000002';
  SELECT count(*) INTO left_rows FROM public.osionos_app_approvals WHERE scope_id = 'a9a9a9a9-0000-4000-8000-000000000002';
  r := r || ('workspace_cascade=' || left_rows::text || '/' || (SELECT count(*) FROM public.osionos_pages WHERE id = app1::uuid)::text);
  PERFORM set_config('osionos.check.aa', array_to_string(r, ' '), true);
END $$;
SELECT 'app_approvals',
       (SELECT count(*) FROM unnest(string_to_array(current_setting('osionos.check.aa', true), ' ')) AS x(v)
         WHERE v NOT IN ('pk=scope_kind,scope_id,app_id', 'pending=ok', 'twice=23505', 'approved=ok', 'refused=ok',
                         'kind=23514', 'state=23514', 'pending_decider=23514', 'approved_no_decider=23514',
                         'approved_no_digest=23514', 'refused_digest=23514', 'short_digest=23514',
                         'anon=42501', 'authenticated=42501', 'cascade=0',
                         'ghost_workspace=23503', 'other_workspace=ok', 'workspace_cascade=0/1'))
     + (CASE WHEN array_length(string_to_array(current_setting('osionos.check.aa', true), ' '), 1) = 18 THEN 0 ELSE 1 END),
       coalesce(current_setting('osionos.check.aa', true), 'unset');
ROLLBACK;
