-- Permit sources: more of what the source states, and public registers for what it leaves out.
--   1. Fort Worth: Owner_Full_Name is the owner ("owner"; "owner_or_contractor" is now read as a contact), and the status, square
--      footage, units and building use columns are read (they fill projectStatus, squareFootage, units and help categories).
--   2. Dallas and Kansas City: their contractor columns are contractors (the "GC selected" rule), not owners or contacts.
--   3. Parcel registers (batch-read-payload/src/public/lookup.ts) give the landowner, land use and position of each record; the
--      owner a permit names always wins, and an ambiguous match is left empty.
-- Fresh databases do not need it: db/public_sources_data.sql has the same settings. Safe to re-run.
-- To go back: UPDATE public_source SET config = config - 'parcel_lookup'; or set PUBLIC_LOOKUPS=off to stop the lookups.
UPDATE public_source SET config = config || jsonb_build_object('parcel_lookup', '{"name": "Metro Nashville parcels", "url": "https://services2.arcgis.com/HdTo6HJqh92wn4D8/ArcGIS/rest/services/Parcels_view/FeatureServer/0/query", "match": "parcel_id", "id_field": "STANPAR", "owner_field": "Owner", "land_use_field": "LUDesc", "lat_field": "Lat", "lon_field": "Lon"}'::jsonb)
 WHERE name IN ('nashville_building_permits_issued', 'nashville_building_permit_applications');
UPDATE public_source SET config = jsonb_set(config, '{fields}', '{"id": "Permit_No", "title": "B1_WORK_DESC", "value": "JobValue", "date": "File_Date", "permit_type": ["Permit_Type", "Permit_SubType", "Use_Type"], "owner": "Owner_Full_Name", "status": "Current_Status", "square_feet": "SqFt", "units": "Units", "use": "Specific_Use", "description": "B1_SPECIAL_TEXT", "address": {"street_parts": ["Addr_No", "Direction", "Street_Name", "Street_Suffix"], "zip": "Zip_Code"}}'::jsonb)
                                  || jsonb_build_object('parcel_lookup', '{"name": "Tarrant County parcels", "url": "https://services5.arcgis.com/3ddLCBXe1bRt7mzj/arcgis/rest/services/Parcels_Public_Vview/FeatureServer/0/query", "match": "address", "address_field": "SITUS_ADDR", "parcel_field": "TAXPIN", "owner_field": "OWNER_NAME", "land_use_field": "STATE_USE_CODE", "land_use_codes": {"A": "Single-family residence", "B": "Multifamily residence", "C1": "Vacant lot", "C1C": "Vacant commercial lot", "D1": "Open-space (agricultural) land", "D2": "Improvements on open-space land", "E": "Rural land", "F1": "Commercial real property", "F2": "Industrial real property", "J": "Utility property", "M1": "Mobile home", "O": "Residential inventory", "X": "Exempt property"}, "centroid": true}'::jsonb)
 WHERE name = 'fort_worth_development_permits';
UPDATE public_source SET config = jsonb_set(config #- '{fields,owner_or_contractor}', '{fields,contractor}', '"contractor"')
 WHERE name = 'dallas_building_permits' AND config->'fields' ? 'owner_or_contractor';
UPDATE public_source SET config = jsonb_set(config #- '{fields,owner_or_contractor}', '{fields,contractor}', '"contractorcompanyname"')
                                  || jsonb_build_object('parcel_lookup', '{"name": "Jackson County parcels", "url": "https://jcgis.jacksongov.org/arcgis/rest/services/ParcelViewer/ParcelsAscendRelate/FeatureServer/2/query", "match": "address", "address_field": "situs_address", "parcel_field": "parcel_number", "owner_field": "owner_info", "land_use_field": "landuse_cd_descr"}'::jsonb)
 WHERE name = 'kansas_city_permits';
