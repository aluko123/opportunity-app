-- Kansas City permits move from ntw8-aacc (no updates since 2025-05-09) to "City Issued Permits" (w8jz-wjgn, updated daily).
--   Only commercial building permits are read ("CPPU - Building (Commercial)"), without grading-only work and without voided,
--   cancelled or closed permits; the filter runs at the source (config.where, SoQL).
--   KCMO publishes valuation and square_feet as 0, so they are not read: the records have no value or size.
--   The title is the project name (the work class when there is none); the city, state and ZIP come from main_address_line2.
--   The Jackson County parcel lookup is kept.
-- Fresh databases do not need it: db/public_sources_data.sql has the same settings. Safe to re-run.
-- To go back: restore the url and config from 006 (url https://data.kcmo.org/resource/ntw8-aacc.json).
UPDATE public_source
   SET url = 'https://data.kcmo.org/resource/w8jz-wjgn.json',
       config = '{"date_field": "application_date", "where": "permit_type = ''CPPU - Building (Commercial)'' AND work_class != ''Grading Only'' AND permit_status NOT IN (''Voided-City'', ''Cancelled'', ''Closed'')", "fields": {"id": "permit_number", "title": ["project", "work_class"], "description": "work_class", "date": "application_date", "permit_type": ["permit_type", "work_class"], "status": "permit_status", "address": {"street": "main_address_line1", "city_state_zip": "main_address_line2"}, "parcel": "main_parcel_number"}, "default_state": "MO", "default_city": "Kansas City", "parcel_lookup": {"name": "Jackson County parcels", "url": "https://jcgis.jacksongov.org/arcgis/rest/services/ParcelViewer/ParcelsAscendRelate/FeatureServer/2/query", "match": "address", "address_field": "situs_address", "parcel_field": "parcel_number", "owner_field": "owner_info", "land_use_field": "landuse_cd_descr"}}'::jsonb
 WHERE name = 'kansas_city_permits';
