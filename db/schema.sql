-- opportunity-app schema: payload and lead tables, the rules engine configuration and the rules audit.
-- dev / prod: run manually, e.g.
--   psql "$DATABASE_URL" -f db/schema.sql
-- local profile: applied automatically to the in-memory database at startup.
-- The app never creates or alters tables in a real database.
-- Safe to re-run (IF NOT EXISTS).

CREATE TABLE IF NOT EXISTS payload (
  id               INTEGER     PRIMARY KEY,            -- random number assigned by the app
  payload          JSONB       NOT NULL,               -- one /ProjectLeads page response
  source           TEXT        NOT NULL,               -- 'cc' = ConstructConnect
  status           TEXT        NOT NULL CHECK (status IN ('Created', 'Publishing', 'Published', 'Failed', 'PartiallyFailed')),
  creation_date    TIMESTAMPTZ NOT NULL,
  lastupdate_date  TIMESTAMPTZ NOT NULL,
  batch_start_time TIMESTAMPTZ NOT NULL,
  batch_end_time   TIMESTAMPTZ                         -- null until the batch finishes
);

-- Used when a batch finishes to close its rows.
CREATE INDEX IF NOT EXISTS payload_batch_start_time_idx ON payload (batch_start_time);
-- Used to find rows waiting to be published.
CREATE INDEX IF NOT EXISTS payload_status_idx ON payload (status);

-- One row per ConstructConnect project, written by processLead.
CREATE TABLE IF NOT EXISTS lead (
  id                             INTEGER          PRIMARY KEY,   -- random number assigned by the app
  project_id                     INTEGER,
  ccpi_project_id                INTEGER,                        -- ConstructConnect id; null for a lead that only has public sources
  source                         TEXT             NOT NULL DEFAULT 'cc' CHECK (source IN ('cc', 'public')),  -- 'cc' once ConstructConnect has the project (it always wins), else 'public'
  dedupe_key                     TEXT,                           -- standardized address + cleaned title (lead_identity); matches a public lead to its later ConstructConnect record
  public_lead_id                 TEXT,                           -- first 16 hex chars of SHA-1(dedupe_key), e.g. 767a8f0b8c865f96; cannot clash with ccpi_project_id
  field_sources                  JSONB,                          -- per field: which source wrote the stored value, its rank and when (merge rule M6)
  source_hashes                  JSONB,                          -- {"cc": hash, "public": hash}: SHA-256 of the last project each source delivered; an identical project is skipped
  title                          TEXT,
  project_value                  NUMERIC(15, 2),
  project_status                 TEXT,
  square_footage                 INTEGER,                        -- rounded from the API number
  document_count                 INTEGER,
  addenda_count                  INTEGER,
  project_url                    TEXT,
  material_demand                TEXT,
  project_updates                TEXT,
  ownership                      TEXT,
  contract_type                  TEXT,
  list_date                      TIMESTAMPTZ,
  stage                          TEXT,
  single_trade_classification    TEXT,
  details                        JSONB,
  categories                     JSONB,
  leed_certification_intent      TEXT,
  document_acq_availability_name TEXT,
  document_acq_availability_id   INTEGER,
  csi_codes                      TEXT,
  commence_date                  DATE,
  completion_date                DATE,
  floors_above_ground            INTEGER,
  floors_below_ground            INTEGER,
  parking_spaces                 INTEGER,
  units                          INTEGER,
  address_line1                  TEXT,                           -- from address[0]
  city                           TEXT,
  state_province                 TEXT,
  postal_code                    TEXT,
  latitude                       DOUBLE PRECISION,               -- from location
  longitude                      DOUBLE PRECISION,
  status                         TEXT             NOT NULL CONSTRAINT lead_status_check CHECK (status IN ('New', 'Stop', 'Early', 'Research', 'Send', 'Converted', 'Won', 'Lost', 'Rejected', 'Ignored')),  -- Stop/Early/Research/Send come from the deciding rule; Converted/Won/Lost/Rejected/Ignored are outcomes set from Pipedrive, and a lead in one of them is never updated by a new payload
  rule_decision_id               INTEGER,                        -- latest rule_evaluation.id
  payload_id                     INTEGER          REFERENCES payload (id),
  priority                       TEXT,                           -- not set yet
  project_desc                   TEXT,                           -- not set yet
  nearest_office                 TEXT,                           -- office_location.office_name closest to the site (M4), from its coordinates or else the centre of its city (Census places, looked up by the batch); null when neither is known. Groups the weekly cap (P2); never sent to Pipedrive
  -- Weekly Pipedrive push (Engine ID in Pipedrive = id). Existing databases: db/migrations/001_lead_push_columns.sql
  pipedrive_lead_id              TEXT,                           -- Pipedrive Lead id (a UUID string)
  push_status                    TEXT             NOT NULL DEFAULT 'NotPushed' CHECK (push_status IN ('NotPushed', 'Pushing', 'Pushed', 'Failed', 'Review')),
  push_attempts                  INTEGER          NOT NULL DEFAULT 0,
  push_error                     TEXT,                           -- last failure, cleared on success
  push_started_at                TIMESTAMPTZ,                    -- set when claimed ('Pushing'); used to reset stuck rows
  pushed_at                      TIMESTAMPTZ,                    -- set when 'Pushed'
  creation_date                  TIMESTAMPTZ      NOT NULL,
  lastupdate_date                TIMESTAMPTZ      NOT NULL,
  CONSTRAINT lead_ccpi_project_id_key UNIQUE (ccpi_project_id),
  CONSTRAINT lead_dedupe_key_key UNIQUE (dedupe_key),
  CONSTRAINT lead_public_lead_id_key UNIQUE (public_lead_id),
  CONSTRAINT lead_identity_check CHECK (
       (source = 'cc'     AND ccpi_project_id IS NOT NULL)
    OR (source = 'public' AND dedupe_key IS NOT NULL AND public_lead_id IS NOT NULL)
  )
);

