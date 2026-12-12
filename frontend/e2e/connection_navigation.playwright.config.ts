import { defineConfig } from '@playwright/test';
import { resolve } from 'node:path';

process.env.PLAYWRIGHT_BROWSERS_PATH ??= resolve('../.cache/playwright');

export default defineConfig({
  testDir: '.', testMatch: 'connection_navigation.spec.ts', globalSetup: './topology_overflow.setup.ts',
  workers: 1, retries: 0, timeout: 30000, expect: { timeout: 5000 },
  outputDir: '../test-results/connection-navigation',
  reporter: [['list'], ['json', { outputFile: '../verification/connection-navigation/browser.json' }]],
  use: { baseURL: 'http://127.0.0.1:5194', browserName: 'chromium', viewport: { width: 1280, height: 720 }, trace: 'off', video: 'off', screenshot: 'off' },
});
