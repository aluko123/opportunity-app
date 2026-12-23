# Open questions

Things that are unclear, or that need a decision or data from VCC, found while building the public-source flow. None of them stops a run.

## Rules and scoring

1. **Building-use names have no tier.** Claude writes `categories[].Name` as free text (Warehouse, Hotel, Hospital, ...). `project_type_mapping` maps those names to a Pipedrive sub-sector (and so a tier), and it only has rows for the mock category names. Until VCC provides the list (and approves the sector pairing in the PDF), every public project has an unknown tier (8 of 25 points) and scores about 30-37 of 100 against a push minimum of 75. The skill file could also tell Claude to choose from a closed list of building-use names.
2. **No client list.** `client_relationship` is `none` for every real project (0 of 20 points), and the F3 "below minimum size" rule cannot spare a small job of an existing client.
3. **The pre-Claude filter and the rules overlap.** The filter reads the same settings as the rules (`excluded_work_types`, `excluded_project_statuses`, `min_construction_value`, enabled states) plus a new setting, `prefilter_excluded_patterns` (regular expressions for permit wording, ported from the prototype). The skill file does not hold exclusions. Confirm with the team writing the skill file.
4. **Texas is enabled for public sources only** (migration 005, 2026-12-22): Fort Worth permits and Texas Governor news run; ConstructConnect is still not asked for Texas. Dallas permits are disabled: since 2026 the Dallas feed has a value on 143 of 62,960 rows (10-25k a year before), so the size filter cannot run and a 20-record sample was all small remodels (score 22). Re-enable it when a DallasNow export with valuation exists.
4a. **Every public lead is scored as if it came from ConstructConnect.** `best_source_type` has no engine calculation, so it takes its default `"ConstructConnect"` (S3: 25 points) for every public lead: a permit should get "Permit record" (30) and a news item "Business news" (18). It needs a rule for mapping `public_source.quality` / source type to the S3 names (M1/M6), and for a lead with both sources.
4b. **No public lead reaches Send yet.** In the 2026-12-22 live samples (Nashville 55, Fort Worth 25, Dallas 20, Texas Governor 2) every lead was Stop with a score of 22-37, because of 1, 2 and 4a, missing values and (Tennessee) no office within 200 miles.

## Sources

5. **Legistar (Nashville, Kansas City) returns HTTP 403** from the dev network, so those two sources ship disabled. There is no Legistar collector yet.
6. **GlobeNewswire** (HTTP 403) and **Arkansas EDC** (page rendered by JavaScript) are disabled for the reasons in `public_source.disabled_reason`. Arkansas EDC has no RSS or sitemap, and its `/api/news` endpoint (used by the page's script) returns an empty body to a non-browser client. Candidate replacement: the Arkansas Governor press-release feed `https://governor.arkansas.gov/news_post/feed/` (RSS, allowed by robots.txt, carries the economic-development announcements); it needs keyword filtering, since most posts are proclamations.
7. **Kansas City permits** moved from `ntw8-aacc` (no updates since 2025-05-09) to "City Issued Permits" (`w8jz-wjgn`, updated daily; migration 008). Only `CPPU - Building (Commercial)` rows are read, without "Grading Only" work and without Voided-City, Cancelled or Closed permits (filtered at the source). KCMO publishes `valuation` and `square_feet` as 0 for every commercial building permit, so these records never have a value or size: the rules see them as "Unknown value" and they go to research, not push. Live check (2026-12-23): 36 rows for 2026-12-09 to 2026-12-23, 34 with a project name. Confirm that Closed (finished) permits should be left out, and whether "Site Improvement" and "Change of Occupancy" work are wanted. The local fixture is synthetic.
8. **Source types by state.** `public_source_type` was filled from the PDF table. The Texas TDLR TABS row has no source-type label in the PDF; its name is inferred. "Industrial development board, TIF, TIRZ and tax-abatement agendas" is not tied to one state and is stored as `US`.
9. **Quality rank (merge rule M6).** `public_source.quality` was chosen by source kind: permits, filings and public-owner boards are `record`; news pages and press wires are `news`. Confirm.

## Data model

10. **A public lead has no ccpi_project_id**, so it is identified by `dedupe_key` (standardized address + cleaned title). A news item without a street has an empty address part and is identified by its title alone (as in the prototype); two different projects with the same title and no address would be treated as one.
11. **Matching a public lead to ConstructConnect later** uses the same key. A permit title and a ConstructConnect title are usually different, so most takeovers will not match; only the same address and title do.
12. **`db/migrations/001_lead_push_columns.sql`** was mentioned in `db/schema.sql` but missing; it is now in the repository (nearest_office and the Pipedrive push columns), rebuilt from `schema.sql`.
13. **`stateAbbr` as an array.** The ProjectLeads v2 customer guide says an array is accepted ("send an array to search several states in one call"); the OpenAPI file says `string`. The batch sends an array. If the real API rejects it, the call fails with HTTP 400 and the message.

14. **Hash skip and rule changes.** A project whose hash matches `lead.source_hashes` is not re-evaluated, so editing a rule does not re-score unchanged leads. Clear `source_hashes` (set it to NULL) to force a re-run.
15. **Agent sources (hybrid).** The three page-check sources now use the agent (`kind = 'agent'`, migration 004). Structured APIs stay on code. The agent's `look_for` texts were written from the old keyword lists; review them with the business. The skill file's `## kind: agent` section is a placeholder like the rest of the file.
16. **Nashville permit applications have no cost.** The application layer fills `Const_Cost` only at issue: all 50 records that passed the pre-filter on 2026-12-22 had none, so the size filter never applies and Claude maps food trucks, "use only" permits, trailers and demolitions (50 records, 90k tokens, all Stop). Options: keep only `Building Commercial - New` / `Addition` types for this source, or exclude demolition, "use and occupancy", food truck and trailer wording. `Building Residential New Storm Damage` also passes, because the residential pattern expects a dash.
17. **Fort Worth noise.** "Design Review / HCLC" (historic-commission reviews: siding, windows, signs) was 7 of 25 eligible records, and accessory permits carry the parent project's value (a "$14.9M" dumpster enclosure). Exclude HCLC and consider skipping accessory structures.
18. **SEC EDGAR items have no content.** An item is only "<company> 8-K filed <date>" plus item codes; the filing text is not read, so Claude cannot find a project in it.
19. **Agent date window.** MO DED and XNA returned nothing on 2026-12-22 because their construction items were older than 10 days (Dec 8, Nov 18, Nov 6), which is correct. A procurement notice stays relevant until its due date, so XNA may need "open notices" instead of "published in the window". The Texas Governor agent found 2 items in one run and 1 in another: its recall varies between runs.

## Not built yet

- Legistar collector (the API answers 403 to a non-browser User-Agent; needs access from Granicus), email and Teams alerts, Key Vault secrets, the Application Insights exporter, Bicep, `/healthz` and `/readyz` (a Container Apps Job has no ingress), prettier.
- Rechecks of stored projects (M5), similar-to-wins learning (L4), client matching (M3), office geocoding.
