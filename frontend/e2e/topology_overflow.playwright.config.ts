import { defineConfig } from '@playwright/test';
import { resolve } from 'node:path';

process.env.PLAYWRIGHT_BROWSERS_PATH ??= resolve('../.cache/playwright');
export default defineConfig({
  testDir: '.', testMatch: 'topology_overflow.spec.ts', globalSetup: './topology_overflow.setup.ts', workers: 1, retries: 0, timeout: 30000,
  expect: { timeout: 5000 }, outputDir: '../test-results/topology-overflow', reporter: [['list'], ['json', { outputFile: '../verification/topology-overflow/browser.json' }]],
  use: { baseURL: 'http://127.0.0.1:5194', browserName: 'chromium', viewport: { width: 1920, height: 1080 }, trace: 'off', video: 'off', screenshot: 'off' },
});
