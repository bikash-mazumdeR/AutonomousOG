'use strict';

/**
 * @fileoverview A second tab or a fresh browser context for generated tests (capability MULTI_CONTEXT). A new tab
 * shares the session of the page that opened it, so it shows what "another tab" of the same user sees; a fresh
 * context shares nothing, so it is what a second user or a private window sees. The caller closes what it opened.
 */

import { Browser, Page } from '@playwright/test';

/**
 * Opens a new tab in the page's own browser context: same cookies, same storage, same session.
 * @param {Page} page
 * @returns {Promise<Page>} The new tab; close it with `tab.close()`
 */
export async function openNewTab(page: Page): Promise<Page> {
  return page.context().newPage();
}

/**
 * Opens a page in a brand-new browser context that shares nothing with any other page.
 * @param {Browser} browser - The `browser` fixture
 * @returns {Promise<Page>} The page; close its context with `page.context().close()`
 */
export async function openFreshContext(browser: Browser): Promise<Page> {
  const context = await browser.newContext();
  return context.newPage();
}
