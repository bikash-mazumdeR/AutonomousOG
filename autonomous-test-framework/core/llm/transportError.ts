'use strict';

/**
 * @fileoverview A failed request to a model provider, made safe to log. An HTTP client's error carries the request
 * it was for — the authorization header, and for some providers the key in the URL. Agents print the errors they
 * die of, and the UI forwards that output to the browser, so the request must not travel with the error.
 */

/** Query parameters and header-like fragments that hold a credential. */
const CREDENTIAL = /([?&](?:key|api[-_]?key|access[-_]?token|token)=)[^&\s"']+|(\bBearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi;

/** A provider failure with nothing of the request in it. Carries what the retry and fallback logic reads. */
export class LLMTransportError extends Error {
  /** HTTP status, when the provider answered. */
  readonly status?: number;

  /** Network error code (ECONNRESET, ETIMEDOUT…), when it did not. */
  readonly code?: string;

  /** The provider's answer: status and body only. */
  readonly response?: { status: number; data: unknown };

  /**
   * @param {string} message
   * @param {{ status?: number, code?: string, data?: unknown }} [details]
   */
  constructor(message: string, details: { status?: number; code?: string; data?: unknown } = {}) {
    super(message);
    this.name = 'LLMTransportError';
    this.status = details.status;
    this.code = details.code;
    if (details.status !== undefined) this.response = { status: details.status, data: details.data };
  }
}

/**
 * Removes credentials from text that may quote a request URL or header.
 * @param {string} text
 * @returns {string}
 */
export function scrubCredentials(text: string): string {
  return String(text ?? '').replace(CREDENTIAL, (_match, param, bearer) => `${param || bearer}[redacted]`);
}

/**
 * The same failure without the request that caused it. An error that carries no request is returned as it is, so
 * errors the framework raises itself keep their type.
 * @param {any} error - What a provider call threw
 * @returns {Error}
 */
export function sanitizeTransportError(error: any): Error {
  const carriesRequest = Boolean(error && (error.config || error.request || error.isAxiosError));
  if (!carriesRequest) return error instanceof Error ? error : new Error(scrubCredentials(String(error)));
  const status = typeof error.response?.status === 'number' ? error.response.status : undefined;
  return new LLMTransportError(scrubCredentials(error.message || 'Request to the model provider failed'), {
    status, code: typeof error.code === 'string' ? error.code : undefined, data: error.response?.data,
  });
}
