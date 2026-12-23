-- Texas TDLR TABS registrations (approved source list): every Texas project estimated at $50,000 or more registers there with
-- owner, scope, cost and dates. Collected by kind 'tabs' (batch-read-payload/src/public/collectors/tabs.ts): the project search's
-- JSON endpoint per county, then the public detail page of each project at or above the size minimum.
-- Fresh databases do not need it: db/schema.sql and db/public_sources_data.sql already have it. Safe to re-run.
-- To go back: UPDATE public_source SET enabled = false WHERE name = 'texas_tdlr_tabs';
ALTER TABLE public_source DROP CONSTRAINT IF EXISTS public_source_kind_check;
ALTER TABLE public_source ADD CONSTRAINT public_source_kind_check CHECK (kind IN ('arcgis', 'socrata', 'legistar', 'edgar', 'rss', 'page_check', 'agent', 'tabs'));
UPDATE public_source_type SET enabled = true WHERE source_type = 'Texas TDLR TABS registrations' AND state_code = 'TX';
INSERT INTO public_source (id, name, source_type, state_code, area, kind, method, url, quality, config, enabled, disabled_reason) VALUES
  (1630771385, 'texas_tdlr_tabs', 'Texas TDLR TABS registrations', 'TX', 'Dallas-Fort Worth and Houston', 'tabs', 'api', 'https://www.tdlr.texas.gov/TABS/Search/SearchProjects', 'record', '{"counties": {"Dallas": 2057, "Tarrant": 2220, "Collin": 2043, "Denton": 2061, "Harris": 2101, "Fort Bend": 2079, "Montgomery": 2167}, "data_version": 900001, "detail_min_cost": 2000000, "detail_url": "https://www.tdlr.texas.gov/TABS/Search/Project/", "default_state": "TX"}'::jsonb, true, NULL)
ON CONFLICT DO NOTHING;
