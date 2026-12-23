# batch-read-payload

Container Apps Job. One run:

1. **Territory.** `territory_state` says where each state is read from: `cc` = ConstructConnect, `public` = public sources, `cc,public` = both, ConstructConnect first. A state that is not enabled is never called.
2. **ConstructConnect.** `POST /ProjectLeads` once for all enabled `cc` states (`"stateAbbr": ["AR","MO","TN"]`), paged; each page is stored in `payload` (source `cc`, status `Created`).
3. **Public sources.** For the enabled `public` states, every enabled source in `public_source` for those states (and the national `US` ones, once):
   collect (last `WINDOW_DAYS` days) → change check (unchanged records are skipped) → pre-filter (area, work type, status, minimum size; same settings as the rules) → **Claude** maps the records to ConstructConnect-shaped project JSON → schema check (one retry on the larger model) → stored in `payload` (source `public`, same `results` shape as a ConstructConnect page).
4. **Validate and publish.** Every `Created` payload row (or stuck in `Publishing` longer than `PUBLISH_STALE_MINUTES`) is claimed with one conditional update. One message per project goes to `sbq-project-leads`, with `MessageId = <payloadId>-<ccpiProjectId>` (ConstructConnect) or `<payloadId>-<publicLeadId>` (public). A lead in a final status (Converted, Won, Lost, Rejected, Ignored) is not sent, and neither is a project whose hash equals `lead.source_hashes` for its source (unchanged since the last run). Status: `Published` if nothing failed, `Failed` if nothing was sent, `PartiallyFailed` otherwise.

`process-lead-function` then creates or updates the lead (ConstructConnect wins, see the root README). Exit code: 0 on success, 1 if the run crashes or a payload ends `Failed` / `PartiallyFailed`. A public source that fails is counted and alerted (two in a row) but does not fail the run.

## Running

| Profile | Command (from opportunity-app) | ConstructConnect | Public sites | Claude | Database |
|---|---|---|---|---|---|
| `local` | `npm run mock-api` + `npm run local` | mock API | fixture files (always) | real, key in `local-runner/.env.local` (`LLM_PROVIDER=fake` = offline) | in-memory |
| `local` + PostgreSQL | `npm run local:pg` | mock API | real sites (`PUBLIC_SOURCES_MODE=fixture` to work offline; needs `CONTACT_EMAIL`) | real | your local PostgreSQL |
| `dev` | `npm run dev -w batch-read-payload` | real | real | real | `DATABASE_URL` |
| `prod` | `npm run prod -w batch-read-payload` | real | real | real | `DATABASE_URL` |

Limit a run: `npm run local -- --only nashville_building_permits_issued --state TN`, and `--dump out.json` to write the in-memory payloads and leads to a file. In dev / prod use the environment: `PUBLIC_ONLY`, `ONLY_STATES`, or the flags `--only` / `--state` on `node dist/main.js`.

## Add a public source

Insert a row in `public_source`. `kind` chooses how it is read: code for structured APIs and feeds (`arcgis`, `socrata`, `edgar`, `rss`, `page_check`), or `agent` for pages with no fixed structure (see the next section):

```sql
INSERT INTO public_source (id, name, source_type, state_code, area, kind, method, url, quality, config, enabled)
VALUES (floor(random()*2000000000)::int + 1, 'memphis_permits', 'Building permits and plan review', 'TN', 'Memphis', 'socrata', 'api',
        'https://data.memphistn.gov/resource/xxxx.json', 'record',
        '{"date_field":"issued_date","default_state":"TN","default_city":"Memphis","fields":{"id":"permit_id","title":"description","value":"valuation","date":"issued_date","permit_type":["permit_type"],"owner_or_contractor":"contractor","address":{"street":"address","zip":"zip"}}}', true);
```

