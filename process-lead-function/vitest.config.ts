import { defaultServerConditions } from 'vite';
import { defineConfig } from 'vitest/config';

// pg-mem hands a `date` column back shifted by the local time zone; run the tests in UTC so dates compare exactly.
process.env.TZ = 'UTC';

// Resolve workspace packages from their TypeScript source (the "source" export condition).
export default defineConfig({
  ssr: { resolve: { conditions: ['source', ...defaultServerConditions] } },
});
