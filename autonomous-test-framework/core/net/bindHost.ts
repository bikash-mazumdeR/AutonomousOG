'use strict';

/**
 * @fileoverview The network interface the framework's servers listen on. None of them authenticates a caller, and
 * between them they can start agents, approve gates and write test code, so by default they answer this machine only.
 */

/** Set to 0.0.0.0 (inside a container, say) to accept connections from other machines. */
export const BIND_HOST_ENV = 'ARIA_BIND_HOST';
export const LOOPBACK_HOST = '127.0.0.1';

/**
 * The host to pass to `listen()`: ARIA_BIND_HOST when set, else the loopback interface.
 * @returns {string}
 */
export function bindHost(): string {
  return (process.env[BIND_HOST_ENV] || '').trim() || LOOPBACK_HOST;
}
