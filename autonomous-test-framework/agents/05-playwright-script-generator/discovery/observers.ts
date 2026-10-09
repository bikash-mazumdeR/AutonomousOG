'use strict';

/**
 * @fileoverview Read-only observation of what the application does while discovery acts on it: the requests it
 * sends and the storage keys it writes. Shapes only — a request is recorded by method, origin, path pattern and
 * body key names; a storage key by its name and the kind of value it holds. No body value, token, header value or
 * stored value ever leaves the browser. Nothing here intercepts, delays or answers a request.
 */

import { Request } from '@playwright/test';
import { ObservedRequest, ObservedStorageKey, toCamel, toPascal, uniqueName } from './pageMap';

/** Resource types that are application calls; documents, scripts, images and fonts are not. */
const OBSERVED_RESOURCE_TYPES: ReadonlySet<string> = new Set(['xhr', 'fetch']);

/** A path segment that is an id: a number, a UUID, or a long hex / base64url token. */
const VOLATILE_SEGMENT = /^(?:\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,}|[A-Za-z0-9_-]{24,})$/i;

/** Placeholder for a volatile path segment. */
export const PATH_WILDCARD = '*';

/** Member-name suffix of an observed request on the page object. */
const REQUEST_MEMBER_SUFFIX = 'Request';

/** What an action did, for the record of what it triggered. */
export interface ActionContext {
  state: string;
  element?: string;
  op: string;
}

/**
 * The path with every volatile segment replaced by an asterisk: "/users/42/levels" → "/users/{asterisk}/levels".
 * @param {string} pathname
 * @returns {string}
 */
export function pathPattern(pathname: string): string {
  return pathname.split('/').map((segment) => (VOLATILE_SEGMENT.test(segment) ? PATH_WILDCARD : segment)).join('/');
}

/**
 * Page-object member name of an observed request: method plus the fixed path segments, e.g. POST /auth/login →
 * "postAuthLoginRequest", GET /users/me/access/compact → "getUsersMeAccessCompactRequest".
 * @param {string} method
 * @param {string} pattern - From pathPattern
 * @param {Set<string>} taken
 * @returns {string}
 */
export function requestMemberName(method: string, pattern: string, taken: Set<string>): string {
  const words = pattern.split('/').filter((segment) => segment && segment !== PATH_WILDCARD).flatMap((segment) => segment.split(/[^a-zA-Z0-9]+/)).filter(Boolean);
  const base = `${method.toLowerCase()}${toPascal(toCamel(words.length > 0 ? words : ['root']))}${REQUEST_MEMBER_SUFFIX}`;
  return uniqueName(base, taken);
}

/** Top-level keys of a JSON object body; undefined when the body is not a JSON object. */
function bodyKeysOf(request: Request): string[] | undefined {
  const body = request.postData();
  if (!body) return undefined;
  try {
    const parsed = JSON.parse(body);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? Object.keys(parsed).sort() : undefined;
  } catch {
    return undefined;
  }
}

/** Kind of authorization the request carried, never its value. */
function authHeaderKind(request: Request): ObservedRequest['authHeader'] {
  const header = request.headers().authorization || '';
  return /^bearer\s/i.test(header) ? 'bearer' : 'none';
}

/** Identity of an observed request shape. */
export function requestKey(method: string, origin: string, pattern: string): string {
  return `${method} ${origin}${pattern}`;
}

/**
 * Records an application request by shape into the collection, counting repeats of the same shape.
 * @param {Map<string, ObservedRequest>} collection - Keyed by requestKey
 * @param {Request} request
 * @param {ActionContext} triggeredBy - The action in progress when the request started
 * @returns {ObservedRequest | undefined} The record, or undefined when the request is not an application call
 */
export function observeRequest(collection: Map<string, ObservedRequest>, request: Request, triggeredBy: ActionContext): ObservedRequest | undefined {
  if (!OBSERVED_RESOURCE_TYPES.has(request.resourceType())) return undefined;
  let url: URL;
  try {
    url = new URL(request.url());
  } catch {
    return undefined;
  }
  if (!/^https?:$/.test(url.protocol)) return undefined;
  const method = request.method().toUpperCase();
  const pattern = pathPattern(url.pathname);
  const key = requestKey(method, url.origin, pattern);
  const known = collection.get(key);
  if (known) {
    known.count += 1;
    return known;
  }
  const taken = new Set([...collection.values()].map((entry) => entry.name));
  const bodyKeys = bodyKeysOf(request);
  const record: ObservedRequest = {
    id: key,
    name: requestMemberName(method, pattern, taken),
    method,
    origin: url.origin,
    pathPattern: pattern,
    pathSample: url.pathname,
    ...(bodyKeys ? { bodyKeys } : {}),
    authHeader: authHeaderKind(request),
    triggeredBy: { ...triggeredBy },
    count: 1,
  };
  collection.set(key, record);
  return record;
}

/** One storage entry as the browser describes it: the key, the kind of its value and the value's length — never the value. */
export interface StorageEntry {
  key: string;
  area: ObservedStorageKey['area'];
  valueKind: ObservedStorageKey['valueKind'];
  length: number;
}

/**
 * Source of the browser-side function that lists storage entries by key, kind and length. It runs inside the page,
 * so values are classified there and only the classification crosses to the harness.
 */
export const STORAGE_SNAPSHOT_SCRIPT = `() => {
  const kindOf = (value) => {
    if (/^[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$/.test(value)) return 'jwt';
    if (/^\\d{12,14}$/.test(value)) return 'epochMs';
    try { const parsed = JSON.parse(value); if (parsed && typeof parsed === 'object') return 'json'; } catch (e) { /* not json */ }
    return 'string';
  };
  const list = (storage, area) => {
    const entries = [];
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      const value = storage.getItem(key) || '';
      entries.push({ key, area, valueKind: kindOf(value), length: value.length });
    }
    return entries;
  };
  try { return [...list(window.localStorage, 'local'), ...list(window.sessionStorage, 'session')]; } catch (e) { return []; }
}`;

/**
 * Storage entries written or changed between two snapshots.
 * @param {StorageEntry[]} before
 * @param {StorageEntry[]} after
 * @returns {StorageEntry[]}
 */
export function storageDiff(before: StorageEntry[], after: StorageEntry[]): StorageEntry[] {
  const previous = new Map(before.map((entry) => [`${entry.area}:${entry.key}`, entry]));
  return after.filter((entry) => {
    const old = previous.get(`${entry.area}:${entry.key}`);
    return !old || old.valueKind !== entry.valueKind || old.length !== entry.length;
  });
}

/**
 * Records storage keys an action wrote; a key already recorded keeps its first record.
 * @param {Map<string, ObservedStorageKey>} collection - Keyed by "area:key"
 * @param {StorageEntry[]} written - From storageDiff
 * @param {ActionContext} writtenAfter
 */
export function observeStorage(collection: Map<string, ObservedStorageKey>, written: StorageEntry[], writtenAfter: ActionContext): void {
  for (const entry of written) {
    const key = `${entry.area}:${entry.key}`;
    if (collection.has(key)) continue;
    collection.set(key, {
      key: entry.key, area: entry.area, valueKind: entry.valueKind, writtenAfter: { ...writtenAfter },
    });
  }
}

/** DOM attributes a capture may record on an element: what the element declares about itself, never user data. */
export const OBSERVED_ATTRIBUTES: readonly string[] = Object.freeze([
  'type', 'href', 'target', 'autocomplete', 'inputmode', 'placeholder', 'role', 'tabindex', 'alt', 'aria-label', 'disabled', 'checked',
]);
