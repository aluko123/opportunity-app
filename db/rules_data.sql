-- Rules engine configuration data (tables in db/schema.sql).
-- Sources: Rules.xlsx (rules, scoring, settings, states, offices) and
--          "VCC Opportunity Engine – Lead Business Logic" PDF (full tier table, sector defaults, formulas).
-- Run after db/schema.sql:  psql "$DATABASE_URL" -f db/rules_data.sql   (or run it from DataGrip)
-- Safe to re-run: existing rows are left unchanged (ON CONFLICT DO NOTHING).
-- To change a rule, insert a new version row and deactivate or end-date the old one.
-- description = the rule in business words (spreadsheet text); criteria = the Jexl expression the engine runs.

-- territory_state (F3): states accepted per source.
-- source: 'cc' = ConstructConnect only, 'public' = public sources only, 'cc,public' = both (ConstructConnect first).
-- A state that is not enabled is never called. A rule uses the row that matches the item's own source.
INSERT INTO territory_state (state_code, source, enabled) VALUES
  ('MO', 'cc,public', true),
  ('AR', 'cc,public', true),
  ('TN', 'cc,public', true),
  ('TX', 'public', false),
  ('GA', 'public', false),
  ('FL', 'public', false),
  ('AZ', 'public', false),
  ('CA', 'public', false)
ON CONFLICT DO NOTHING;

-- office_location (M4). latitude / longitude geocoded from the addresses with OpenStreetMap Nominatim (street-level, approximate).
INSERT INTO office_location (id, office_name, city, state_code, address, latitude, longitude, active) VALUES
  (1197434319, 'Little Rock, AR', 'Little Rock', 'AR', '1 Information Way, Suite 300, Little Rock, AR 72202', 34.7710327, -92.3061452, true),
  (458970319, 'Fayetteville, AR', 'Fayetteville', 'AR', '1277 E. Joyce Blvd., Suite 101, Fayetteville, AR 72703', 36.1212197, -94.1410377, true),
  (1545467300, 'Kansas City, MO', 'Kansas City', 'MO', '600 Broadway Blvd., Suite 670, Kansas City, MO 64105', 39.1063640, -94.5882000, true),
  (167616513, 'Dallas, TX', 'Dallas', 'TX', '5752 Grandscape Blvd., Suite 200, The Colony, TX 75056', 33.0744528, -96.8608754, true),
  (1250408300, 'Houston, TX', 'Houston', 'TX', '20333 State Hwy. 249, Suite 370, Houston, TX 77070', 29.9881394, -95.5732275, true),
  (1897340563, 'Atlanta, GA', 'Atlanta', 'GA', '5 Concourse Pkwy., Suite 2450, Atlanta, GA 30328', 33.9155590, -84.3569119, true),
  (1550134758, 'Tampa, FL', 'Tampa', 'FL', '4600 W. Cypress St., Suite 460, Tampa, FL 33607', 27.9517585, -82.5226264, true),
  (883297813, 'Phoenix, AZ', 'Phoenix', 'AZ', '1365 N Scottsdale Rd, Suite 140, Scottsdale, AZ 85257', 33.4633573, -111.9244010, true),
  (779480686, 'Irvine, CA', 'Irvine', 'CA', '18201 Von Karman Ave., Suite 100, Irvine, CA 92612', 33.6789335, -117.8518026, true)
ON CONFLICT DO NOTHING;

-- public_source_type: no rows in the spreadsheet yet.

