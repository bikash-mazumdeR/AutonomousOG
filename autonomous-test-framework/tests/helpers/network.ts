'use strict';

/**
 * @fileoverview Read-only request observation for generated tests (capability NETWORK_OBSERVE).
 *
 * A test case can state how many requests an action sends, what they carry and where they go ("exactly one POST",
 * "the body holds the trimmed email", "no request is sent"). Nothing is intercepted, mocked, delayed or answered here:
 * the recorder listens to `page.on('request')` and keeps the requests that match one endpoint. Bodies are parsed so an
 * assertion can read a field; they are never logged or written anywhere, because a sign-in body holds a password.
 */

import { Page, Request } from '@playwright/test';

/**
 * A request shape the page object exposes as a member, rendered from what discovery observed. `pathPattern` is the
 * request path with volatile segments (ids, tokens) replaced by `*`; `host` restricts the match to one gateway and is
 * omitted when the request goes to the application's own origin.
 */
export interface Endpoint {
  method: string;
  pathPattern: string;
  host?: string;
}

/** What a test may read about the requests one endpoint received. */
export interface RequestLog {
  /** Requests recorded so far. */
  count(): number;
  /** Request URLs, in the order they were sent. */
  urls(): string[];
  /** HTTP method of the nth request (0-based). */
  method(n: number): string;
  /** Parsed JSON body of the nth request, the raw text when it is not JSON, or null without a body. */
  body(n: number): unknown;
  /** A request header of the nth request, or null when absent. */
  header(n: number, name: string): string | null;
  /** Stops recording. */
  stop(): void;
}

/** One `*` in a path pattern matches exactly one path segment. */
function pathMatcher(pathPattern: string): RegExp {
  const escaped = pathPattern.split('*').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^/]+');
  return new RegExp(`^${escaped}/?$`);
}

function matches(request: Request, endpoint: Endpoint, pattern: RegExp): boolean {
  let url: URL;
  try {
    url = new URL(request.url());
  } catch {
    return false;
  }
  if (endpoint.method && request.method().toUpperCase() !== endpoint.method.toUpperCase()) return false;
  if (endpoint.host && url.host.toLowerCase() !== endpoint.host.toLowerCase()) return false;
  return pattern.test(url.pathname);
}

function parseBody(request: Request): unknown {
  const raw = request.postData();
  if (raw === null || raw === undefined) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

/**
 * Starts recording the requests the page sends to one endpoint. Call it before the action that sends them.
 * @param {Page} page - Page whose requests are observed
 * @param {Endpoint} endpoint - The endpoint member of the page object
 * @returns {RequestLog}
 */
export function recordRequests(page: Page, endpoint: Endpoint): RequestLog {
  const pattern = pathMatcher(endpoint.pathPattern);
  const recorded: Request[] = [];
  const listener = (request: Request) => {
    if (matches(request, endpoint, pattern)) recorded.push(request);
  };
  page.on('request', listener);
  const at = (n: number): Request => {
    const request = recorded[n];
    if (!request) throw new Error(`Request ${n} was not recorded for ${endpoint.method} ${endpoint.pathPattern} (${recorded.length} recorded).`);
    return request;
  };
  return {
    count: () => recorded.length,
    urls: () => recorded.map((request) => request.url()),
    method: (n) => at(n).method(),
    body: (n) => parseBody(at(n)),
    header: (n, name) => at(n).headers()[name.toLowerCase()] ?? null,
    stop: () => page.off('request', listener),
  };
}