`config` holds what is specific to the source: the field mapping (`fields`; `title` may list columns, the first with a value wins; `address` may be `street` + `city_state_zip` for a "City, ST 12345" column), `date_field`, `where` (Socrata: an extra SoQL filter), keywords, `link_pattern`, `places` and so on (see `db/public_sources_data.sql` for each kind). It runs when its `state_code` is enabled for public sources in `territory_state` (`US` = national, runs when any state is). To stop a source set `enabled = false` and fill `disabled_reason`.

## Agent sources (the hybrid)

Pages with no fixed structure (press rooms, procurement notices) use `kind = 'agent'`: Claude reads the site with tools instead of code written for it. Code lives in `src/public/agent/`.

- Tools: `get_source_config` (the row's settings), `fetch_url` (through `GuardedFetcher`: robots.txt, pause per host, honest User-Agent, 403 fails the source) and `submit_items`.
- Claude may fetch only the start URL and links that appeared on pages it fetched, on the source's host (plus `config.allowed_hosts`). It cannot submit an item it never saw, or one dated before the window. Stored pages are marked "already stored" and are not fetched again.
- The agent returns the same records as a collector, so the change check, pre-filter, mapping (`default` model), validation and storage are unchanged.
- Model: `agent` in `LLM_MODEL_MAP` (default `claude-sonnet-5-5`). Limits per source run: `config.max_pages` (default 10), `config.max_steps` (default 12) and `LLM_MAX_TOKENS_PER_RUN`, shared with the mapping step. Hitting a limit fails the run of the source and keeps what was submitted.
- Measured: about 6,000 to 17,000 input tokens per agent source per run on the live Missouri DED and XNA pages.

Adding one needs only a URL and what to look for:

```sql
INSERT INTO public_source (id, name, source_type, state_code, area, kind, method, url, quality, config, enabled)
VALUES (floor(random()*2000000000)::int + 1, 'memphis_news', 'Economic development and incentives', 'TN', 'Memphis', 'agent', 'agent',
        'https://www.memphistn.gov/news', 'news',
        '{"look_for":"New buildings, expansions, land sales or redevelopment in Memphis. Skip events, awards and staff news.","default_state":"TN","max_pages":10}', true);
```

Run it once (`npm run local:pg -- --only memphis_news`) and check what it kept before relying on it. If results are poor, change `look_for`, not code.

## Swap the skill file

The business rules and mapping notes for Claude live in `skills/public-source-leads/SKILL.md` (a placeholder until the other team delivers theirs). Replace the file, or set `SKILL_PATH`. No code changes. Sections are `## all`, `## kind: <kind>` and `## state: <ST>`; only the sections that fit a source are sent. The SHA-256 of the file is logged at the start of every run (`skillHash`), so each payload can be traced to a rule version. Few-shot examples are the `{ "input", "output" }` files in `config/examples/`. The output schema is generated from `config/project-intelligence-v2-api.yaml` at start (never copied by hand).

## What a public source must follow (the VCC SOW)

Every request goes through `GuardedFetcher`: robots.txt per host (including Crawl-delay; a missing file is allowed, a server error disallows), a pause between requests to a host (default 1 second; EDGAR 0.15), `User-Agent: VCCOpportunityEngine/0.1 (+mailto:<CONTACT_EMAIL>)`, retries with `Retry-After` for 429 and 5xx, a timeout on every request. A 403 fails that source with a clear message; the engine never works around it.

## Check the Claude key

`npm run check:claude` (from opportunity-app) calls each configured model once with a tiny question (about 50 tokens, a fraction of a cent) and prints `PASS` or `FAIL` per model, exit code 1 on a failure. It reads `ANTHROPIC_API_KEY` and `LLM_MODEL_MAP` from `local-runner/.env.local`, `batch-read-payload/.env.dev` or the environment. Use it after changing the key or a model name, and as a smoke test after the Azure setup. The unit tests never call Claude.

## Cost per run

Measured with the fixture data and the small model (`claude-haiku-5-5`): 44 records, 22 sent to Claude in 8 calls, about 37,000 input and 23,000 output tokens, which is a few US cents (list price of the small model about $0.10 per million input and $0.50 per million output tokens; check your Anthropic plan). One validation retry uses the larger model (`claude-sonnet-5-5`). The pre-filter and the change check remove records before Claude, so a day with few new records costs little. `LLM_MAX_TOKENS_PER_RUN` caps one source in one run.

## Configuration (env)

| Variable | Default | Notes |
|---|---|---|
| `APP_PROFILE` | required | `local`, `dev` or `prod` |
| `CC_API_KEY`, `CC_BASE_URL`, `CC_PAGE_SIZE`, `CC_MAX_PAGES`, `CC_UPDATED_AFTER`, `CC_EXPAND`, `CC_FILTERS` | | ConstructConnect; `stateAbbr` in `CC_FILTERS` is ignored (territory decides) |
| `DATABASE_URL`, `DB_SSL` | | dev / prod; local uses the in-memory database (or `LOCAL_DB=postgres` + `LOCAL_DATABASE_URL`) |
| `SERVICE_BUS_NAMESPACE`, `SERVICE_BUS_QUEUE` | `sbq-project-leads` | dev / prod |
| `ANTHROPIC_API_KEY` | | required when `LLM_PROVIDER=anthropic`; never logged (any `sk-ant-` text is removed from every log line) |
| `LLM_PROVIDER` | `anthropic` | `fake` = offline, deterministic (tests) |
| `LLM_MODEL_MAP` | `{"default":"claude-haiku-5-5","escalate":"claude-sonnet-5-5","agent":"claude-sonnet-5-5"}` | model names are config, not code; `default` maps, `escalate` retries a failed batch, `agent` reads agent sources (defaults to `escalate`) |
| `LLM_MAX_TOKENS_PER_RUN` | 300000 | per source and run |
| `LLM_BATCH_SIZE`, `LLM_MAX_OUTPUT_TOKENS` | 8, 16000 | |
| `WINDOW_DAYS` | 10 | days of history asked from each source |
| `CONTACT_EMAIL` | | required for live public runs (User-Agent) |
| `PUBLIC_SOURCES_MODE` | `fixture` with the in-memory database, `live` otherwise | `live` is refused with the in-memory database; `fixture` is refused outside local |
| `PUBLIC_ONLY`, `ONLY_STATES` | | comma lists (same as `--only`, `--state`) |
| `PUBLIC_CONCURRENCY`, `PUBLIC_MIN_INTERVAL_SECONDS`, `PUBLIC_TIMEOUT_MS`, `PUBLIC_MAX_RETRIES` | 2, 1, 30000, 2 | |
| `PUBLIC_LOOKUPS` | `on` for live runs, `off` with fixtures | `on` / `off`: look up missing owners, coordinates and land use in county parcel registers (`config.parcel_lookup` of a source) and the US Census geocoder, after the pre-filter; after mapping, the centre of the city of each project still without coordinates (US Census TIGERweb places, one request per state), stored beside the project in the payload (`cityCentres`) so the distance rule can use it (`src/public/lookup.ts`) |
| `ALERT_AFTER_FAILURES`, `ADMIN_ALERT_TARGET` | 2, `console` | `file:<path>` writes one JSON line per alert |
| `SKILL_PATH`, `API_YAML_PATH`, `EXAMPLES_DIR` | files in this package | |
| `PUBLISH_STALE_MINUTES`, `LOG_LEVEL` | 30, `debug` (`info` in prod) | |

## Container image

Build from opportunity-app: `docker build -f batch-read-payload/Dockerfile -t batch-read-payload .` (not built here: Docker is not installed on this machine). The image contains the config and the skill file, runs as a non-root user, and takes its settings from the environment.

## Scripts

`npm run build | typecheck | lint | test | start | dev | prod`
