-- Upgrades an EXISTING database to the public-sources schema. Fresh databases do not need it: db/schema.sql already has all of this.
-- Safe to re-run. Run in this order (each file is safe to re-run):
--   1. psql "$DATABASE_URL" -f db/migrations/002_public_sources_and_lead_identity.sql   (this file: changes to existing tables)
--   2. psql "$DATABASE_URL" -f db/schema.sql                                            (creates the new tables)
--   3. psql "$DATABASE_URL" -f db/rules_data.sql                                        (adds the pre-filter setting)
--   4. psql "$DATABASE_URL" -f db/public_sources_data.sql                               (source types by state, and the sources)
--
-- What changes:
--   territory_state   source may be 'cc,public'; MO, AR and TN move from 'cc' to 'cc,public' (their public sources run too)
--   lead              ccpi_project_id may be null (public-only leads); new source, dedupe_key, public_lead_id, field_sources;
--                     new statuses Converted, Won, Lost, Rejected, Ignored
--   rule_evaluation   ccpi_project_id may be null
--   public_source_type  new state_code column; one row per type and state

BEGIN;

-- territory_state: 'cc', 'public' or 'cc,public'
ALTER TABLE territory_state DROP CONSTRAINT IF EXISTS territory_state_source_check;
ALTER TABLE territory_state ADD CONSTRAINT territory_state_source_check CHECK (source IN ('cc', 'public', 'cc,public'));
UPDATE territory_state SET source = 'cc,public'
 WHERE source = 'cc' AND state_code IN ('MO', 'AR', 'TN')
   AND NOT EXISTS (SELECT 1 FROM territory_state t WHERE t.state_code = territory_state.state_code AND t.source = 'cc,public');

-- lead: identity for ConstructConnect and public leads
ALTER TABLE lead ALTER COLUMN ccpi_project_id DROP NOT NULL;
ALTER TABLE lead ADD COLUMN IF NOT EXISTS source         TEXT NOT NULL DEFAULT 'cc';
ALTER TABLE lead ADD COLUMN IF NOT EXISTS dedupe_key     TEXT;
ALTER TABLE lead ADD COLUMN IF NOT EXISTS public_lead_id TEXT;
ALTER TABLE lead ADD COLUMN IF NOT EXISTS field_sources  JSONB;
ALTER TABLE lead DROP CONSTRAINT IF EXISTS lead_source_check;
ALTER TABLE lead ADD CONSTRAINT lead_source_check CHECK (source IN ('cc', 'public'));
ALTER TABLE lead DROP CONSTRAINT IF EXISTS lead_dedupe_key_key;
ALTER TABLE lead ADD CONSTRAINT lead_dedupe_key_key UNIQUE (dedupe_key);
ALTER TABLE lead DROP CONSTRAINT IF EXISTS lead_public_lead_id_key;
ALTER TABLE lead ADD CONSTRAINT lead_public_lead_id_key UNIQUE (public_lead_id);
ALTER TABLE lead DROP CONSTRAINT IF EXISTS lead_identity_check;
ALTER TABLE lead ADD CONSTRAINT lead_identity_check CHECK (
     (source = 'cc'     AND ccpi_project_id IS NOT NULL)
  OR (source = 'public' AND dedupe_key IS NOT NULL AND public_lead_id IS NOT NULL)
);
ALTER TABLE lead DROP CONSTRAINT IF EXISTS lead_status_check;
ALTER TABLE lead ADD CONSTRAINT lead_status_check
  CHECK (status IN ('New', 'Stop', 'Early', 'Research', 'Send', 'Converted', 'Won', 'Lost', 'Rejected', 'Ignored'));

-- rule_evaluation: a public-only project has no ccpi_project_id
ALTER TABLE rule_evaluation ALTER COLUMN ccpi_project_id DROP NOT NULL;

-- public_source_type: by state
ALTER TABLE public_source_type ADD COLUMN IF NOT EXISTS state_code CHAR(2);
UPDATE public_source_type SET state_code = 'US' WHERE state_code IS NULL;
ALTER TABLE public_source_type ALTER COLUMN state_code SET NOT NULL;
ALTER TABLE public_source_type DROP CONSTRAINT IF EXISTS public_source_type_source_type_key;
ALTER TABLE public_source_type DROP CONSTRAINT IF EXISTS public_source_type_key;
ALTER TABLE public_source_type ADD CONSTRAINT public_source_type_key UNIQUE (source_type, state_code);

COMMIT;
