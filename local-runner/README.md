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
```

Optional settings: copy `.env.local.example` to `.env.local`. `LOCAL_MAX_DELIVERY_COUNT` (default 10) sets how often the in-memory queue retries a message before dead-lettering it.

At the end of a run it logs the payload rows, the lead count and any dead-lettered messages. Exit code 1 if a payload is not `Published` or a message was dead-lettered.

## Mock API

`mock/mock-api.ts` serves `POST /ProjectLeads` and `POST /ProjectLeads/ByIds` with every `CcpiProject` field from the V2 spec, including `$expand` sections, filters, paging and 400/401 errors. Every 10th project has null/empty fields. Env: `MOCK_PORT` (4010), `MOCK_TOTAL` (60), `MOCK_FAIL_RATE` (0-1, random 503s).
