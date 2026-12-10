# opportunity-app

VCC Opportunity Application.

## Components

```
opportunity-app/
├── package.json              # npm workspaces: links the packages below
├── db/schema.sql             # payload + lead tables, shared by all components
├── shared/                   # logger, profile/DB config, TypeORM entities, lead message contract, in-memory queue
├── batch-read-payload/       # Container Apps Job: reads ConstructConnect, stores payload, validates, publishes to sbq-project-leads
├── process-lead-function/    # Function App func-oie-process-lead-<env>, function processLead: queue message -> lead table
├── local-runner/             # local only: mock API, and batch -> in-memory queue -> processLead in one process
└── infra/                    # later: Service Bus namespace sbns-oie-<env>, queue sbq-project-leads, etc.
```

Flow in Azure:

```
batch-read-payload --(one message per project)--> sbns-oie-<env> / sbq-project-leads --(trigger)--> processLead --> lead table
        |                                                                                                  |
        +------------------------------------------ PostgreSQL (payload, lead) ----------------------------+
```

## Profiles

`APP_PROFILE` is required and decides what each component talks to. The same rules apply on your machine and in Azure.

| Profile | ConstructConnect API | Database | Queue |
|---|---|---|---|
| `local` | mock (`npm run mock-api`), must be localhost | in-memory (pg-mem) | in-memory; `processLead` runs in the same process (local-runner) |
| `dev` | real; localhost is rejected | PostgreSQL (`DATABASE_URL`) | Service Bus `sbq-project-leads` in `sbns-oie-dev` |
| `prod` | real; localhost is rejected | PostgreSQL (`DATABASE_URL`) | Service Bus `sbq-project-leads` in `sbns-oie-prod` |

`local` never connects to Azure. pg-mem is a dev dependency, so production images cannot run `local`.

## Commands (run from opportunity-app)

```sh
npm install               # installs and links every package

npm run mock-api          # terminal 1: mock ConstructConnect API on :4010
npm run local             # terminal 2: full flow locally, see local-runner/README.md

npm run typecheck         # all packages
npm run lint
npm test
npm run build             # shared first, then the others
```

dev / prod runs of the batch from your machine: see `batch-read-payload/README.md`.

## Database

All components use TypeORM with the entities in `shared/src/entities/` (`payload.ts`, `lead.ts`). The tables are defined in `db/schema.sql`. TypeORM never creates or changes tables (`synchronize` is off).

- **local:** `db/schema.sql` is applied to the in-memory database automatically.
- **dev / prod:** run it yourself once, and again after any schema change:
  ```sh
  psql "$DATABASE_URL" -f db/schema.sql
  ```
  If a table is missing, the batch and the Function stop at startup with a message telling you to run it.

When you change a table, update `db/schema.sql` and its entity together.

- `payload`: `id` (random int, PK), `payload` (jsonb, one API page), `source` (`cc`), `status` (`Created`, `Publishing`, `Published`, `Failed`, `PartiallyFailed`), `creation_date`, `lastupdate_date`, `batch_start_time`, `batch_end_time`.
- `lead`: one row per project, unique on `ccpi_project_id`, `status` `New`, `payload_id` references `payload.id`. `rule_decision_id`, `priority` and `project_desc` are not set yet.

`IF NOT EXISTS` does not change a table that already exists. If you created `payload` from an older `schema.sql`, drop it or alter its status constraint before re-running.

## Logging

Every component logs JSON with pino. Each line has `app`, `profile`, `class` and `method`. Batch lines also carry the run's `transmissionId`; the batch puts it in every message, and the Function adds it to its log lines, so one run can be followed from the API call to the lead insert. With `LOG_LEVEL=debug`, every SQL statement is logged with its parameter count (not the values). API keys and database passwords are never logged.
