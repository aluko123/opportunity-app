// npm run local (from opportunity-app). Start the mock first: npm run mock-api.
//   npm run local -- --only nashville_building_permits_issued   one public source
//   npm run local -- --state TN                                  one state
//   npm run local -- --dump out.json                             write the payloads and leads to a file
import { createLogger } from '@opportunity-app/shared';
import { envFromArgs } from 'batch-read-payload';
import { runLocal } from './runLocal.js';

try {
  const args = process.argv.slice(2);
  const dumpAt = args.indexOf('--dump');
  const dump = dumpAt >= 0 ? args[dumpAt + 1] : undefined;
  if (dumpAt >= 0 && (!dump || dump.startsWith('--'))) throw new Error('--dump needs a file name');
  const rest = dumpAt >= 0 ? [...args.slice(0, dumpAt), ...args.slice(dumpAt + 2)] : args;
  process.exitCode = (await runLocal(envFromArgs(rest), undefined, dump)).exitCode;
} catch (err) {
  createLogger('local-runner').error(
    { err: err instanceof Error ? { message: err.message, stack: err.stack } : err },
    'Local run failed: run aborted, exiting with code 1',
  );
  process.exitCode = 1;
}
