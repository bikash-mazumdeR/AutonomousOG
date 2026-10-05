import { defineConfig, devices } from '@playwright/test';

/**
 * @fileoverview Playwright configuration for the Agent 05 mutation check: runs the specs generated into
 * MUTATION_SPECS_DIR against the local application at MUT_APP_BASE_URL, once, with no retries — a retry could turn a
 * genuine failure on a broken variant into a pass.
 */

export default defineConfig({
  testDir: process.env.MUTATION_SPECS_DIR,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 30000,
  expect: { timeout: 5000 },
  reporter: [['json', { outputFile: process.env.MUTATION_REPORT_FILE }]],
  use: {
    baseURL: process.env.MUT_APP_BASE_URL,
    headless: true,
    actionTimeout: 5000,
    navigationTimeout: 10000,
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
