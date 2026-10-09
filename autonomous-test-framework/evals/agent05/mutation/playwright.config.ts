import { defineConfig, devices } from '@playwright/test';

/**
 * @fileoverview Playwright configuration for the Agent 05 mutation check: runs the specs generated into
 * MUTATION_SPECS_DIR once per application variant — one project per variant, each against its own server named in
 * MUTATION_VARIANTS (JSON [{ name, baseURL }]) — with no retries, because a retry could turn a genuine failure on a
 * broken variant into a pass. Tests are independent (each opens its own page), so they run in parallel.
 */

const variants: Array<{ name: string; baseURL: string }> = JSON.parse(process.env.MUTATION_VARIANTS || '[]');

export default defineConfig({
  testDir: process.env.MUTATION_SPECS_DIR,
  fullyParallel: true,
  workers: Number(process.env.MUTATION_WORKERS || 4),
  retries: 0,
  timeout: 30000,
  expect: { timeout: 5000 },
  reporter: [['json', { outputFile: process.env.MUTATION_REPORT_FILE }]],
  use: {
    headless: true,
    actionTimeout: 5000,
    navigationTimeout: 10000,
  },
  projects: variants.map((variant) => ({ name: variant.name, use: { ...devices['Desktop Chrome'], baseURL: variant.baseURL } })),
});
