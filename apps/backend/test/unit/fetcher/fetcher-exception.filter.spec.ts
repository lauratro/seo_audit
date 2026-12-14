import type { ArgumentsHost } from '@nestjs/common';
import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  BlockedUrlError,
  FetcherError,
  FetchTimeoutError,
  UpstreamUnreachableError,
} from '../../../src/fetcher/fetcher.errors.js';
import { FetcherExceptionFilter } from '../../../src/fetcher/filter/fetcher-exception.filter.js';

// The filter's server logs contain only the HTTP status, the API error code
// and, for a blocked URL, the policy rule — never error names, messages or
// causes. The HTTP responses are tested in test/e2e/fetcher-errors.e2e.spec.ts.

/** A cause as a real network error looks: an internal IP and a URL in it. */
const socketCause = Object.assign(
  new Error('connect ECONNREFUSED 10.0.0.5:80 (https://internal.test/a)'),
  { code: 'ECONNREFUSED' },
);

function fakeHost(): ArgumentsHost {
  const response = {
    status: () => ({ json: () => undefined }),
  };
  return {
    switchToHttp: () => ({ getResponse: () => response }),
  } as unknown as ArgumentsHost;
}

/** Runs the filter and returns every line it logged (warn and error). */
function logsOf(error: FetcherError): string[] {
  const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  const logError = vi
    .spyOn(Logger.prototype, 'error')
    .mockImplementation(() => {});
  new FetcherExceptionFilter().catch(error, fakeHost());
  return [...warn.mock.calls, ...logError.mock.calls].map((args) =>
    args.join(' '),
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('FetcherExceptionFilter — server logs', () => {
  it.each<[string, FetcherError, string]>([
    [
      'an unreachable site',
      new UpstreamUnreachableError({ cause: socketCause }),
      'Fetch failed: 502 UPSTREAM_UNREACHABLE',
    ],
    [
      'a timeout',
      new FetchTimeoutError({ cause: socketCause }),
      'Fetch failed: 504 FETCH_TIMEOUT',
    ],
    [
      'a blocked URL, with its policy rule',
      new BlockedUrlError('address'),
      'Fetch failed: 400 BLOCKED_URL (reason: address)',
    ],
  ])('logs only status and code for %s', (_label, error, expected) => {
    expect(logsOf(error)).toEqual([expected]);
  });

  it('logs nothing from the cause', () => {
    const logs = logsOf(
      new UpstreamUnreachableError({ cause: socketCause }),
    ).join('\n');
    expect(logs).not.toContain('10.0.0.5');
    expect(logs).not.toContain('internal.test');
    expect(logs).not.toContain('ECONNREFUSED');
  });

  it('logs a fixed message for an unmapped error, without its name or message', () => {
    class UnknownFetcherError extends FetcherError {}
    const logs = logsOf(
      new UnknownFetcherError('internal detail 10.0.0.5', {
        cause: socketCause,
      }),
    );
    expect(logs).toEqual([
      'FetcherError without an HTTP mapping: responded 500',
    ]);
  });
});
