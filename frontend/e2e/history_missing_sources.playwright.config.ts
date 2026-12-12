import { defineConfig } from '@playwright/test';
import { resolve } from 'node:path';
process.env.PLAYWRIGHT_BROWSERS_PATH ??= resolve('../.cache/playwright');
export default defineConfig({
  testDir: '.', testMatch: 'history_missing_sources.spec.ts', globalSetup: './topology_overflow.setup.ts',
  workers: 1, retries: 0, timeout: 30000, expect: { timeout: 5000 },
  outputDir: '../test-results/history-missing-sources', reporter: [['list']],
  use: { baseURL: 'http://127.0.0.1:5194', browserName: 'chromium', viewport: { width: 1280, height: 900 }, trace: 'off', video: 'off' },
});
