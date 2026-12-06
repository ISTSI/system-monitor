import { defineConfig } from '@playwright/test';
import { resolve } from 'node:path';

process.env.PLAYWRIGHT_BROWSERS_PATH ??= resolve('../.cache/playwright');
const built = process.env.INSPECTOR_FULLSCREEN_BUILT === '1';
export default defineConfig({
  testDir: '.', testMatch: 'topology_fullscreen.spec.ts', globalSetup: built ? undefined : './topology_overflow.setup.ts', workers: 1, retries: 0,
  outputDir: '../test-results/topology-fullscreen', reporter: [['list'], ['json', { outputFile: `../verification/topology-fullscreen/${built ? 'built-browser' : 'browser'}.json` }]],
  use: { baseURL: 'http://127.0.0.1:5194', browserName: 'chromium', viewport: { width: 1280, height: 720 } },
});
