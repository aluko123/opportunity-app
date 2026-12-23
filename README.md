# opportunity-app

VCC Opportunity Application.

## Components

```
opportunity-app/
├── package.json              # npm workspaces: links the packages below
├── db/schema.sql             # payload + lead tables, shared by all components
├── shared/                   # logger, profile/DB config, TypeORM entities, lead message contract, in-memory queue
├── rules-engine/             # runs the qualification and scoring rules (db/rules_data.sql) and returns the decision + audit trail
├── batch-read-payload/       # Container Apps Job: ConstructConnect + public sources (mapped by Claude) -> payload -> sbq-project-leads
├── process-lead-function/    # Function App func-oie-process-lead-<env>, function processLead: queue message -> rules -> lead (create or update) + audit
├── local-runner/             # local only: mock API, and batch -> in-memory queue -> processLead in one process
└── infra/                    # later: Service Bus namespace sbns-oie-<env>, queue sbq-project-leads, etc.
```

Flow in Azure:

```
batch-read-payload --(one message per project)--> sbns-oie-<env> / sbq-project-leads --(trigger)--> processLead --> lead table
        |                                                                                                  |
        +------------------------------------------ PostgreSQL (payload, lead) ----------------------------+
```

## Sources, identity and updates

`territory_state` decides what is read per state: `cc` ConstructConnect, `public` the public sources, `cc,public` both (ConstructConnect first); states that are not enabled are not called. ConstructConnect is asked once for all its enabled states; public sources run per state. Details: `batch-read-payload/README.md`.

A lead is identified by its source (`lead.source`, `cc` or `public`):

| Source | Identity |
|---|---|
| ConstructConnect | `ccpi_project_id` |
| public | `dedupe_key` = standardized address + cleaned title; `public_lead_id` = first 16 hex characters of its SHA-1 (for example `767a8f0b8c865f96`), which cannot clash with a ccpi id |

A project that already has a lead updates it, field by field (merge rule M6): a blank incoming value never erases a stored one; ConstructConnect always wins; a public value fills a blank, or replaces a public value of lower or equal rank; a public value that disagrees with a ConstructConnect value is kept as an alternate and flagged. Every write is logged in `lead_field_change` (old value, new value, source, date), and when something changed the rules run again (`rule_evaluation.trigger = 'recheck'`). A public lead that ConstructConnect later has is taken over (`ccpi_project_id` set, `source` becomes `cc`). A lead in a final status (`Converted`, `Won`, `Lost`, `Rejected`, `Ignored`) is never updated.

A rule uses the territory row that matches the item's own source: a payload from a public source is judged by the `public` (or `cc,public`) rows, one from ConstructConnect by the `cc` (or `cc,public`) rows.

### Skipping unchanged projects

`lead.source_hashes` holds a SHA-256 of the last project each source delivered (`{"cc": "...", "public": "..."}`, key order ignored). The publish step skips a project whose hash equals the stored one, and `processLead` checks it again before doing any work. A changed or never-hashed project goes through the normal field-by-field merge, and its hash is stored. Final-status leads are still skipped first. Changing a rule does not re-score a lead whose project did not change.

## Profiles

`APP_PROFILE` is required and decides what each component talks to. The same rules apply on your machine and in Azure.

| Profile | ConstructConnect API | Database | Queue |
|---|---|---|---|
| `local` | mock (`npm run mock-api`), must be localhost | in-memory (pg-mem), or your localhost PostgreSQL with `npm run local:pg` | in-memory; `processLead` runs in the same process (local-runner) |
| `dev` | real; localhost is rejected | PostgreSQL (`DATABASE_URL`) | Service Bus `sbq-project-leads` in `sbns-oie-dev` |
| `prod` | real; localhost is rejected | PostgreSQL (`DATABASE_URL`) | Service Bus `sbq-project-leads` in `sbns-oie-prod` |

`local` never connects to Azure. pg-mem is a dev dependency, so production images cannot run `local`.

## Commands (run from opportunity-app)

