import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Default environment for node-only tests (api-client, prompt-gate,
    // prompt-notifier). The pet-popover-controls test overrides this per-file
    // via `/** @vitest-environment happy-dom */`.
    environment: 'node',
  },
});
