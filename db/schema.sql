-- batch-read-payload schema.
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
  ccpi_project_id                INTEGER          NOT NULL,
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
  status                         TEXT             NOT NULL CHECK (status IN ('New')),
  rule_decision_id               INTEGER,                        -- not set yet
  payload_id                     INTEGER          REFERENCES payload (id),
  priority                       TEXT,                           -- not set yet
  project_desc                   TEXT,                           -- not set yet
  creation_date                  TIMESTAMPTZ      NOT NULL,
  lastupdate_date                TIMESTAMPTZ      NOT NULL,
  CONSTRAINT lead_ccpi_project_id_key UNIQUE (ccpi_project_id)
);
