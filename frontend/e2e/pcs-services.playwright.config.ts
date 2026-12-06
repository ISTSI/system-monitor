import { defineConfig } from '@playwright/test';
import { resolve } from 'node:path';
process.env.PLAYWRIGHT_BROWSERS_PATH ??= resolve('../.cache/playwright');
export default defineConfig({
  testDir: '.', testMatch: 'pcs-services.spec.ts', globalSetup: './topology_overflow.setup.ts', workers: 1,
  use: { baseURL: 'http://127.0.0.1:5194', browserName: 'chromium', viewport: { width: 1280, height: 720 } },
});
