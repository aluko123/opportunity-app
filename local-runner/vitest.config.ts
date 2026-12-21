import { defaultServerConditions } from 'vite';
import { defineConfig } from 'vitest/config';

// pg-mem hands a `date` column back shifted by the local time zone; run the tests in UTC so dates compare exactly.
process.env.TZ = 'UTC';

// Resolve workspace packages from their TypeScript source (the "source" export condition).
export default defineConfig({
  // the end-to-end run stores about 75 leads and 6,500 audit rows in the in-memory database
  test: { testTimeout: 60_000 },
  ssr: { resolve: { conditions: ['source', ...defaultServerConditions] } },
});
