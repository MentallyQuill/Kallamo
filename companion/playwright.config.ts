import { defineConfig } from '@playwright/test';

const local = 'http://127.0.0.1:4173';
export default defineConfig({
  testDir: './tests/e2e',
  use: { baseURL: process.env.COMPANION_URL || local, serviceWorkers: 'block' },
  webServer: process.env.COMPANION_URL ? undefined : {
    command: 'npm run dev -- --host 127.0.0.1 --port 4173 --strictPort',
    url: local,
    reuseExistingServer: false,
  },
});
