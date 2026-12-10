# infra

Placeholder for infrastructure-as-code, added when the Azure services are set up:

- Service Bus namespace `sbns-oie-<env>` and queue `sbq-project-leads` (duplicate detection on, max delivery count 10)
- Function App `func-oie-process-lead-<env>`
- Container Apps Job for `batch-read-payload`
- PostgreSQL, Key Vault, managed identities and role assignments
