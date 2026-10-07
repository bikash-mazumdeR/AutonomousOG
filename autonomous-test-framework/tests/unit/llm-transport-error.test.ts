/**
 * @fileoverview A provider failure must not carry the request it was for: that is where the API keys are.
 */

import { LLMTransportError, sanitizeTransportError, scrubCredentials } from '../../core/llm/transportError';

const BEARER = 'bedrock-api-key-ABCDEFGHIJKLMNOP1234567890';
const GEMINI_KEY = 'AIzaSyD-not-a-real-key-0123456789';

/** An error shaped like the HTTP client's: the request, with its credentials, travels on it. */
const httpError = (status?: number) => Object.assign(new Error(status ? `Request failed with status code ${status}` : 'timeout of 120000ms exceeded'), {
  isAxiosError: true,
  code: status ? 'ERR_BAD_RESPONSE' : 'ECONNABORTED',
  config: { url: `https://generativelanguage.googleapis.com/v1beta/models/m:generateContent?key=${GEMINI_KEY}`, headers: { Authorization: `Bearer ${BEARER}` } },
  request: { _header: `POST /x HTTP/1.1\r\nAuthorization: Bearer ${BEARER}\r\n` },
  ...(status ? { response: { status, data: { error: { message: 'Internal error' } }, config: { headers: { Authorization: `Bearer ${BEARER}` } } } } : {}),
});

const everythingOn = (error: unknown): string => {
  const { inspect } = jest.requireActual('util');
  return `${inspect(error, { depth: 10 })} ${JSON.stringify(error, Object.getOwnPropertyNames(error as object))}`;
};

describe('LLM transport errors — no credential leaves with a failure', () => {
  it.each([[500], [429], [undefined]])('drops the request and keeps what retry and fallback read (status %s)', (status) => {
    const safe: any = sanitizeTransportError(httpError(status));
    expect(safe).toBeInstanceOf(LLMTransportError);
    expect(everythingOn(safe)).not.toContain(BEARER);
    expect(everythingOn(safe)).not.toContain(GEMINI_KEY);
    expect(safe.config).toBeUndefined();
    expect(safe.request).toBeUndefined();
    if (status) {
      expect(safe.response).toEqual({ status, data: { error: { message: 'Internal error' } } });
      expect(safe.status).toBe(status);
    } else {
      expect(safe.response).toBeUndefined();
      expect(safe.code).toBe('ECONNABORTED');
    }
  });

  it('removes a key that the message itself quotes', () => {
    const quoted = Object.assign(new Error(`getaddrinfo ENOTFOUND for https://host/v1/m:generateContent?key=${GEMINI_KEY}&alt=json`), { isAxiosError: true, config: {} });
    expect(sanitizeTransportError(quoted).message).toBe('getaddrinfo ENOTFOUND for https://host/v1/m:generateContent?key=[redacted]&alt=json');
    expect(scrubCredentials(`Authorization: Bearer ${BEARER}`)).toBe('Authorization: Bearer [redacted]');
  });

  it('leaves an error that carries no request as it is', () => {
    const own = new TypeError('The model returned no text');
    expect(sanitizeTransportError(own)).toBe(own);
  });
});
