# batch-read-payload

Container Apps Job. One run:

1. **Read:** pages through ConstructConnect `POST /ProjectLeads` and stores each page in `payload` with status `Created`.
2. **Validate and publish:** for every payload row that is `Created` (or stuck in `Publishing` longer than `PUBLISH_STALE_MINUTES`):
   - claims it with one conditional update to `Publishing`, so two runs cannot publish the same row;
   - for each project in `results`: skips it if it has no `ccpiProjectId` or a lead with that `ccpi_project_id` already exists; otherwise sends a message to `sbq-project-leads` (`MessageId = <payloadId>-<ccpiProjectId>`);
   - sets the status: `Published` if nothing failed (skips and empty `results` count as success), `Failed` if nothing was sent, `PartiallyFailed` otherwise. `lastupdate_date` is updated on every change.

The leads are written by `process-lead-function`. `Failed` and `PartiallyFailed` rows are not retried automatically: set their status back to `Created` to retry; projects that already have a lead are skipped.

Exit code: 0 on success, 1 if the run fails or any payload ends `Failed` or `PartiallyFailed`.

See the root README for profiles, the database and logging.

## Running

- **local:** not run directly. Use `npm run local` in opportunity-app (local-runner supplies the mock API, in-memory DB and in-memory queue). Starting `dist/main.js` with `APP_PROFILE=local` exits with that message.
- **dev / prod from your machine:** real API, real PostgreSQL, real Service Bus.
  ```sh
  cp .env.dev.example .env.dev     # fill in CC_API_KEY, DATABASE_URL, SERVICE_BUS_NAMESPACE
  az login                         # Service Bus auth (DefaultAzureCredential)
  npm run dev                      # or: cp .env.prod.example .env.prod && npm run prod
  ```
- **Azure:** a Container Apps Job with a `Schedule` trigger, e.g. `0 2 * * *` (daily 02:00 UTC) or `0 2 * * 1` (Mondays). Manual run: `az containerapp job start -n <job> -g <resource-group>` or "Run now" in the portal. Set `APP_PROFILE`, `CC_API_KEY`, `DATABASE_URL` and `SERVICE_BUS_NAMESPACE` on the job, secrets in Key Vault. Service Bus auth uses the job's managed identity (needs the "Azure Service Bus Data Sender" role on the queue).

Container image (build from opportunity-app):

```sh
docker build -f batch-read-payload/Dockerfile -t batch-read-payload .
```

## Configuration (env)

| Variable | Default | Notes |
|---|---|---|
| `APP_PROFILE` | required | `local`, `dev` or `prod` |
| `CC_API_KEY` | required for dev/prod | sent as `x-api-key` query parameter |
| `CC_BASE_URL` | real API for dev/prod, mock for local | |
| `CC_PAGE_SIZE` / `CC_MAX_PAGES` | 25 / 100 | |
| `CC_UPDATED_AFTER` | | `YYYY-MM-DD` |
| `CC_EXPAND` | | comma list, e.g. `projectRoles,projectDocuments` |
| `CC_FILTERS` | | JSON for the `filters` object |
| `CC_MAX_RETRIES` / `CC_TIMEOUT_MS` | 3 / 30000 | retries on 429/5xx/network, exponential backoff |
| `DATABASE_URL` | | required for dev/prod, ignored for local |
| `DB_SSL` | `true` for dev/prod | `false` only for a local PostgreSQL without TLS |
| `SERVICE_BUS_NAMESPACE` | | required for dev/prod, e.g. `sbns-oie-dev`; rejected for local |
| `SERVICE_BUS_QUEUE` | `sbq-project-leads` | |
| `PUBLISH_STALE_MINUTES` | 30 | a `Publishing` row older than this can be claimed again |
| `LOG_LEVEL` | `debug` (local, dev), `info` (prod) | |

## Scripts

`npm run build | typecheck | lint | test | start | dev | prod`
