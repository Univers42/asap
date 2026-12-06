-- osionos AI context items (H4): bot files, per user and per bot
-- (docs/superpowers/specs/2026-12-06-track-h-ruling.md, HC22-HC33). Applies
-- AFTER osionos-ai-context-hooks-migration.sql.
--
--   agent_id  NULL = the file is for every bot of its owner; otherwise the id
--             of ONE bot: a built-in id (db-architect) or a custom agent uuid.
--             Text, not a foreign key: built-ins live in code. The service
--             checks the caller may use that bot (HC30) and archives a custom
--             agent's files when the agent is archived.
--   kinds     + notes (the CLAUDE.md-like memory, renamed so it never collides
--             with ai_memories, HC26), style (<= 1200 chars, HC27) and
--             permissions (a JSON object of capability -> allow|ask|deny,
--             tighten-only; 'always' is refused here and in the service, HC31).
--   skills    HC28: a skill's slug (its SKILL.md name) is up to 64 [a-z0-9-]
--             and its description up to 1024; every other kind keeps 32 / 160.
--   unique    one active file per (owner, kind, bot, slug) — the user index
--             without agent_id is replaced (HC29). The workspace index stays.
--
-- Every CHECK that is widened is found by its SHAPE (C1106/C1130): the one on
-- that column alone. A replay finds the named replacement and leaves it alone,
-- so the file runs on every boot. Erasure: ai_context_erase_user deletes every
-- scope='user' row of the user, so a bot file of any kind goes with it (HC29).
--
-- Lock-safe: ACCESS EXCLUSIVE on a small table, bounded by the lock_timeout.
-- Additive: one nullable column; never deletes or rewrites a row.

SET lock_timeout = '5s';

ALTER TABLE public.ai_context_items ADD COLUMN IF NOT EXISTS agent_id text;

DO $$
DECLARE
	found_name text;
	found_def  text;
BEGIN
	IF to_regclass('public.ai_context_items') IS NULL THEN
		RAISE EXCEPTION 'public.ai_context_items is missing: apply osionos-ai-context-migration.sql first';
	END IF;

	-- The kind CHECK, widened by shape.
	SELECT c.conname, pg_get_constraintdef(c.oid) INTO found_name, found_def
	FROM pg_constraint c
	JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attname = 'kind'
	WHERE c.conrelid = 'public.ai_context_items'::regclass AND c.contype = 'c' AND c.conkey = ARRAY[a.attnum];
	IF found_name IS NULL THEN
		RAISE EXCEPTION 'public.ai_context_items has no CHECK on kind alone: refusing to guess which constraint to widen';
	END IF;
	IF found_def NOT LIKE '%''hook''%' THEN
		RAISE EXCEPTION 'ai_context_items does not allow hooks yet: apply osionos-ai-context-hooks-migration.sql before osionos-ai-context-per-bot-migration.sql';
	END IF;
	IF found_def NOT LIKE '%''permissions''%' THEN
		EXECUTE format(
			'ALTER TABLE public.ai_context_items DROP CONSTRAINT %I, ADD CONSTRAINT ai_context_items_kind_check CHECK (kind IN (''skill'', ''rule'', ''command'', ''hook'', ''notes'', ''style'', ''permissions''))',
			found_name);
	END IF;

	-- The slug CHECK on slug alone becomes one that knows the kind (HC28).
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.ai_context_items'::regclass AND conname = 'ai_context_items_slug') THEN
		found_name := NULL;
		SELECT c.conname INTO found_name
		FROM pg_constraint c
		JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attname = 'slug'
		WHERE c.conrelid = 'public.ai_context_items'::regclass AND c.contype = 'c' AND c.conkey = ARRAY[a.attnum];
		IF found_name IS NULL THEN
			RAISE EXCEPTION 'public.ai_context_items has no CHECK on slug alone: refusing to guess which constraint to widen';
		END IF;
		EXECUTE format(
			'ALTER TABLE public.ai_context_items DROP CONSTRAINT %I, ADD CONSTRAINT ai_context_items_slug CHECK (slug ~ ''^[a-z][a-z0-9-]{1,31}$'' OR (kind = ''skill'' AND slug ~ ''^[a-z0-9][a-z0-9-]{0,63}$''))',
			found_name);
	END IF;

	-- The description CHECK, the same way: 1024 for a skill, 160 for the rest.
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.ai_context_items'::regclass AND conname = 'ai_context_items_description') THEN
		found_name := NULL;
		SELECT c.conname INTO found_name
		FROM pg_constraint c
		JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attname = 'description'
		WHERE c.conrelid = 'public.ai_context_items'::regclass AND c.contype = 'c' AND c.conkey = ARRAY[a.attnum];
		IF found_name IS NULL THEN
			RAISE EXCEPTION 'public.ai_context_items has no CHECK on description alone: refusing to guess which constraint to widen';
		END IF;
		EXECUTE format(
			'ALTER TABLE public.ai_context_items DROP CONSTRAINT %I, ADD CONSTRAINT ai_context_items_description CHECK (length(description) BETWEEN 1 AND 160 OR (kind = ''skill'' AND length(description) BETWEEN 1 AND 1024))',
			found_name);
	END IF;

	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.ai_context_items'::regclass AND conname = 'ai_context_items_agent_id') THEN
		ALTER TABLE public.ai_context_items ADD CONSTRAINT ai_context_items_agent_id CHECK (
			agent_id IS NULL OR (scope = 'user' AND agent_id ~ '^[a-z0-9][a-z0-9-]{0,63}$'));
	END IF;
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.ai_context_items'::regclass AND conname = 'ai_context_items_style_body') THEN
		ALTER TABLE public.ai_context_items ADD CONSTRAINT ai_context_items_style_body CHECK (kind <> 'style' OR length(body) <= 1200);
	END IF;
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.ai_context_items'::regclass AND conname = 'ai_context_items_permissions_body') THEN
		ALTER TABLE public.ai_context_items ADD CONSTRAINT ai_context_items_permissions_body CHECK (
			kind <> 'permissions' OR (length(body) <= 2000 AND body ~ '^\s*\{.*\}\s*$' AND body !~* 'always'));
	END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS ai_context_items_user_bot_slug_active_idx
	ON public.ai_context_items (owner_id, kind, coalesce(agent_id, ''), slug) WHERE scope = 'user' AND archived_at IS NULL;
DROP INDEX IF EXISTS public.ai_context_items_user_slug_active_idx;

COMMENT ON COLUMN public.ai_context_items.agent_id IS
	'H4: NULL = the file serves every bot of its owner; else one bot id (a built-in id or a custom agent uuid). Checked by the service (HC30); a custom agent''s files are archived with it.';
COMMENT ON COLUMN public.ai_context_items.kind IS
	'skill, rule, command, hook, notes (CLAUDE.md-like memory of a bot), style (<= 1200 chars) or permissions (capability -> allow|ask|deny, tighten-only, never always).';
