-- Local mock data for the rules engine. NOT for dev / prod.
-- Applied automatically by `npm run local` (in-memory database). For `npm run local:pg`, run it once after
-- db/schema.sql and db/rules_data.sql:  psql "$LOCAL_DATABASE_URL" -f local-runner/mock/mock-rules-seed.sql

-- Approximate city coordinates for the offices, so distance scoring works locally.
-- Only fills offices that have no coordinates yet, so geocoded values are never overwritten.
UPDATE office_location SET latitude = 34.7465, longitude = -92.2896  WHERE office_name = 'Little Rock, AR' AND latitude IS NULL;
UPDATE office_location SET latitude = 36.0822, longitude = -94.1719  WHERE office_name = 'Fayetteville, AR' AND latitude IS NULL;
UPDATE office_location SET latitude = 39.1031, longitude = -94.5844  WHERE office_name = 'Kansas City, MO' AND latitude IS NULL;
UPDATE office_location SET latitude = 33.0807, longitude = -96.8861  WHERE office_name = 'Dallas, TX' AND latitude IS NULL;
UPDATE office_location SET latitude = 29.9900, longitude = -95.5800  WHERE office_name = 'Houston, TX' AND latitude IS NULL;
UPDATE office_location SET latitude = 33.9200, longitude = -84.3500  WHERE office_name = 'Atlanta, GA' AND latitude IS NULL;
UPDATE office_location SET latitude = 27.9500, longitude = -82.5100  WHERE office_name = 'Tampa, FL' AND latitude IS NULL;
UPDATE office_location SET latitude = 33.4600, longitude = -111.9300 WHERE office_name = 'Phoenix, AZ' AND latitude IS NULL;
UPDATE office_location SET latitude = 33.6800, longitude = -117.8600 WHERE office_name = 'Irvine, CA' AND latitude IS NULL;

-- The mock API's category names mapped to Pipedrive sub-sectors.
-- Real ConstructConnect values must be reviewed before the dev / prod mapping is written.
INSERT INTO project_type_mapping (source, source_value, market_sector, market_sub_sector) VALUES
  ('cc', 'Retail',       'Retail',                         'Strip Center & Malls'),
  ('cc', 'Office',       'Commercial / Corporate Office',  'Low/Mid-Rise Office'),
  ('cc', 'Healthcare',   'Healthcare',                     'Medical Office Building (MOB)'),
  ('cc', 'Educational',  'Institutional & Education',      'K-12 Education'),
  ('cc', 'Multi-Family', 'Residential / Multi-Family',     'Multi-Family'),
  ('cc', 'Industrial',   'Industrial & Logistics',         'Warehouse & Distribution'),
  ('cc', 'Data Center',  'Advanced Technology & Science',  'Data Centers')
ON CONFLICT DO NOTHING;
