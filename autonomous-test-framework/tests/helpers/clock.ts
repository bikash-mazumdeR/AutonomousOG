'use strict';

/**
 * @fileoverview Time travel for generated tests (capability CLOCK). An expiry window ("the session is valid for 30
 * days", "after 31 days the user is signed out") cannot be waited for, so the page's clock is taken over before the
 * first navigation and moved forward by whole days. Only the browser's notion of time changes; the application and
 * its gateway are never mocked.
 */

import { Page } from '@playwright/test';

/** Milliseconds in a day. */
const DAY_MS = 86400000;

/**
 * Installs a controllable clock on the page. Must run before the page's first navigation, so every script the
 * application loads sees the controlled time from the start.
 * @param {Page} page
 */
export async function installClock(page: Page): Promise<void> {
  await page.clock.install();
}

/**
 * Moves the page's clock forward by a number of days. Follow it with a reload or a navigation: what the application
 * shows for the new time is only observable once it has run again.
 * @param {Page} page - A page whose clock was installed
 * @param {number} days - Whole days to advance, from the test case
 */
export async function travelDays(page: Page, days: number): Promise<void> {
  if (!Number.isFinite(days) || days < 0) throw new Error(`travelDays needs a non-negative number of days, got ${days}.`);
  // Playwright coerces the tick count to a 32-bit integer (about 24.8 days), so longer journeys go one day at a time.
  let remaining = Math.round(days * DAY_MS);
  while (remaining > 0) {
    const step = Math.min(remaining, DAY_MS);
    // eslint-disable-next-line no-await-in-loop -- each step must land before the next one is taken
    await page.clock.fastForward(step);
    remaining -= step;
  }
}
