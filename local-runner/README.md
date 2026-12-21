# local-runner

Local only. Runs the whole flow on your machine without Azure:

```
mock API --> batch-read-payload --> in-memory queue --> processLead --> in-memory lead table
```

Everything runs in one process because the in-memory database only exists inside that process.

```sh
# from opportunity-app
npm run mock-api     # terminal 1: mock ConstructConnect API on :4010
npm run local        # terminal 2: one run, then exit
npm run local -- --only nashville_building_permits_issued --state TN --dump out.json
```

The run reads ConstructConnect from the mock. `npm run local` (in-memory) reads the public sources from the fixture files in `mock/public/` (see its README); `npm run local:pg` reads the real public sites, and Claude maps the public records with the key from `.env.local` (`ANTHROPIC_API_KEY`, git-ignored). `LLM_PROVIDER=fake` runs fully offline without Claude. `local:pg` needs `CONTACT_EMAIL` in `.env.local`; `PUBLIC_SOURCES_MODE=fixture` makes it use the fixtures instead.

Optional settings: copy `.env.local.example` to `.env.local`. `LOCAL_MAX_DELIVERY_COUNT` (default 10) sets how often the in-memory queue retries a message before dead-lettering it.

At the end of a run it logs the payload rows, the lead count and any dead-lettered messages. Exit code 1 if a payload is not `Published` or a message was dead-lettered.

## Rules scenarios

Each mock project follows a scenario in `mock/mock-data.ts` (`SCENARIOS`). The scenario sets the ConstructConnect fields that make one rule fire, and `mockFactsFor()` supplies the facts the JSON cannot carry yet (client relationship, AI-extracted facts). local-runner passes those facts to `processLead`; in Azure nothing is passed and the defaults apply. Together the scenarios reach every qualification rule; `test/scenarios.test.ts` checks each one ends with its expected rule and lead status.

`mock/mock-rules-seed.sql` adds approximate office coordinates and a mapping for the mock category names. It is loaded automatically into the in-memory database. It is local-only data.

A run ends with `Lead table and rules audit`: the lead count per status, evaluations and rule rows stored.

## Mock API

`mock/mock-api.ts` serves `POST /ProjectLeads` and `POST /ProjectLeads/ByIds` with every `CcpiProject` field from the V2 spec, including `$expand` sections, filters, paging and 400/401 errors. Every 10th project has null/empty fields. Env: `MOCK_PORT` (4010), `MOCK_TOTAL` (60), `MOCK_FAIL_RATE` (0-1, random 503s).

## Using your local PostgreSQL
`npm run local` uses the in-memory database. `npm run local:pg` uses PostgreSQL on your machine and keeps the data between runs.
```sh
createdb opportunity
psql postgres://postgres:postgres@localhost:5432/opportunity -f db/schema.sql -f db/rules_data.sql -f local-runner/mock/mock-rules-seed.sql
echo 'LOCAL_DATABASE_URL=postgres://postgres:postgres@localhost:5432/opportunity' >> local-runner/.env.local
npm run local:pg
```
`LOCAL_DATABASE_URL` must point at localhost; `DATABASE_URL` is ignored for the `local` profile.
