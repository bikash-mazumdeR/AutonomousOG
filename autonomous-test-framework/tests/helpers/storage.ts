'use strict';

/**
 * @fileoverview Browser-storage accessors for generated tests (capabilities STORAGE_READ and STORAGE_SEED).
 *
 * Some application state is never rendered in the DOM — how long a remembered session stays valid, for example —
 * so no locator can observe it and no web-first assertion can target it. These helpers expose such a value so an
 * assertion can poll it, without loosening the rule that assertions come from the approved test case: the storage
 * key is always passed in by the test, never inferred here. Values are returned to the test and never logged.
 */

import { Page } from '@playwright/test';

/** Milliseconds in a day. */
const DAY_MS = 86400000;

/** The two web storage areas a test may name. */
export type StorageArea = 'local' | 'session';

const AREAS: readonly StorageArea[] = ['local', 'session'];

function storageOf(area: StorageArea): 'localStorage' | 'sessionStorage' {
  if (!AREAS.includes(area)) throw new Error(`Unknown storage area "${area}"; use "local" or "session".`);
  return area === 'session' ? 'sessionStorage' : 'localStorage';
}

/**
 * Value the application stored under a key.
 * @param {Page} page - Page whose origin owns the storage
 * @param {string} key - Storage key stated by the test case
 * @param {StorageArea} [area='local'] - Local or session storage
 * @returns {Promise<string|null>} The stored value, or null when the key is absent
 */
export async function storedValue(page: Page, key: string, area: StorageArea = 'local'): Promise<string | null> {
  return page.evaluate(([name, store]) => (globalThis as any)[store].getItem(name) as string | null, [key, storageOf(area)] as const);
}

/**
 * Whole days from now until the epoch-milliseconds timestamp stored under a key. Rounded, so a value written a
 * moment ago for "30 days" reads as 30 rather than 29.9.
 * @param {Page} page - Page whose origin owns the storage
 * @param {string} key - Storage key stated by the test case
 * @param {StorageArea} [area='local'] - Local or session storage
 * @returns {Promise<number|null>} Days remaining, or null when the key is absent or not a timestamp
 */
export async function storedDaysFromNow(page: Page, key: string, area: StorageArea = 'local'): Promise<number | null> {
  const raw = await storedValue(page, key, area);
  if (raw === null) return null;
  const expiresAt = Number(raw);
  return Number.isFinite(expiresAt) ? Math.round((expiresAt - Date.now()) / DAY_MS) : null;
}

/**
 * The keys present in a storage area, sorted. Lets a test assert that a key is absent ("nothing is stored") or that
 * session storage holds what local storage does not.
 * @param {Page} page - Page whose origin owns the storage
 * @param {StorageArea} [area='local'] - Local or session storage
 * @returns {Promise<string[]>}
 */
export async function storageKeys(page: Page, area: StorageArea = 'local'): Promise<string[]> {
  return page.evaluate((store) => {
    const storage = (globalThis as any)[store];
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i += 1) keys.push(storage.key(i) as string);
    return keys.sort();
  }, storageOf(area));
}

/**
 * Plants a value under a key, for a precondition the application cannot be driven into through its UI (an expired
 * remembered session, a flag set on an earlier visit). The page must already be on the application's origin.
 * @param {Page} page - Page whose origin owns the storage
 * @param {StorageArea} area - Local or session storage
 * @param {string} key - Storage key stated by the test case and declared in the AUT profile
 * @param {string} value - The value to store, from the test case or its data bindings
 */
export async function seedStorage(page: Page, area: StorageArea, key: string, value: string): Promise<void> {
  await page.evaluate(([store, name, stored]) => { (globalThis as any)[store].setItem(name, stored); }, [storageOf(area), key, String(value)] as const);
}
