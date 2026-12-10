# @opportunity-app/shared

Code used by more than one component. No component-specific logic.

- `config.ts`: `APP_PROFILE` parsing and database settings (`loadDbConfig`)
- `db.ts`: TypeORM `DataSource` (in-memory pg-mem with `db/schema.sql` applied for `local`, PostgreSQL otherwise)
- `entities/`: `payload` and `lead` tables
- `logger.ts`: pino logger, `transmissionId`, `methodLogger`
- `messaging/publisher.ts`: lead message contract (`LeadMessage`, `MessageId` format, `parseLeadMessage`, `LEAD_QUEUE_NAME`)
- `messaging/inMemoryQueue.ts`: local stand-in for the queue (retries, dead-letter list); refused outside `local`
- `types.ts`: ConstructConnect response types

Other packages import it as `@opportunity-app/shared`. During typecheck, tests and `tsx` runs it resolves to `src/` (the `source` export condition); built packages use `dist/`.