-- rule_setting. Descriptions starting with NEW were added so the criteria can run; VCC to confirm.
INSERT INTO rule_setting (setting_key, version, value, value_type, description, active, created_by) VALUES
  ('excluded_work_types', 1, '["Single-family homes", "Highways and bridges", "Utilities and pipelines", "Equipment-only", "Process plants", "Direct federal military", "Maintenance contracts"]'::jsonb, 'list', 'F3: work types that are dropped. Values must match the source vocabulary (ConstructConnect categories[].Name); review against real API data.', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  ('min_construction_value', 1, '2000000'::jsonb, 'number', 'F3 / S2: minimum construction value in USD ($2M).', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  ('commercial_min', 1, '15000000'::jsonb, 'number', 'S2: commercial sweet spot lower bound ($15M).', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  ('commercial_max', 1, '40000000'::jsonb, 'number', 'S2: commercial sweet spot upper bound ($40M).', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  ('multifamily_min', 1, '30000000'::jsonb, 'number', 'S2: multifamily sweet spot lower bound ($30M).', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  ('multifamily_max', 1, '100000000'::jsonb, 'number', 'S2: multifamily sweet spot upper bound ($100M).', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  ('refresh_schedule', 1, '"daily"'::jsonb, 'text', 'M5: how often stored projects are rechecked.', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  ('min_lead_score', 1, '75'::jsonb, 'number', 'P1: minimum Lead Score to push.', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  ('min_confidence', 1, '75'::jsonb, 'number', 'P1: minimum Confidence Score to push.', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  ('weekly_lead_cap', 1, '10'::jsonb, 'number', 'P2: Leads pushed per office area per week.', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  ('learning_min_conversions', 1, '30'::jsonb, 'number', 'L4: converted Leads needed before similar-to-wins points turn on.', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  ('multi_family_sectors', 1, '["Residential / Multi-Family"]'::jsonb, 'list', 'S2: Market Sectors that use the multifamily sweet spot (replaces multi_family).', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  ('multi_family_sub_sectors', 1, '["Mixed Use - Residential Dominant"]'::jsonb, 'list', 'S2: Market Sub-Sectors that use the multifamily sweet spot (replaces multi_family).', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  ('distance_band_1', 1, '250'::jsonb, 'number', 'S2 / P1: first distance band upper bound, miles.', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  ('distance_band_2', 1, '500'::jsonb, 'number', 'S2: second distance band upper bound, miles.', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  ('distance_band_3', 1, '750'::jsonb, 'number', 'S2: third distance band upper bound, miles.', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  ('freshness_days', 1, '30'::jsonb, 'number', 'S1 / S3: facts older than this need a recheck; first recency band, days.', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  ('recency_band_2', 1, '90'::jsonb, 'number', 'S3: second recency band upper bound, days.', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  ('prefilter_excluded_patterns', 1, '["single[- ]family", "\\bsfr\\b", "\\bduplex\\b", "residential - (new|addition|rehab)", "highway", "\\bbridge\\b", "pipeline", "sewer", "water main", "utilit", "\\bmaintenance contract", "^building residential - (addition|rehab)", "\\b(plumbing|electrical|mechanical|roofing|irrigation|fence|sign|foundation repair|tree removal|swimming pool|solar)\\b.*\\bpermit\\b", "^(commercial )?(plumbing|electrical|mechanical|roofing|irrigation|fence|sign)\\b", "^residential\\b", "urban forestry"]'::jsonb, 'list', 'NEW public sources: regular expressions matched (case-insensitive) against a record''s permit type and title before Claude is called. Extends excluded_work_types, which holds the business wording; patterns catch the permit-system wording.', true, 'seed: public source prototype settings (2026-12-19)'),
  ('prefilter_excluded_patterns', 2, E'["^(?!building commercial|building use|commercial)[\\\\s\\\\S]*single[- ]family", "\\\\bsfr\\\\b", "\\\\bduplex\\\\b", "residential - (new|addition|rehab)", "highway", "\\\\bbridge\\\\b", "pipeline", "sewer", "water main", "utilit", "\\\\bmaintenance contract", "^building residential - (addition|rehab)", "\\\\b(plumbing|electrical|mechanical|roofing|irrigation|fence|sign|foundation repair|tree removal|swimming pool|solar)\\\\b.*\\\\bpermit\\\\b", "^(commercial )?(plumbing|electrical|mechanical|roofing|irrigation|fence|sign)\\\\b", "^residential\\\\b", "urban forestry"]'::jsonb, 'list', 'NEW public sources v2: the single-family pattern skips permit types that start with Commercial or Use & Occupancy, so a description that mentions an old house does not exclude them.', true, 'seed: public source pre-filter tuning (2026-12-28)'),
  ('prefilter_excluded_patterns', 3, E'["^(?!building commercial|building use|commercial)[\\\\s\\\\S]*single[- ]family", "\\\\bsfr\\\\b", "\\\\bduplex\\\\b", "residential - (new|addition|rehab)", "highway", "\\\\bbridge\\\\b", "pipeline", "sewer", "water main", "utilit", "\\\\bmaintenance contract", "^building residential - (addition|rehab)", "^(?!building commercial|building use|commercial)[\\\\s\\\\S]*\\\\b(plumbing|electrical|mechanical|roofing|irrigation|fence|sign|foundation repair|tree removal|swimming pool|solar)\\\\b.*\\\\bpermit\\\\b", "^(commercial )?(plumbing|electrical|mechanical|roofing|irrigation|fence|sign)\\\\b", "^residential\\\\b", "urban forestry"]'::jsonb, 'list', 'NEW public sources v3: the trade-word pattern (plumbing, electrical, sign, ...) also skips Commercial and Use & Occupancy permit types.', true, 'seed: public source pre-filter tuning (2026-12-28)'),
  ('excluded_project_statuses', 1, '["Canceled", "Completed"]'::jsonb, 'list', 'NEW F3: project statuses that are dropped (was literal text in the rule).', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  ('design_stages', 1, '["Design"]'::jsonb, 'list', 'NEW S2: project.stage values meaning design is underway. Confirm against ConstructConnect stage values.', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  ('entitlement_stages', 1, '["Entitlement"]'::jsonb, 'list', 'NEW S2: project.stage values meaning entitlement. Confirm against ConstructConnect stage values.', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  ('early_stages', 1, '["Concept", "Land acquired"]'::jsonb, 'list', 'NEW S2: project.stage values for concept or land acquired. Confirm against ConstructConnect stage values.', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  ('early_stages', 2, '["Concept", "Land acquired", "Planning"]'::jsonb, 'list', 'NEW S2: project.stage values for concept or land acquired. Confirm against ConstructConnect stage values. v2: "Planning" added (public permit applications are early stage).', true, 'seed: public source test (2026-12-28)'),
  ('client_active_years', 1, '5'::jsonb, 'number', 'NEW M3 client match: a client whose latestWonTime (in the client_list setting) is within this many years is "active", older is "past". The meeting said 1 year; confirm with the business.', true, 'seed: client list logic (2026-12-30)'),
  ('client_match_threshold', 1, '0.85'::jsonb, 'number', 'NEW M3 client match: how alike the owner name and a client_list name must be, from 0 to 1, after normalizing (case, punctuation, LLC/Inc). 1 = exact only. Lower values match more names and risk false matches.', true, 'seed: client list logic (2026-12-30)'),
  ('negotiated_contract_types', 1, '["Negotiated GC/CM", "CM/CM-at-Risk to GC", "CM/CM-at-Risk to Sub"]'::jsonb, 'list', 'NEW S2: project.contractType values treated as negotiated / precon. Proposal; VCC to confirm.', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  ('hard_bid_contract_types', 1, '["Open GC Bidding", "Open Sub Bidding", "Pre-Qual/Invited GC", "Pre-Qual/Invited Sub", "Bidding as Prime"]'::jsonb, 'list', 'NEW S2: project.contractType values treated as hard bid. Proposal; VCC to confirm.', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  ('early_stage_item_types', 1, '["zoning case", "site plan", "plat", "permit", "incentive", "land sale"]'::jsonb, 'list', 'NEW F5: item types kept as early-stage projects when they name a site or owner.', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  ('anchor_min_value', 1, '1000000000'::jsonb, 'number', 'NEW S1: value at which a data center or plant is a large anchor ($1B).', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  ('anchor_sub_sectors', 1, '["Data Centers", "Heavy Industrial / Processing"]'::jsonb, 'list', 'NEW S1: sub-sectors that become anchors at anchor_min_value. Proposal; VCC to confirm.', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  ('mixed_use_tier', 1, '1'::jsonb, 'number', 'NEW S2: tier for any Mixed Use sub-sector.', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  ('parking_structure_tier', 1, '2'::jsonb, 'number', 'NEW S2: tier for parking structures (no Pipedrive sub-sector).', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)')
ON CONFLICT DO NOTHING;

-- project_type_tier (S2). Sector pairing is a proposal awaiting VCC approval (PDF).
INSERT INTO project_type_tier (market_sector, market_sub_sector, tier, notes) VALUES
  ('Retail', 'Strip Center & Malls', 1, NULL),
  ('Retail', 'Big Box / Power Center', 1, NULL),
  ('Retail', 'Grocery', 1, NULL),
  ('Retail', 'Restaurant & Food Service', 1, NULL),
  ('Retail', 'Automotive & Dealerships', 1, NULL),
  ('Retail', 'Self-Storage / Public-Storage', 1, NULL),
  ('Mixed Use', 'Mixed Use - Retail Dominant', 1, NULL),
  ('Mixed Use', 'Mixed Use - Commercial Dominant', 1, NULL),
  ('Mixed Use', 'Mixed Use - Residential Dominant', 1, NULL),
  ('Hospitality', 'Entertainment & Leisure', 1, NULL),
  ('Hospitality', 'Hotels', 2, NULL),
  ('Hospitality', 'Convention & Event Center', 2, NULL),
  ('Commercial / Corporate Office', 'Corporate Headquarters', 2, NULL),
  ('Commercial / Corporate Office', 'Low/Mid-Rise Office', 2, NULL),
  ('Commercial / Corporate Office', 'High-Rise Office', 2, NULL),
  ('Commercial / Corporate Office', 'Financial & Banking', 2, NULL),
  ('Industrial & Logistics', 'Warehouse & Distribution', 2, NULL),
  ('Industrial & Logistics', 'Light Manufacturing & Assembly', 2, NULL),
  ('Industrial & Logistics', 'Cold Storage / Food Processing', 2, NULL),
  ('Residential / Multi-Family', 'Multi-Family', 2, NULL),
  ('Residential / Multi-Family', 'Student Housing', 2, NULL),
  ('Residential / Multi-Family', 'Townhomes & Row Houses', 2, NULL),
  ('Residential / Multi-Family', 'Affordable & Supportive Housing', 2, NULL),
  ('Healthcare', 'Medical Office Building (MOB)', 3, NULL),
  ('Healthcare', 'Specialty Ambulatory Center', 3, NULL),
  ('Healthcare', 'Acute Care / Hospitals', 3, NULL),
  ('Healthcare', 'Senior Living & Care', 3, NULL),
  ('Institutional & Education', 'Universities & Higher Education', 3, NULL),
  ('Institutional & Education', 'K-12 Education', 3, NULL),
  ('Institutional & Education', 'Libraries & Specialized Learning', 3, NULL),
  ('Public & Municipal', 'Civic & Administrative', 3, NULL),
  ('Public & Municipal', 'First Responders & Public Safety', 3, NULL),
  ('Public & Municipal', 'Parks & Public Recreation', 3, NULL),
  ('Public & Municipal', 'Aviation & Aerospace Transit', 3, 'Airport renovations'),
  ('Advanced Technology & Science', 'Data Centers', 3, 'Micro and edge; $1B+ campuses are anchors (S1)'),
  ('Advanced Technology & Science', 'Life Sciences & Cleanrooms', 4, NULL),
  ('Advanced Technology & Science', 'Semiconductor & Advanced Electronics', 4, NULL),
  ('Industrial & Logistics', 'Heavy Industrial / Processing', 4, NULL),
  ('Public & Municipal', 'Aerospace & Defense', 4, NULL),
  ('Public & Municipal', 'Infrastructure & Surface Transit', 4, 'Highways, bridges, utilities and pipelines stay excluded (F3)')
ON CONFLICT DO NOTHING;

-- market_sector_tier (S2): tier when only the sector is known.
INSERT INTO market_sector_tier (market_sector, default_tier) VALUES
  ('Retail', 1),
  ('Mixed Use', 1),
  ('Hospitality', 2),
  ('Commercial / Corporate Office', 2),
  ('Industrial & Logistics', 2),
  ('Residential / Multi-Family', 2),
  ('Healthcare', 3),
  ('Institutional & Education', 3),
  ('Public & Municipal', 3),
  ('Advanced Technology & Science', 4)
ON CONFLICT DO NOTHING;

-- project_type_mapping: no ConstructConnect rows until real categories[].Name values are reviewed.
-- source = 'public': building-use names that Claude writes for public-source leads, mapped to a tier (first proposal from the
-- Nashville tests; the tiers are a business decision). Not mapped on purpose, pending a decision: Residential, Personal Care
-- Services, Leasing / Sales Office, Religious Institution.
INSERT INTO project_type_mapping (source, source_value, market_sector, market_sub_sector) VALUES
  ('public', 'Multifamily', 'Residential / Multi-Family', 'Multi-Family'),
  ('public', 'Multi-Family Residential', 'Residential / Multi-Family', 'Multi-Family'),
  ('public', 'Retail', 'Retail', 'Strip Center & Malls'),
  ('public', 'Bar or Nightclub', 'Retail', 'Restaurant & Food Service'),
  ('public', 'Office', 'Commercial / Corporate Office', 'Low/Mid-Rise Office'),
  ('public', 'General Office', 'Commercial / Corporate Office', 'Low/Mid-Rise Office'),
  ('public', 'Warehouse', 'Industrial & Logistics', 'Warehouse & Distribution'),
  ('public', 'Wholesale', 'Industrial & Logistics', 'Warehouse & Distribution'),
  ('public', 'Distributive Business / Wholesale', 'Industrial & Logistics', 'Warehouse & Distribution'),
  ('public', 'Hospital', 'Healthcare', 'Acute Care / Hospitals')
ON CONFLICT DO NOTHING;

-- calculated_field: variables the rules use (derived.<name>), in execution order.
INSERT INTO calculated_field (id, version, name, value_source, expression, default_value, evaluation_phase, execution_order, description, active, created_by) VALUES
  (351689207, 1, 'state_code', 'formula', 'project.address[0].StateProvince|upper', NULL, 'before_rules', 10, 'Two-letter state of the project address.', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (1425090612, 1, 'work_types', 'formula', 'project.categories|pluck("Name")', NULL, 'before_rules', 20, 'Work / building-use types the source gives (ConstructConnect categories[].Name).', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (1062222405, 1, 'market_sub_sectors', 'engine', NULL, '[]'::jsonb, 'before_rules', 30, 'Pipedrive Market Sub-Sectors: derived.work_types mapped through project_type_mapping; AI classifies unmapped types (M2).', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (602363198, 1, 'market_sectors', 'engine', NULL, '[]'::jsonb, 'before_rules', 40, 'Market Sectors of derived.market_sub_sectors (project_type_tier); AI may give a sector alone.', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (1390442023, 1, 'project_tier', 'engine', NULL, NULL, 'before_rules', 50, 'S2 tier: highest tier among market_sub_sectors (project_type_tier); any Mixed Use = settings.mixed_use_tier; parking structure = settings.parking_structure_tier; only sector known = market_sector_tier.default_tier; nothing known = null (unknown).', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (1212673935, 1, 'is_multi_family', 'formula', 'derived.market_sectors|anyIn(settings.multi_family_sectors) || derived.market_sub_sectors|anyIn(settings.multi_family_sub_sectors)', NULL, 'before_rules', 60, 'True when the project uses the multifamily sweet spot.', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (1233430497, 1, 'bid_type', 'formula', '(project.contractType|anyIn(settings.negotiated_contract_types)) ? "Negotiated" : ((project.contractType|anyIn(settings.hard_bid_contract_types)) ? "Hard Bid" : null)', NULL, 'before_rules', 70, 'Procurement method from project.contractType: Negotiated, Hard Bid or null (unknown). AI may also set RFP or Preconstruction (M2).', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (1387393992, 1, 'owner_name', 'engine', NULL, NULL, 'before_rules', 80, 'Owner or developer company: the Owner role in project.projectRoles ($expand=projectRoles); AI fills it when missing (M2).', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (1950466603, 1, 'client_relationship', 'engine', NULL, '"none"'::jsonb, 'before_rules', 90, 'M3 client match: active (VCC project with owner/developer in last 5 years), past, known_partner (only architect/engineer/broker has history) or none.', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (1484409370, 1, 'distance_miles', 'engine', NULL, NULL, 'before_rules', 100, 'M4: straight-line miles from project.location (or the city centre) to the nearest active office_location with coordinates.', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (1506730581, 1, 'days_since_confirmed', 'engine', NULL, NULL, 'before_rules', 110, 'Days since a source last returned the project (ConstructConnect: batch_start_time of the newest payload that contains it).', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (1430790185, 1, 'days_since_update', 'engine', NULL, NULL, 'before_rules', 120, 'Days since the project facts last changed in any source. ConstructConnect sends no update date, so the engine compares stored facts between runs.', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (667818942, 1, 'best_source_type', 'engine', NULL, '"ConstructConnect"'::jsonb, 'before_rules', 130, 'M1/M6: highest-ranking source type behind the project (Owner, Developer, City record, Permit record, ConstructConnect, Business news, Social post, Newsletter).', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (1325491219, 1, 'independent_sources_agreeing', 'engine', NULL, '1'::jsonb, 'before_rules', 140, 'M1: number of independent sources that agree on the project.', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (1990988033, 1, 'conflict_level', 'engine', NULL, '"none"'::jsonb, 'before_rules', 150, 'M6: none, minor or major disagreement between sources.', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (1039709036, 1, 'seeks_suppliers_only', 'ai', NULL, NULL, 'before_rules', 160, 'True when the item only seeks material suppliers or vendors.', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (2050571870, 1, 'is_general_market_news', 'ai', NULL, NULL, 'before_rules', 170, 'True when the item is general market news (public sources).', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (1374767511, 1, 'names_specific_project', 'ai', NULL, NULL, 'before_rules', 180, 'True when the item names a specific project.', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (2109768937, 1, 'item_type', 'ai', NULL, NULL, 'before_rules', 190, 'Public-source item type: zoning case, site plan, plat, permit, incentive, land sale, news.', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (1457133759, 1, 'names_specific_site', 'ai', NULL, NULL, 'before_rules', 200, 'True when the item names a specific site, project, owner or developer.', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (942190800, 1, 'gc_selected', 'ai', NULL, NULL, 'before_rules', 210, 'True when a general contractor has been selected (ConstructConnect projectRoles or permit naming a contractor).', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (894158846, 1, 'has_open_phase', 'ai', NULL, NULL, 'before_rules', 220, 'True when a separate open phase or package exists.', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (242822269, 1, 'has_private_developer', 'ai', NULL, NULL, 'before_rules', 230, 'True when a private developer or prime sits between a federal owner and the contractor.', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (223395688, 1, 'is_stadium', 'ai', NULL, NULL, 'before_rules', 240, 'True when the project is a stadium.', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (1211653134, 1, 'has_separate_package', 'ai', NULL, NULL, 'before_rules', 250, 'True when an anchor project has a named, separate building or package VCC could build.', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (543052057, 1, 'build_intent', 'ai', NULL, NULL, 'before_rules', 260, 'False when a completed land purchase shows no sign of plans to build.', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (1125573799, 1, 'land_buyer_identified', 'ai', NULL, NULL, 'before_rules', 270, 'True when a land sale names the buyer.', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (376805385, 1, 'entitlement_approved', 'ai', NULL, NULL, 'before_rules', 280, 'True when entitlement has been approved.', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (1638033569, 1, 'is_large_anchor', 'formula', 'derived.is_stadium == true || (derived.market_sub_sectors|anyIn(settings.anchor_sub_sectors) && project.projectValue != null && project.projectValue >= settings.anchor_min_value)', NULL, 'before_rules', 290, 'S1: stadium, or a data center / plant at or above settings.anchor_min_value.', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (808389444, 1, 'converted_lead_count', 'engine', NULL, '0'::jsonb, 'before_rules', 300, 'L1: number of pushed Leads converted to Deals.', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (297081374, 1, 'learning_active', 'formula', 'derived.converted_lead_count != null && derived.converted_lead_count >= settings.learning_min_conversions', NULL, 'before_rules', 310, 'L4: similar-to-wins points are used once enough Leads have converted.', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (1924126481, 1, 'lead_score', 'formula', 'derived.learning_active ? scores.lead_raw + scores.similar_to_wins : (scores.lead_raw / scores.lead_raw_max * 100)|round', NULL, 'after_scoring', 320, 'S2: raw + similar-to-wins when learning is active, otherwise round(raw / 90 * 100). scores.lead_raw_max = sum of lead factor max points except similar_to_wins (90).', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (1592082743, 1, 'confidence_score', 'formula', 'scores.confidence_raw', NULL, 'after_scoring', 330, 'S3: sum of the confidence factor points (0-100).', true, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)')
ON CONFLICT DO NOTHING;

-- scoring_factor (S2, S3).
INSERT INTO scoring_factor (code, score_type, max_points, aggregation, display_order, description) VALUES
  ('project_type', 'lead', 25, 'max', 10, 'Project type tier'),
  ('stage_timing', 'lead', 20, 'max', 20, 'Stage and timing'),
  ('size', 'lead', 15, 'max', 30, 'Size against the sweet spot for its type'),
  ('client_relationship', 'lead', 20, 'max', 40, 'Client relationship'),
  ('distance', 'lead', 10, 'max', 50, 'Distance to nearest office'),
  ('similar_to_wins', 'lead', 10, 'max', 60, 'Similar to past wins (L4, engine-calculated; off until learning is active)'),
  ('source_quality', 'confidence', 30, 'max', 70, 'Source quality'),
  ('second_source', 'confidence', 25, 'max', 80, 'Confirmed by a second source'),
  ('recency', 'confidence', 20, 'max', 90, 'How recent'),
  ('key_facts', 'confidence', 15, 'sum', 100, 'Key facts filled, 3 points each'),
  ('agreement', 'confidence', 10, 'max', 110, 'Sources agree')
ON CONFLICT DO NOTHING;

-- scoring_rule, in spreadsheet order.
INSERT INTO scoring_rule (id, version, name, step_code, factor_code, criteria, points, description, active, execution_order, created_by) VALUES
  (250800318, 1, 's2_project_type_tier_1', 'S2', 'project_type', 'derived.project_tier == 1', 25, 'if(project.type = tier 1)', true, 10, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (1058713640, 1, 's2_project_type_tier_2', 'S2', 'project_type', 'derived.project_tier == 2', 17, 'if(project.type = tier 2)', true, 20, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (1769280726, 1, 's2_project_type_tier_3', 'S2', 'project_type', 'derived.project_tier == 3', 10, 'if(project.type = tier 3)', true, 30, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (782509562, 1, 's2_project_type_tier_4', 'S2', 'project_type', 'derived.project_tier == 4', 4, 'if(project.type = tier 4)', true, 40, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (1374695233, 1, 's2_project_type_unknown', 'S2', 'project_type', 'derived.project_tier == null', 8, 'if(project.type = unknown)', true, 50, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (1627472463, 1, 's2_stage_design_underway_no_gc', 'S2', 'stage_timing', 'project.stage|anyIn(settings.design_stages) && derived.gc_selected != true', 20, 'if(project.stage = "Design") and (general contractor)', true, 60, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (1512361012, 1, 's2_stage_entitlement_approved_owner_known', 'S2', 'stage_timing', 'project.stage|anyIn(settings.entitlement_stages) && derived.entitlement_approved == true && derived.owner_name != null', 16, 'project.stage = "Entitlement" AND project.entitlement_approved = TRUE AND project.owner IS NOT NULL', true, 70, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (433983611, 1, 's2_stage_negotiated_rfp_precon', 'S2', 'stage_timing', 'derived.bid_type|anyIn(["Negotiated", "RFP", "Preconstruction"])', 14, 'project.bid_type IN ("Negotiated", "RFP", "Preconstruction")', true, 80, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (220026767, 1, 's2_stage_hard_bid', 'S2', 'stage_timing', 'derived.bid_type == "Hard Bid"', 8, 'project.bid_type = "Hard Bid"', true, 90, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (474009215, 1, 's2_stage_concept_or_land_acquired', 'S2', 'stage_timing', 'project.stage|anyIn(settings.early_stages)', 6, 'project.stage IN ("Concept", "Land acquired")', true, 100, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (162335924, 1, 's2_stage_unknown', 'S2', 'stage_timing', 'project.stage == null && derived.bid_type == null', 6, 'project.stage = UNKNOWN AND project.bid_type = UNKNOWN', true, 110, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (469545348, 1, 's2_size_commercial_in_sweet_spot', 'S2', 'size', 'derived.is_multi_family != true && project.projectValue != null && project.projectValue >= settings.commercial_min && project.projectValue <= settings.commercial_max', 15, 'NOT multi_family AND projectValue >= commercial_min AND projectValue <= commercial_max', true, 120, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (827997721, 1, 's2_size_commercial_above_sweet_spot', 'S2', 'size', 'derived.is_multi_family != true && project.projectValue != null && project.projectValue > settings.commercial_max', 10, 'NOT multi_family AND projectValue > commercial_max', true, 130, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (564938646, 1, 's2_size_commercial_below_sweet_spot', 'S2', 'size', 'derived.is_multi_family != true && project.projectValue != null && project.projectValue >= settings.min_construction_value && project.projectValue < settings.commercial_min', 9, 'NOT multi_family AND projectValue >= min_construction_value AND projectValue < commercial_min', true, 140, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (1668692555, 1, 's2_size_multifamily_in_sweet_spot', 'S2', 'size', 'derived.is_multi_family == true && project.projectValue != null && project.projectValue >= settings.multifamily_min && project.projectValue <= settings.multifamily_max', 15, 'multi_family AND projectValue >= multifamily_min AND projectValue <= multifamily_max', true, 150, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (428980410, 1, 's2_size_multifamily_above_sweet_spot', 'S2', 'size', 'derived.is_multi_family == true && project.projectValue != null && project.projectValue > settings.multifamily_max', 10, 'multi_family AND projectValue > multifamily_max', true, 160, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (1875722942, 1, 's2_size_multifamily_below_sweet_spot', 'S2', 'size', 'derived.is_multi_family == true && project.projectValue != null && project.projectValue >= settings.min_construction_value && project.projectValue < settings.multifamily_min', 9, 'multi_family AND projectValue >= min_construction_value AND projectValue < multifamily_min', true, 170, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (502931499, 1, 's2_size_unknown', 'S2', 'size', 'project.projectValue == null', 6, 'projectValue = UNKNOWN', true, 180, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (285134530, 1, 's2_client_relationship_active', 'S2', 'client_relationship', 'derived.client_relationship == "active"', 20, 'if(client_realationship=active)', true, 190, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (1931241526, 1, 's2_client_relationship_past', 'S2', 'client_relationship', 'derived.client_relationship == "past"', 15, 'if(client_realationship=past)', true, 200, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (466789751, 1, 's2_client_relationship_known_partner', 'S2', 'client_relationship', 'derived.client_relationship == "known_partner"', 8, 'if(client_realationship=known_partner)', true, 210, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (165302042, 1, 's2_client_relationship_none', 'S2', 'client_relationship', 'derived.client_relationship == null || derived.client_relationship == "none"', 0, 'if(client_realationship=UNKNOWN)', true, 220, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (983264842, 1, 's2_distance_band_1', 'S2', 'distance', 'derived.distance_miles != null && derived.distance_miles <= settings.distance_band_1', 10, 'if(distance_miles <= distance_band_1)', true, 230, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (647966158, 1, 's2_distance_band_2', 'S2', 'distance', 'derived.distance_miles != null && derived.distance_miles > settings.distance_band_1 && derived.distance_miles <= settings.distance_band_2', 6, 'if(distance_miles > distance_band_1 AND distance_miles <= distance_band_2)', true, 240, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (629206439, 1, 's2_distance_band_3', 'S2', 'distance', 'derived.distance_miles != null && derived.distance_miles > settings.distance_band_2 && derived.distance_miles <= settings.distance_band_3', 3, 'if(distance_miles > distance_band_2 AND distance_miles <= distance_band_3)', true, 250, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (114133190, 1, 's2_distance_beyond_band_3', 'S2', 'distance', 'derived.distance_miles != null && derived.distance_miles > settings.distance_band_3', 1, 'if(distance_miles > distance_band_3)', true, 260, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (2122259530, 1, 's3_source_quality_owner_or_record', 'S3', 'source_quality', 'derived.best_source_type|anyIn(["Owner", "Developer", "City record", "Permit record"])', 30, 'best_source_type IN ("Owner","Developer","City record","Permit record")', true, 270, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (681691625, 1, 's3_source_quality_constructconnect', 'S3', 'source_quality', 'derived.best_source_type|anyIn(["ConstructConnect"])', 25, 'best_source_type = "ConstructConnect"', true, 280, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (1495666207, 1, 's3_source_quality_business_news', 'S3', 'source_quality', 'derived.best_source_type|anyIn(["Business news"])', 18, 'best_source_type = "Business news"', true, 290, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (793382170, 1, 's3_source_quality_social_or_newsletter', 'S3', 'source_quality', 'derived.best_source_type|anyIn(["Social post", "Newsletter"])', 5, 'best_source_type IN ("Social post","Newsletter")', true, 300, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (2081097017, 1, 's3_second_source_two_or_more', 'S3', 'second_source', 'derived.independent_sources_agreeing != null && derived.independent_sources_agreeing >= 2', 25, 'independent_sources_agreeing >= 2', true, 310, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (979402313, 1, 's3_second_source_one', 'S3', 'second_source', 'derived.independent_sources_agreeing == 1', 10, 'independent_sources_agreeing = 1', true, 320, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (803561912, 1, 's3_recency_within_freshness', 'S3', 'recency', 'derived.days_since_update != null && derived.days_since_update <= settings.freshness_days', 20, 'days_since_update <= freshness_days', true, 330, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (740045938, 1, 's3_recency_within_band_2', 'S3', 'recency', 'derived.days_since_update != null && derived.days_since_update > settings.freshness_days && derived.days_since_update <= settings.recency_band_2', 12, 'days_since_update > freshness_days AND days_since_update <= recency_band_2', true, 340, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (1145068484, 1, 's3_recency_older', 'S3', 'recency', 'derived.days_since_update != null && derived.days_since_update > settings.recency_band_2', 4, 'days_since_update > recency_band_2', true, 350, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (411745330, 1, 's3_key_fact_owner_filled', 'S3', 'key_facts', 'derived.owner_name != null', 3, 'owner IS NOT NULL', true, 360, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (905691241, 1, 's3_key_fact_address_filled', 'S3', 'key_facts', 'project.address[0].AddressLine1 != null', 3, 'adress IS NOT NULL', true, 370, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (699648849, 1, 's3_key_fact_type_filled', 'S3', 'key_facts', 'derived.project_tier != null', 3, 'type IS NOT NULL', true, 380, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (1698393162, 1, 's3_key_fact_value_filled', 'S3', 'key_facts', 'project.projectValue != null', 3, 'value IS NOT NULL', true, 390, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (1672855720, 1, 's3_key_fact_stage_filled', 'S3', 'key_facts', 'project.stage != null', 3, 'stage IS NOT NULL', true, 400, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (229779361, 1, 's3_agreement_none', 'S3', 'agreement', 'derived.conflict_level|anyIn(["none"])', 10, 'conflict_level = "None"', true, 410, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (1427059630, 1, 's3_agreement_minor', 'S3', 'agreement', 'derived.conflict_level|anyIn(["minor"])', 5, 'conflict_level = "Minor"', true, 420, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (139251888, 1, 's3_agreement_major', 'S3', 'agreement', 'derived.conflict_level|anyIn(["major"])', 0, 'conflict_level = "major"', true, 430, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)')
ON CONFLICT DO NOTHING;

-- qualification_rule, in spreadsheet order (score gates rewritten: see descriptions).
INSERT INTO qualification_rule (id, version, name, step_code, rule_group, criteria, action, outcome, stop_on_match, reason, description, active, execution_order, created_by) VALUES
  (1658182245, 1, 'f3_state_not_enabled', 'F3', 'quick_exclusion', '!(derived.state_code|anyIn(ref.enabled_states))', 'exclude', 'stop', true, 'Outside territory', 'if state in the state table is not enabled or missing', true, 10, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (773080992, 1, 'f3_excluded_work_type', 'F3', 'quick_exclusion', 'derived.work_types|anyIn(settings.excluded_work_types)', 'exclude', 'stop', true, 'Excluded work type', 'if (work_types is in Single-family homes, highways and bridges, utilities and pipelines, equipment-only, process plants, direct federal military, maintenance contracts)', true, 20, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (648453685, 1, 'f3_inactive_status', 'F3', 'quick_exclusion', 'project.projectStatus|anyIn(settings.excluded_project_statuses) || project.stage|anyIn(settings.excluded_project_statuses)', 'exclude', 'stop', true, 'Not active', 'if (status is in "Canceled", "Completed")', true, 30, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (537573151, 1, 'f3_suppliers_or_vendors_only', 'F3', 'quick_exclusion', 'derived.seeks_suppliers_only == true', 'exclude', 'stop', true, 'Not a VCC service', 'if (item only material suppliers or vendors)', true, 40, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (261141108, 1, 'f3_below_min_construction_value', 'F3', 'quick_exclusion', 'project.projectValue != null && project.projectValue < settings.min_construction_value && !(derived.client_relationship|anyIn(["active", "past"]))', 'exclude', 'stop', true, 'Below minimum size', 'if(projectValue < min_construction_value and owner is not in exsisting client)', true, 50, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (1901291563, 1, 'f5_no_named_project', 'F5', 'quick_exclusion', 'derived.is_general_market_news == true && derived.names_specific_project != true', 'exclude', 'stop', true, 'No named project', 'if(item is general market news with no named project)', true, 60, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (1648345222, 1, 'f4_value_or_type_unknown', 'F4', 'unknown_check', 'project.projectValue == null || derived.work_types|isEmpty', 'keep', 'research', false, 'Unknown value or type', 'if(min_construction_value is null or unknown and work_types is null or unknown)', true, 70, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (456814674, 1, 'f5_early_stage_named_item', 'F5', 'early_stage', 'derived.item_type|anyIn(settings.early_stage_item_types) && derived.names_specific_site == true', 'keep', 'early_stage', false, 'Early-stage project', 'if(item in (zoning case, site plan, plat, permit, incentive or land sale) and name in ( specific site, project, owner or developer)', true, 80, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (1727303050, 1, 's1_gc_selected', 'S1', 'hard_stop', 'derived.gc_selected == true && derived.has_open_phase != true', 'keep', 'stop', true, 'GC selected', 'IF a general contractor has been selected AND no separate open phase or package exists', true, 90, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (2013699457, 1, 's1_direct_federal', 'S1', 'hard_stop', 'project.ownership|anyIn(["Public - Federal"]) && derived.has_private_developer != true', 'keep', 'stop', true, 'Direct federal', 'if(ownership contains Federal)', true, 100, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (989004908, 1, 's1_anchor_only', 'S1', 'hard_stop', 'derived.is_large_anchor == true && derived.has_separate_package != true', 'keep', 'stop', true, 'Anchor only', 'IF the project is a large anchor (stadium, $1B+ data center or plant) AND no named, separate building or package VCC could build exists', true, 110, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (680469693, 1, 's1_no_build_intent', 'S1', 'hard_stop', 'derived.item_type|anyIn(["land sale"]) && derived.build_intent == false && !(derived.land_buyer_identified == true && (derived.project_tier == 1 || derived.project_tier == 2) && derived.distance_miles != null && derived.distance_miles <= settings.distance_band_1)', 'keep', 'stop', true, 'No build intent', 'IF the only event is a completed land purchase with no sign of plans to build AND it does not qualify as a land-sale outreach Lead (P1)', true, 120, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (372770948, 1, 's1_needs_recheck', 'S1', 'hard_stop', 'derived.days_since_confirmed != null && derived.days_since_confirmed > settings.freshness_days', 'keep', 'stop', true, 'Needs re-check', 'IF the project''s facts were last confirmed more than 30 ago', true, 130, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (998549056, 1, 'p1_lead_score_below_min', 'P1', 'score_gate', 'derived.lead_score < settings.min_lead_score', 'keep', 'stop', true, 'Lead Score below minimum', 'if(lead_score<min_lead_score)', true, 140, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (1332207432, 1, 'p1_confidence_below_min', 'P1', 'score_gate', 'derived.confidence_score < settings.min_confidence', 'keep', 'research', true, 'Promising but unproven: confidence below minimum', 'if(lead_score<min_confidence)  [spreadsheet used lead_score; S3: lead score passes, confidence fails -> more research]', true, 150, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)'),
  (1840701497, 1, 'p1_push', 'P1', 'score_gate', 'derived.lead_score >= settings.min_lead_score && derived.confidence_score >= settings.min_confidence', 'keep', 'push', true, 'Qualified', 'if(lead_score>=min_lead_score) and if(lead_score>=min_confidence)  [two spreadsheet rows merged; both bars must pass]', true, 160, 'seed: Rules.xlsx + Lead Business Logic PDF (2026-12-08)')
ON CONFLICT DO NOTHING;
