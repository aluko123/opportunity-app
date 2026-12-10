// npm run local (from opportunity-app). Start the mock first: npm run mock-api.
import { createLogger } from '@opportunity-app/shared';
import { runLocal } from './runLocal.js';

try {
  process.exitCode = (await runLocal()).exitCode;
} catch (err) {
  createLogger('local-runner').error(
    { err: err instanceof Error ? { message: err.message, stack: err.stack } : err },
    'Local run failed: run aborted, exiting with code 1',
  );
  process.exitCode = 1;
}
