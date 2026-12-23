# Public source fixtures (local profile)

Used by `npm run local` instead of the real sites (`PUBLIC_SOURCES_MODE=fixture`, the default for `APP_PROFILE=local`).

| File | Source | Content |
|---|---|---|
| `nashville_building_permits_issued.json` | Nashville permits issued | **Real rows** captured from the open-data service (20 rows: commercial, residential, sign and demolition permits). Contractor names are removed from the rows that are not leads. |
| `nashville_building_permit_applications.json` | Nashville applications | Real rows (8 commercial) |
| `fort_worth_development_permits.json`, `dallas_building_permits.json` | Fort Worth, Dallas | Real rows (Texas is enabled for public sources; Dallas is disabled, see its `disabled_reason`) |
| `kansas_city_permits.json` | Kansas City permits (`w8jz-wjgn`) | **Synthetic** (shaped like the live commercial building rows; valuation and square_feet are 0 there too) |
| `prnewswire_real_estate_rss.xml` | PR Newswire | **Synthetic** feed |
| `missouri_ded_press_room*.html`, `xna_procurements*.html`, `texas_governor_news_page.html` | Agent sources (`kind = agent`) | **Synthetic** pages; `<source>__<last path part>.html` is a page linked from the start page, on the same site |
| `texas_tdlr_tabs.json`, `texas_tdlr_tabs__<project number>.html` | Texas TDLR TABS (`kind = tabs`) | **Synthetic** search answer (served for every county) and detail page |
| SEC EDGAR | | Built in code (`mock/publicFixtures.ts`) for any CIK |

Dates are written as tokens (`@epoch(-3)`, `@iso(-3)`, `@date(-3)`, `@usdate(-3)`, `@rfc822(-3)` = three days before today) and expanded when served, so the rows are always inside the 10-day window.

The real rows are public permit records. Personal names in the contact and owner fields and phone numbers and emails in the descriptions were removed before they were committed.
