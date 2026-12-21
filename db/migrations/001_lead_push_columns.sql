-- Adds the lead columns that db/schema.sql has but an older lead table lacks: nearest_office and the weekly Pipedrive push columns.
-- Run before 002 on a database created from an older schema.sql. Fresh databases do not need it. Safe to re-run.
ALTER TABLE lead ADD COLUMN IF NOT EXISTS nearest_office    TEXT;
ALTER TABLE lead ADD COLUMN IF NOT EXISTS pipedrive_lead_id TEXT;
ALTER TABLE lead ADD COLUMN IF NOT EXISTS push_status       TEXT NOT NULL DEFAULT 'NotPushed';
ALTER TABLE lead ADD COLUMN IF NOT EXISTS push_attempts     INTEGER NOT NULL DEFAULT 0;
ALTER TABLE lead ADD COLUMN IF NOT EXISTS push_error        TEXT;
ALTER TABLE lead ADD COLUMN IF NOT EXISTS push_started_at   TIMESTAMPTZ;
ALTER TABLE lead ADD COLUMN IF NOT EXISTS pushed_at         TIMESTAMPTZ;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'lead_push_status_check' AND conrelid = 'lead'::regclass) THEN
    ALTER TABLE lead ADD CONSTRAINT lead_push_status_check CHECK (push_status IN ('NotPushed', 'Pushing', 'Pushed', 'Failed', 'Review'));
  END IF;
END $$;