-- =====================================================================================
-- Rules engine configuration (data: db/rules_data.sql).
-- Read by processLead to screen and score each ConstructConnect project.
-- Business logic: "VCC Opportunity Engine – Lead Business Logic" (steps F3-F5, S1-S3, P1).
--
-- Criteria and formulas are Jexl expressions (npm `jexl`). Evaluation context:
--   project   the ConstructConnect CcpiProject JSON, as received
--   derived   calculated_field values (computed in execution_order before the rules)
--   settings  active rule_setting values, by setting_key
--   ref       lookups built from these tables (e.g. ref.enabled_states for the item's source)
--   scores    lead_raw, lead_raw_max, similar_to_wins, confidence_raw (from scoring_rule)
-- Engine transforms: anyIn (case-insensitive match; scalar or array on the left),
--   pluck, upper, round, isEmpty. Numeric comparisons always check for null first.
-- Versioned rows: PRIMARY KEY (id, version); a row applies when active = true and today is
--   within effective_from / effective_to (NULL = no limit).
-- =====================================================================================

-- States the engine accepts, per source. A project in a state with no enabled row is excluded (F3).
CREATE TABLE IF NOT EXISTS territory_state (
  state_code CHAR(2) NOT NULL,                                        -- two-letter code, as in project.address[0].StateProvince
  source     TEXT    NOT NULL CHECK (source IN ('cc', 'public', 'cc,public')), -- payload.source values, or 'cc,public' for both
  enabled    BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY (state_code, source)
);

-- VCC offices used for distance scoring (M4). Never written to Pipedrive's VCC Office field.
CREATE TABLE IF NOT EXISTS office_location (
  id          INTEGER          PRIMARY KEY,                           -- random number
  office_name TEXT             NOT NULL UNIQUE,                       -- matches the Pipedrive "VCC Office" option
  city        TEXT             NOT NULL,
  state_code  CHAR(2)          NOT NULL,
  address     TEXT             NOT NULL,
  latitude    DOUBLE PRECISION,                                       -- geocode once; offices without coordinates are skipped
  longitude   DOUBLE PRECISION,
  active      BOOLEAN          NOT NULL DEFAULT true
);

-- Approved free public source types (F1, F2), by state: PDF "Free public sources to collect from". Reference data.
-- state_code: two-letter code, or 'US' for a type that is not tied to one state.
CREATE TABLE IF NOT EXISTS public_source_type (
  id                INTEGER PRIMARY KEY,                              -- random number
  source_type       TEXT    NOT NULL,
  state_code        CHAR(2) NOT NULL,                                 -- MO, AR, TN, TX or US
  examples          TEXT,                                             -- Phase 1 examples for this state
  collection_method TEXT,                                             -- how to collect
  reveals           TEXT,                                             -- what it reveals
  enabled           BOOLEAN NOT NULL DEFAULT false,                   -- true when the engine collects this type for the state
  CONSTRAINT public_source_type_key UNIQUE (source_type, state_code)
);

-- Every number and list the rules use (PDF "Settings VCC controls"). Admins change values here, not in code.
CREATE TABLE IF NOT EXISTS rule_setting (
  setting_key    TEXT        NOT NULL,                                -- referenced as settings.<setting_key>
  version        INTEGER     NOT NULL DEFAULT 1,
  value          JSONB       NOT NULL,                                -- number, string or array
  value_type     TEXT        NOT NULL CHECK (value_type IN ('number', 'text', 'list')),
  description    TEXT,
  active         BOOLEAN     NOT NULL DEFAULT true,
  effective_from DATE,
  effective_to   DATE,
  created_by     TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (setting_key, version)
);

-- Tier of every Pipedrive Market Sector / Sub-Sector (S2 project type tiers).
CREATE TABLE IF NOT EXISTS project_type_tier (
  market_sector     TEXT     NOT NULL,
  market_sub_sector TEXT     NOT NULL,
  tier              SMALLINT NOT NULL CHECK (tier BETWEEN 1 AND 4),
  notes             TEXT,
  PRIMARY KEY (market_sector, market_sub_sector)
);

-- Tier used when only the Market Sector is known (S2 sector defaults).
CREATE TABLE IF NOT EXISTS market_sector_tier (
  market_sector TEXT     PRIMARY KEY,
  default_tier  SMALLINT NOT NULL CHECK (default_tier BETWEEN 1 AND 4)
);

-- Maps a source's project type values (e.g. ConstructConnect categories[].Name) to a Pipedrive sub-sector.
-- Empty until real ConstructConnect values are reviewed; unmapped types are classified by AI (M2).
CREATE TABLE IF NOT EXISTS project_type_mapping (
  source            TEXT NOT NULL CHECK (source IN ('cc', 'public')),
  source_value      TEXT NOT NULL,                                    -- value as the source sends it
  market_sector     TEXT NOT NULL,
  market_sub_sector TEXT NOT NULL,
  PRIMARY KEY (source, source_value),
  FOREIGN KEY (market_sector, market_sub_sector) REFERENCES project_type_tier (market_sector, market_sub_sector)
);

-- Variables the rules use that are not plain JSON fields (derived.<name>).
--   formula: `expression` is evaluated by the engine
--   engine:  computed in code (description says how); default_value until available
--   ai:      extracted from source documents (M2); default_value until extracted
CREATE TABLE IF NOT EXISTS calculated_field (
  id               INTEGER     NOT NULL,                              -- random number
  version          INTEGER     NOT NULL DEFAULT 1,
  name             TEXT        NOT NULL,                              -- referenced as derived.<name>
  value_source     TEXT        NOT NULL CHECK (value_source IN ('formula', 'engine', 'ai')),
  expression       TEXT,                                              -- required for 'formula'
  default_value    JSONB,                                             -- used when an engine/ai value is not available
  evaluation_phase TEXT        NOT NULL CHECK (evaluation_phase IN ('before_rules', 'after_scoring')),
  execution_order  INTEGER     NOT NULL,
  description      TEXT        NOT NULL,
  active           BOOLEAN     NOT NULL DEFAULT true,
  effective_from   DATE,
  effective_to     DATE,
  created_by       TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id, version),
  CONSTRAINT calculated_field_name_version_key UNIQUE (name, version),
  CONSTRAINT calculated_field_formula_has_expression CHECK (value_source <> 'formula' OR expression IS NOT NULL)
);

