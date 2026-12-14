# process-lead-function

Azure Function App `func-oie-process-lead-<env>` with one function, `processLead` (Azure Functions v4, Node.js, TypeScript).

- **Trigger:** Service Bus queue `SERVICE_BUS_QUEUE` (`sbq-project-leads`) in namespace `sbns-oie-<env>`.
- **Work:** checks the message, runs the rules (`rules-engine`), then in one transaction stores the `lead` row with the status of the deciding rule, its `rule_evaluation` and one `rule_evaluation_detail` per rule that ran. A duplicate `ccpi_project_id` is logged and treated as success.
- **Lead status:** action `exclude` → `Stop`; action `keep` → outcome `stop` → `Stop`, `early_stage` → `Early`, `research` → `Research`, `push` → `Send`.
- **Errors:** the function throws, Service Bus redelivers, and after the queue's max delivery count (default 10) the message goes to the dead-letter queue. Resubmitting dead-lettered messages is manual for now.

`src/lead/` (`mapLead`, `processLead`) has no Azure code. local-runner calls it directly; `src/functions/processLead.ts` is the thin Azure wrapper.

## Settings

| Setting | Notes |
|---|---|
| `APP_PROFILE` | `dev` or `prod` (`local` is refused: use local-runner) |
| `DATABASE_URL`, `DB_SSL` | as for the batch |
| `SERVICE_BUS_QUEUE` | `sbq-project-leads` |
| `ServiceBusConnection__fullyQualifiedNamespace` | e.g. `sbns-oie-dev.servicebus.windows.net`. Identity-based connection: managed identity in Azure (needs "Azure Service Bus Data Receiver"), `az login` on your machine |
| `LOG_LEVEL` | `debug` (dev), `info` (prod) |
| `RULES_CACHE_SECONDS` | how long a loaded rule set is reused (default 300) |

## Running

- **local profile:** not run here. `npm run local` in opportunity-app runs `processLead` in-process.
- **dev from your machine** (needs Azure Functions Core Tools and the dev Service Bus): `cp local.settings.json.example local.settings.json`, fill it in, `npm run build && npm start`.

Deploying is set up with the Azure resources later. The package uses the workspace package `@opportunity-app/shared`, so the deployment step must bundle or install it (plain `func azure functionapp publish` does not follow workspace links).

## Scripts

`npm run build | typecheck | lint | test | start`
