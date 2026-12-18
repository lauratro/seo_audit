import { describe, expect, it } from 'vitest';

import { createSafeLinkChecker } from '../../../src/engine/link-checker.js';
import {
  BlockedUrlError,
  DomainNotFoundError,
  FetchTimeoutError,
  InvalidUrlError,
  ResponseTooLargeError,
  TooManyRedirectsError,
  UpstreamUnreachableError,
} from '../../../src/fetcher/fetcher.errors.js';
import type { CheckLinkOptions } from '../../../src/fetcher/service/safe-fetcher.service.js';

// createSafeLinkChecker maps SafeFetcher.checkLink results and typed errors
// to link outcomes. It never throws and never keeps an error message.

const URL_TO_CHECK = new URL('https://example.com/page');

/** A fake fetcher answering every checkLink call with `answer`. */
function fetcherAnswering(answer: number | Error) {
  const calls: { input: string; options: CheckLinkOptions | undefined }[] = [];
  return {
    calls,
    fetcher: {
      checkLink: (input: string, options?: CheckLinkOptions) => {
        calls.push({ input, options });
        return answer instanceof Error
          ? Promise.reject(answer)
          : Promise.resolve({ status: answer });
      },
    },
  };
}

const outcomeFor = (answer: number | Error) =>
  createSafeLinkChecker(fetcherAnswering(answer).fetcher).check(
    URL_TO_CHECK,
    5000,
  );

describe('createSafeLinkChecker', () => {
  it('passes the URL and the deadline to SafeFetcher.checkLink', async () => {
    const { fetcher, calls } = fetcherAnswering(200);
    await createSafeLinkChecker(fetcher).check(URL_TO_CHECK, 1234);
    expect(calls).toEqual([
      { input: 'https://example.com/page', options: { deadlineMs: 1234 } },
    ]);
  });

  it.each([[200], [201], [204], [299]])(
    'classifies %i as available',
    async (status) => {
      expect(await outcomeFor(status)).toEqual({
        outcome: 'available',
        status,
        reason: null,
      });
    },
  );

  it.each([[404], [410]])(
    'classifies %i (confirmed by GET in checkLink) as broken',
    async (status) => {
      expect(await outcomeFor(status)).toEqual({
        outcome: 'broken',
        status,
        reason: null,
      });
    },
  );

  it.each([[302], [400], [401], [403], [405], [429], [500], [502], [503]])(
    'classifies %i as unverified (http_status)',
    async (status) => {
      expect(await outcomeFor(status)).toEqual({
        outcome: 'unverified',
        status,
        reason: 'http_status',
      });
    },
  );

  it.each([
    ['a timeout', new FetchTimeoutError(), 'timeout'],
    ['an unknown domain', new DomainNotFoundError(), 'dns_failure'],
    ['an unreachable site', new UpstreamUnreachableError(), 'network_error'],
    ['too many redirects', new TooManyRedirectsError(), 'too_many_redirects'],
    ['a blocked URL', new BlockedUrlError('address'), 'blocked_by_policy'],
    ['an invalid URL', new InvalidUrlError(), 'blocked_by_policy'],
    ['another fetcher error', new ResponseTooLargeError(), 'error'],
    ['an unexpected error', new Error('boom https://secret.example/'), 'error'],
  ])('classifies %s as unverified (%s)', async (_label, error, reason) => {
    expect(await outcomeFor(error)).toEqual({
      outcome: 'unverified',
      status: null,
      reason,
    });
  });

  it('never returns an error message', async () => {
    const outcome = await outcomeFor(new Error('secret-marker in message'));
    expect(JSON.stringify(outcome)).not.toContain('secret-marker');
  });
});
