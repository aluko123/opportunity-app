# Open questions

Things that are unclear, or that need a decision or data from VCC, found while building the public-source flow. None of them stops a run.

## Rules and scoring

1. **Building-use names have no tier.** Claude writes `categories[].Name` as free text (Warehouse, Hotel, Hospital, ...). `project_type_mapping` maps those names to a Pipedrive sub-sector (and so a tier), and it only has rows for the mock category names. Until VCC provides the list (and approves the sector pairing in the PDF), every public project has an unknown tier (8 of 25 points) and scores about 30-37 of 100 against a push minimum of 75. The skill file could also tell Claude to choose from a closed list of building-use names.
2. **No client list.** `client_relationship` is `none` for every real project (0 of 20 points), and the F3 "below minimum size" rule cannot spare a small job of an existing client.
3. **The pre-Claude filter and the rules overlap.** The filter reads the same settings as the rules (`excluded_work_types`, `excluded_project_statuses`, `min_construction_value`, enabled states) plus a new setting, `prefilter_excluded_patterns` (regular expressions for permit wording, ported from the prototype). The skill file does not hold exclusions. Confirm with the team writing the skill file.
4. **Texas is not enabled.** `territory_state` has TX as `public` with `enabled = false`, so the Dallas, Fort Worth and Texas Governor sources do not run. Enable the row to run them.

## Sources

5. **Legistar (Nashville, Kansas City) returns HTTP 403** from the dev network, so those two sources ship disabled. There is no Legistar collector yet.
6. **GlobeNewswire** (HTTP 403) and **Arkansas EDC** (page rendered by JavaScript) are disabled for the reasons in `public_source.disabled_reason`.
7. **Kansas City permits** had no rows in the last 10 days when checked (the data is stale). The local fixture for it is synthetic.
8. **Source types by state.** `public_source_type` was filled from the PDF table. The Texas TDLR TABS row has no source-type label in the PDF; its name is inferred. "Industrial development board, TIF, TIRZ and tax-abatement agendas" is not tied to one state and is stored as `US`.
9. **Quality rank (merge rule M6).** `public_source.quality` was chosen by source kind: permits, filings and public-owner boards are `record`; news pages and press wires are `news`. Confirm.

## Data model

10. **A public lead has no ccpi_project_id**, so it is identified by `dedupe_key` (standardized address + cleaned title). A news item without a street has an empty address part and is identified by its title alone (as in the prototype); two different projects with the same title and no address would be treated as one.
11. **Matching a public lead to ConstructConnect later** uses the same key. A permit title and a ConstructConnect title are usually different, so most takeovers will not match; only the same address and title do.
12. **`db/migrations/001_lead_push_columns.sql`** was mentioned in `db/schema.sql` but missing; it is now in the repository (nearest_office and the Pipedrive push columns), rebuilt from `schema.sql`.
13. **`stateAbbr` as an array.** The ProjectLeads v2 customer guide says an array is accepted ("send an array to search several states in one call"); the OpenAPI file says `string`. The batch sends an array. If the real API rejects it, the call fails with HTTP 400 and the message.

14. **Hash skip and rule changes.** A project whose hash matches `lead.source_hashes` is not re-evaluated, so editing a rule does not re-score unchanged leads. Clear `source_hashes` (set it to NULL) to force a re-run.
15. **Agent sources (hybrid).** The three page-check sources now use the agent (`kind = 'agent'`, migration 004). Structured APIs stay on code. The agent's `look_for` texts were written from the old keyword lists; review them with the business. The skill file's `## kind: agent` section is a placeholder like the rest of the file.
## Not built yet

- Legistar collector (the API answers 403 to a non-browser User-Agent; needs access from Granicus), email and Teams alerts, Key Vault secrets, the Application Insights exporter, Bicep, `/healthz` and `/readyz` (a Container Apps Job has no ingress), prettier.
- Rechecks of stored projects (M5), similar-to-wins learning (L4), client matching (M3), office geocoding.
