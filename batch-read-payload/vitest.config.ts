import { defaultServerConditions } from 'vite';
import { defineConfig } from 'vitest/config';

// Resolve workspace packages from their TypeScript source (the "source" export condition).
export default defineConfig({
  ssr: { resolve: { conditions: ['source', ...defaultServerConditions] } },
});
