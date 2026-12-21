-- Adds lead.source_hashes: the hash of the last project each source delivered ({"cc": "...", "public": "..."}).
-- The batch skips a project whose hash equals the stored one; processLead writes the hash with every create and update.
-- Leads without a hash (created before this) are sent once, compared field by field, and get their hash then.
-- Fresh databases do not need it: db/schema.sql already has the column. Safe to re-run.
ALTER TABLE lead ADD COLUMN IF NOT EXISTS source_hashes JSONB;