-- Score factors (S2 Lead Score, S3 Confidence Score). A factor's points = MAX or SUM of its
-- matching scoring_rule points, capped at max_points.
CREATE TABLE IF NOT EXISTS scoring_factor (
  code          TEXT     PRIMARY KEY,
  score_type    TEXT     NOT NULL CHECK (score_type IN ('lead', 'confidence')),
  max_points    INTEGER  NOT NULL CHECK (max_points > 0),
  aggregation   TEXT     NOT NULL CHECK (aggregation IN ('max', 'sum')),
  display_order INTEGER  NOT NULL,
  description   TEXT     NOT NULL
);

-- Point rules: when `criteria` is true, the rule adds `points` to its factor.
CREATE TABLE IF NOT EXISTS scoring_rule (
  id              INTEGER     NOT NULL,                               -- random number
  version         INTEGER     NOT NULL DEFAULT 1,
  name            TEXT        NOT NULL,
  step_code       TEXT        NOT NULL CHECK (step_code IN ('S2', 'S3')),
  factor_code     TEXT        NOT NULL REFERENCES scoring_factor (code),
  criteria        TEXT        NOT NULL,                               -- Jexl expression returning true/false
  points          INTEGER     NOT NULL CHECK (points >= 0),
  description     TEXT        NOT NULL,                               -- the rule in business words
  active          BOOLEAN     NOT NULL DEFAULT true,
  execution_order INTEGER     NOT NULL,
  effective_from  DATE,
  effective_to    DATE,
  created_by      TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id, version),
  CONSTRAINT scoring_rule_name_version_key UNIQUE (name, version)
);

