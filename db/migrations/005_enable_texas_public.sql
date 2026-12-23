-- Enables Texas for public sources only (Fort Worth permits and Texas Governor news). Dallas permits are disabled first:
-- the Dallas feed no longer carries a value (see disabled_reason), so every commercial remodel would go to Claude unsized. ConstructConnect is still not
-- asked for Texas: the row stays 'public', so a ConstructConnect project in Texas is still stopped by f3_state_not_enabled.
-- Fresh databases do not need it: db/rules_data.sql already has the row enabled. Safe to re-run.
-- To go back: UPDATE territory_state SET enabled = false WHERE state_code = 'TX' AND source = 'public';
UPDATE territory_state SET enabled = true WHERE state_code = 'TX' AND source = 'public';
UPDATE public_source SET enabled = false, disabled_reason = 'Since 2026 the feed has almost no value, land use or contractor (143 of 62,960 rows have a value; checked 2026-12-22), so the size filter cannot run and Claude receives about 14 unsized remodels a day. Needs a DallasNow export with valuation before enabling.'
 WHERE name = 'dallas_building_permits' AND enabled;
