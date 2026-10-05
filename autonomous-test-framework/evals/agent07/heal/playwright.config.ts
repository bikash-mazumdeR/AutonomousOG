import * as path from 'path';
import { defineConfig, devices } from '@playwright/test';

/**
 * @fileoverview Playwright configuration for the in-run healing check. It mirrors what the Test Runner relies on in
 * the project's own configuration — the JSON report where the runner reads it and the progress reporter that streams
 * failures — against the specs in HEAL_EVAL_SPECS_DIR and the local application at HEAL_EVAL_BASE_URL.
 */

const ROOT = path.resolve(__dirname, '../../..');

export default defineConfig({
  testDir: process.env.HEAL_EVAL_SPECS_DIR,
  fullyParallel: false,
  workers: 1,
  expect: { timeout: 3000 },
  reporter: [
    ['json', { outputFile: path.join(ROOT, 'reports/json/playwright-results.json') }],
    [path.join(ROOT, 'core', 'reporters', 'AriaProgressReporter.ts')],
  ],
  use: {
    baseURL: process.env.HEAL_EVAL_BASE_URL,
    headless: true,
    actionTimeout: 3000,
    navigationTimeout: 10000,
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