-- Screening and push rules, evaluated in execution_order.
--   action:  exclude = drop the item and log `reason` (F3) · keep = the project stays in the engine
--   outcome: stop = never pushed · research = queue for research · early_stage = mark early stage · push = send to Pipedrive
--   stop_on_match: true = the first matching rule ends evaluation; false = record the flag and continue
-- score_gate rules run after scoring; the others run before it.
CREATE TABLE IF NOT EXISTS qualification_rule (
  id              INTEGER     NOT NULL,                               -- random number
  version         INTEGER     NOT NULL DEFAULT 1,
  name            TEXT        NOT NULL,
  step_code       TEXT        NOT NULL CHECK (step_code IN ('F3', 'F4', 'F5', 'S1', 'P1')),
  rule_group      TEXT        NOT NULL CHECK (rule_group IN ('quick_exclusion', 'unknown_check', 'early_stage', 'hard_stop', 'score_gate')),
  criteria        TEXT        NOT NULL,                               -- Jexl expression returning true/false
  action          TEXT        NOT NULL CHECK (action IN ('exclude', 'keep')),
  outcome         TEXT        NOT NULL CHECK (outcome IN ('stop', 'research', 'early_stage', 'push')),
  stop_on_match   BOOLEAN     NOT NULL,
  reason          TEXT        NOT NULL,                               -- logged / shown with the decision
  description     TEXT        NOT NULL,                               -- the rule in business words
  active          BOOLEAN     NOT NULL DEFAULT true,
  execution_order INTEGER     NOT NULL,
  effective_from  DATE,
  effective_to    DATE,
  created_by      TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id, version),
  CONSTRAINT qualification_rule_name_version_key UNIQUE (name, version)
);

-- =====================================================================================
-- Rules audit: what ran, with which rule versions and data, and what was decided.
-- Written by processLead. Rows are never updated; a re-evaluation adds a new rule_evaluation.
-- Rule rows referenced here must not be edited in place: change a rule by inserting a new
-- version (the foreign keys below stop a referenced version from being deleted).
-- =====================================================================================

