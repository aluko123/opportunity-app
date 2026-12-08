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
  status           TEXT        NOT NULL CHECK (status IN ('Created', 'Processed')),
  creation_date    TIMESTAMPTZ NOT NULL,
  lastupdate_date  TIMESTAMPTZ NOT NULL,
  batch_start_time TIMESTAMPTZ NOT NULL,
  batch_end_time   TIMESTAMPTZ                         -- null until the batch finishes
);

-- Used when a batch finishes to close its rows.
CREATE INDEX IF NOT EXISTS payload_batch_start_time_idx ON payload (batch_start_time);
