# batch-read-payload

Batch job that calls ConstructConnect `POST /ProjectLeads`, pages through the results and stores each page's response in the PostgreSQL `payload` table.

## Profiles

`APP_PROFILE` is required and decides what the app talks to:

| Profile | ConstructConnect API | Database | Secrets |
|---|---|---|---|
| `local` | mock (`npm run mock-api`), must be localhost | in-memory (pg-mem) | none |
| `dev` | real, localhost is rejected | real PostgreSQL (`DATABASE_URL`) | `CC_API_KEY`, `DATABASE_URL` |
| `prod` | real, localhost is rejected | real PostgreSQL (`DATABASE_URL`) | `CC_API_KEY`, `DATABASE_URL` |

The same rules apply on your machine and in Azure. pg-mem is a dev dependency, so the production image cannot run `local`.

## Run on your machine

```sh
npm install

# local: mock API + in-memory DB
npm run mock-api          # terminal 1
npm run local             # terminal 2 (reads .env.local if present)

# dev / prod: real API + real DB
cp .env.dev.example .env.dev     # fill in CC_API_KEY and DATABASE_URL
npm run dev
cp .env.prod.example .env.prod
npm run prod
```

`.env.local`, `.env.dev` and `.env.prod` are gitignored. Only the `*.example` templates are committed. In Azure there are no env files: set `APP_PROFILE`, `CC_API_KEY` and `DATABASE_URL` on the Container Apps Job, with the secrets in Key Vault.

The first log line of every run shows the profile, the API base URL and the database type. The API key and DB password are never logged.

## Scheduling and manual runs

The app runs one batch and exits (exit code 0 = success, 1 = failure). It has no scheduler or server of its own.

In Azure it runs as a **Container Apps Job**:
- Scheduled: trigger type `Schedule` with a cron expression, e.g. `0 2 * * *` (daily 02:00 UTC) or `0 2 * * 1` (Mondays).
- Manual: `az containerapp job start -n <job> -g <resource-group>` or "Run now" in the portal.

On your machine, `npm run local`, `npm run dev` or `npm run prod` is a manual run.

## Mock API

`npm run mock-api` serves `POST /ProjectLeads` and `POST /ProjectLeads/ByIds` with every `CcpiProject` field from the V2 spec, including `$expand` sections, filters, paging and validation errors (400/401). Every 10th project has null/empty fields. Env: `MOCK_PORT` (4010), `MOCK_TOTAL` (60), `MOCK_FAIL_RATE` (0-1, random 503s).

## Configuration (env)

| Variable | Default | Notes |
|---|---|---|
| `CC_API_KEY` | required for dev/prod | sent as `x-api-key` query parameter |
| `CC_BASE_URL` | real API for dev/prod, mock for local | |
| `CC_PAGE_SIZE` / `CC_MAX_PAGES` | 25 / 100 | |
| `CC_UPDATED_AFTER` | | `YYYY-MM-DD` |
| `CC_EXPAND` | | comma list, e.g. `projectRoles,projectDocuments` |
| `CC_FILTERS` | | JSON for the `filters` object |
| `CC_MAX_RETRIES` / `CC_TIMEOUT_MS` | 3 / 30000 | retries on 429/5xx/network, exponential backoff |
| `APP_PROFILE` | required | `local`, `dev` or `prod` |
| `DATABASE_URL` | | required for `dev`/`prod`, ignored for `local` |
| `DB_SSL` | `true` for dev/prod | set `false` only for a local PostgreSQL without TLS |
| `LOG_LEVEL` | `debug` (local, dev), `info` (prod) | |

## Database

The app uses TypeORM. The entity is `src/entities/payload.ts`. The table is defined in `db/schema.sql`, and TypeORM never creates or changes tables (`synchronize` is off).

- **local:** `db/schema.sql` is applied to the in-memory database automatically at startup.
- **dev / prod:** run it yourself once, and again after any schema change. It is safe to re-run:
  ```sh
  psql "$DATABASE_URL" -f db/schema.sql
  ```
  If the table is missing, the app stops at startup with a message telling you to run it.

When you change the table, update `db/schema.sql` and `src/entities/payload.ts` together.

Table `payload`: `id` (random int, PK), `payload` (jsonb, one API page), `source` (`cc`), `status` (`Created`/`Processed`), `creation_date`, `lastupdate_date`, `batch_start_time`, `batch_end_time` (null until the batch finishes). With `LOG_LEVEL=debug`, every SQL statement is logged with its parameter count (not the values).

## Scripts

`npm run build | typecheck | lint | test | start`. Container: `docker build -t batch-read-payload .`