-- One row per evaluation of one project. lead.rule_decision_id holds the id of the latest one
-- (no foreign key there: lead is created before this table, and the schema must stay re-runnable).
CREATE TABLE IF NOT EXISTS rule_evaluation (
  id                    INTEGER     PRIMARY KEY,                    -- random number assigned by the app
  lead_id               INTEGER     REFERENCES lead (id),           -- null when no lead row exists (e.g. excluded at F3)
  payload_id            INTEGER     NOT NULL REFERENCES payload (id), -- the stored ConstructConnect JSON the rules read
  ccpi_project_id       INTEGER,                                    -- null for a project that only has public sources (see lead.public_lead_id)
  source                TEXT        NOT NULL CHECK (source IN ('cc', 'public')),
  transmission_id       TEXT,                                       -- batch run that produced the payload
  trigger               TEXT        NOT NULL CHECK (trigger IN ('new', 'recheck', 'manual')),
  evaluation_status     TEXT        NOT NULL CHECK (evaluation_status IN ('completed', 'failed')),
  action                TEXT        CHECK (action IS NULL OR action IN ('exclude', 'keep')),
  outcome               TEXT        CHECK (outcome IS NULL OR outcome IN ('stop', 'research', 'early_stage', 'push')),
  reason                TEXT,                                       -- qualification_rule.reason of the deciding rule
  decision_rule_id      INTEGER,
  decision_rule_version INTEGER,
  lead_score            INTEGER,
  confidence_score      INTEGER,
  factor_points         JSONB,                                      -- {"project_type": 25, "stage_timing": 20, ...}
  flags                 JSONB,                                      -- names of matching rules that did not stop evaluation (F4, F5)
  derived_values        JSONB,                                      -- every derived.<name> value used
  settings_used         JSONB,                                      -- {"min_lead_score": {"version": 1, "value": 75}, ...}
  lookup_values         JSONB,                                      -- ref.* values used (unversioned tables: territory_state, office_location, tiers, mapping)
  facts_changed         BOOLEAN,                                    -- false = recheck found no change (M5 "checked, no change")
  engine_version        TEXT,                                       -- app version that ran the rules
  duration_ms           INTEGER,
  error                 TEXT,                                       -- set when evaluation_status = 'failed'
  evaluated_at          TIMESTAMPTZ NOT NULL,
  FOREIGN KEY (decision_rule_id, decision_rule_version) REFERENCES qualification_rule (id, version),
  CONSTRAINT rule_evaluation_decision_complete CHECK ((decision_rule_id IS NULL) = (decision_rule_version IS NULL)),
  CONSTRAINT rule_evaluation_failed_has_error CHECK (evaluation_status <> 'failed' OR error IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS rule_evaluation_lead_idx ON rule_evaluation (lead_id, evaluated_at);
CREATE INDEX IF NOT EXISTS rule_evaluation_project_idx ON rule_evaluation (ccpi_project_id, evaluated_at);
CREATE INDEX IF NOT EXISTS rule_evaluation_payload_idx ON rule_evaluation (payload_id);

-- One row per rule or calculated field that ran in an evaluation.
-- Exactly one rule reference is set, matching rule_kind.
CREATE TABLE IF NOT EXISTS rule_evaluation_detail (
  id                         BIGSERIAL   PRIMARY KEY,               -- high volume; never referenced by id
  evaluation_id              INTEGER     NOT NULL REFERENCES rule_evaluation (id) ON DELETE CASCADE,
  rule_kind                  TEXT        NOT NULL CHECK (rule_kind IN ('calculated_field', 'qualification_rule', 'scoring_rule')),
  calculated_field_id        INTEGER,
  calculated_field_version   INTEGER,
  qualification_rule_id      INTEGER,
  qualification_rule_version INTEGER,
  scoring_rule_id            INTEGER,
  scoring_rule_version       INTEGER,
  rule_name                  TEXT        NOT NULL,                  -- copied for readable queries
  execution_order            INTEGER     NOT NULL,
  matched                    BOOLEAN,                               -- criteria result; null for calculated fields
  result                     JSONB,                                 -- points added (scoring_rule) or value (calculated_field)
  inputs                     JSONB,                                 -- the values the expression read, e.g. {"project.projectValue": 25000000}
  error                      TEXT,
  FOREIGN KEY (calculated_field_id, calculated_field_version) REFERENCES calculated_field (id, version),
  FOREIGN KEY (qualification_rule_id, qualification_rule_version) REFERENCES qualification_rule (id, version),
  FOREIGN KEY (scoring_rule_id, scoring_rule_version) REFERENCES scoring_rule (id, version),
  CONSTRAINT rule_evaluation_detail_one_rule CHECK (
       (rule_kind = 'calculated_field'   AND calculated_field_id IS NOT NULL AND calculated_field_version IS NOT NULL
                                         AND qualification_rule_id IS NULL AND scoring_rule_id IS NULL)
    OR (rule_kind = 'qualification_rule' AND qualification_rule_id IS NOT NULL AND qualification_rule_version IS NOT NULL
                                         AND calculated_field_id IS NULL AND scoring_rule_id IS NULL)
    OR (rule_kind = 'scoring_rule'       AND scoring_rule_id IS NOT NULL AND scoring_rule_version IS NOT NULL
                                         AND calculated_field_id IS NULL AND qualification_rule_id IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS rule_evaluation_detail_evaluation_idx ON rule_evaluation_detail (evaluation_id, execution_order);

-- =====================================================================================
-- Public sources (batch-read-payload). Data: db/public_sources_data.sql.
-- The batch reads territory_state: 'cc' calls ConstructConnect, 'public' runs the public sources below,
-- 'cc,public' does both (ConstructConnect first). A public source runs when its state is enabled for public;
-- state_code 'US' sources run once when any state is enabled for public.
-- =====================================================================================

CREATE TABLE IF NOT EXISTS public_source (
  id              INTEGER     PRIMARY KEY,                            -- random number
  name            TEXT        NOT NULL UNIQUE,
  source_type     TEXT        NOT NULL,                               -- public_source_type.source_type
  state_code      CHAR(2)     NOT NULL,                               -- MO, AR, TN, TX or US (national)
  area            TEXT,
  kind            TEXT        NOT NULL CHECK (kind IN ('arcgis', 'socrata', 'legistar', 'edgar', 'rss', 'page_check', 'agent', 'tabs')),
  method          TEXT,                                               -- api, rss or page_check
  url             TEXT,
  quality         TEXT        NOT NULL CHECK (quality IN ('record', 'news', 'social')),  -- merge rank M6: record (owner, city, permit) > news > social
  config          JSONB       NOT NULL,                               -- collector settings: field mapping, link pattern, keywords, ...
  enabled         BOOLEAN     NOT NULL DEFAULT false,
  disabled_reason TEXT
);

-- Health of each source: consecutive failures drive the admin alert (2 in a row).
CREATE TABLE IF NOT EXISTS source_state (
  source_id            INTEGER     PRIMARY KEY REFERENCES public_source (id),
  last_success         TIMESTAMPTZ,
  consecutive_failures INTEGER     NOT NULL DEFAULT 0,
  last_error           TEXT
);

-- One row per source per run.
CREATE TABLE IF NOT EXISTS source_run (
  id               INTEGER     PRIMARY KEY,                           -- random number
  run_id           TEXT        NOT NULL,                              -- the batch's transmission id
  source_id        INTEGER     NOT NULL REFERENCES public_source (id),
  run_time         TIMESTAMPTZ NOT NULL,
  status           TEXT        NOT NULL CHECK (status IN ('ok', 'failed')),
  items_found      INTEGER     NOT NULL,
  items_unchanged  INTEGER     NOT NULL,
  items_kept       INTEGER     NOT NULL,
  items_skipped    INTEGER     NOT NULL,
  failures         JSONB       NOT NULL,                              -- list of failure messages
  llm_tokens_in    INTEGER     NOT NULL,
  llm_tokens_out   INTEGER     NOT NULL,
  duration_ms      INTEGER     NOT NULL
);
CREATE INDEX IF NOT EXISTS source_run_source_idx ON source_run (source_id, run_time);

-- Change check: a record whose hash is unchanged since the last successful run is not sent to Claude again.
CREATE TABLE IF NOT EXISTS raw_item (
  source_id      INTEGER     NOT NULL REFERENCES public_source (id),
  source_item_id TEXT        NOT NULL,
  content_hash   TEXT        NOT NULL,
  fetched_at     TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (source_id, source_item_id)
);

-- Every record dropped before Claude, with the reason.
CREATE TABLE IF NOT EXISTS skipped_item (
  id             BIGSERIAL   PRIMARY KEY,
  source_id      INTEGER     NOT NULL REFERENCES public_source (id),
  source_item_id TEXT        NOT NULL,
  reason         TEXT        NOT NULL,
  title          TEXT,
  run_id         TEXT        NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS source_alert (
  id                   INTEGER     PRIMARY KEY,                       -- random number
  source_id            INTEGER     NOT NULL REFERENCES public_source (id),
  created_at           TIMESTAMPTZ NOT NULL,
  consecutive_failures INTEGER     NOT NULL,
  message              TEXT        NOT NULL
);

-- How a lead was updated by a later payload (merge rule M6: ConstructConnect wins, public sources fill gaps).
--   write      the stored value was replaced (old_value -> new_value)
--   alternate  the incoming value was not written; kept here for review
--   conflict   a public value disagrees with a stored ConstructConnect value ("Public source disagrees with ConstructConnect")
CREATE TABLE IF NOT EXISTS lead_field_change (
  id            BIGSERIAL   PRIMARY KEY,
  lead_id       INTEGER     NOT NULL REFERENCES lead (id),
  field         TEXT        NOT NULL,
  kind          TEXT        NOT NULL CHECK (kind IN ('write', 'alternate', 'conflict')),
  old_value     JSONB,
  new_value     JSONB,
  source        TEXT        NOT NULL CHECK (source IN ('cc', 'public')),   -- source of the incoming value
  public_source TEXT,                                                      -- public_source.name, null for ConstructConnect
  payload_id    INTEGER     REFERENCES payload (id),
  changed_at    TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS lead_field_change_lead_idx ON lead_field_change (lead_id, changed_at);