```sh
npm install               # installs and links every package

npm run mock-api          # terminal 1: mock ConstructConnect API on :4010
npm run local             # terminal 2: full flow locally, in-memory DB, see local-runner/README.md
npm run local:pg          # same, but stores data in your local PostgreSQL (LOCAL_DATABASE_URL)

npm run typecheck         # all packages
npm run lint
npm test
npm run build             # shared first, then the others
```

dev / prod runs of the batch from your machine: see `batch-read-payload/README.md`.

## Database

All components use TypeORM with the entities in `shared/src/entities/` (`payload.ts`, `lead.ts`). The tables are defined in `db/schema.sql`. TypeORM never creates or changes tables (`synchronize` is off).

- **local (in-memory):** `db/schema.sql` is applied to the in-memory database automatically.
- **local (your PostgreSQL):** `npm run local:pg`. Set `LOCAL_DATABASE_URL` in `local-runner/.env.local` (host must be localhost, TLS off unless `DB_SSL=true`), then apply the schema once: `psql "$LOCAL_DATABASE_URL" -f db/schema.sql` (and `db/rules_data.sql`). Data persists between runs.
- **dev / prod:** run it yourself once, and again after any schema change:
  ```sh
  psql "$DATABASE_URL" -f db/schema.sql
  ```
  If a table is missing, the batch and the Function stop at startup with a message telling you to run it.

When you change a table, update `db/schema.sql` and its entity together.

- `payload`: `id` (random int, PK), `payload` (jsonb, one API page), `source` (`cc`), `status` (`Created`, `Publishing`, `Published`, `Failed`, `PartiallyFailed`), `creation_date`, `lastupdate_date`, `batch_start_time`, `batch_end_time`.
- `lead`: one row per project, unique on `ccpi_project_id`, `status` `New`, `payload_id` references `payload.id`. `rule_decision_id`, `priority` and `project_desc` are not set yet.

Rules engine configuration (read by `processLead` through `rules-engine`):

- Tables: `territory_state`, `office_location`, `public_source_type`, `rule_setting`, `project_type_tier`, `market_sector_tier`, `project_type_mapping`, `calculated_field`, `scoring_factor`, `scoring_rule`, `qualification_rule`. See the comments in `db/schema.sql`.
- Data: `db/rules_data.sql` (from Rules.xlsx and the Lead Business Logic PDF) and `db/public_sources_data.sql` (public source types by state, and the sources). Run them after `schema.sql`: `psql "$DATABASE_URL" -f db/rules_data.sql -f db/public_sources_data.sql`. They are safe to re-run. The in-memory database loads all three automatically.
- An existing database needs `db/migrations/001_lead_push_columns.sql`, `db/migrations/002_public_sources_and_lead_identity.sql` `db/migrations/003_lead_source_hashes.sql` and `db/migrations/004_agent_sources.sql` first, then `schema.sql`, `rules_data.sql` and `public_sources_data.sql`, then `005` to `008` in order (all safe to re-run). Fresh databases only need the three files.
- Audit: `rule_evaluation` (one row per evaluation of a project: decision, deciding rule version, scores, the derived values, settings and lookups used) and `rule_evaluation_detail` (one row per rule or calculated field that ran, with its result and inputs). `lead.rule_decision_id` holds the latest evaluation. Rows are never updated; change a rule by adding a new version, since audit rows point at exact rule versions.
- Criteria and formulas are [Jexl](https://github.com/TomFrost/Jexl) expressions over `project` (the ConstructConnect JSON), `derived` (calculated fields), `settings`, `ref` and `scores`.

`IF NOT EXISTS` does not change a table that already exists. If you created `payload` from an older `schema.sql`, drop it or alter its status constraint before re-running.

## Logging

Every component logs JSON with pino. Each line has `app`, `profile`, `class` and `method`. Batch lines also carry the run's `transmissionId`; the batch puts it in every message, and the Function adds it to its log lines, so one run can be followed from the API call to the lead insert. With `LOG_LEVEL=debug`, every SQL statement is logged with its parameter count (not the values). API keys and database passwords are never logged.
