import {
  BlockedUrlError,
  DomainNotFoundError,
  FetchTimeoutError,
  InvalidUrlError,
  TooManyRedirectsError,
  UpstreamUnreachableError,
} from '../fetcher/fetcher.errors.js';
import type { SafeFetcherService } from '../fetcher/service/safe-fetcher.service.js';

/** Why a link could not be verified. Identifiers only, never a message. */
export type UnverifiedReason =
  | 'http_status'
  | 'timeout'
  | 'dns_failure'
  | 'network_error'
  | 'too_many_redirects'
  | 'blocked_by_policy'
  | 'error';

/**
 * The outcome of one link check. `status` is the final HTTP status when
 * there was one; `reason` explains an unverified link.
 */
export type LinkOutcome =
  | { outcome: 'available'; status: number; reason: null }
  | { outcome: 'broken'; status: number; reason: null }
  | { outcome: 'unverified'; status: number | null; reason: UnverifiedReason };

/** Checks one link. Injected into broken_links, so tests can replace it. */
export interface LinkChecker {
  /** Never throws: every failure is an `unverified` outcome. */
  check(url: URL, deadlineMs: number): Promise<LinkOutcome>;
}

/**
 * A LinkChecker on SafeFetcher.checkLink, so every link check gets the same
 * URL policy, safe lookup, manual redirects and deadline as the page fetch
 * (docs/adr/0002-safe-fetcher.md). checkLink confirms a 404 or 410 with GET,
 * so a 404 or 410 here is always a GET response: only that is `broken`.
 * Error messages are never read: they may contain the URL.
 */
export function createSafeLinkChecker(
  fetcher: Pick<SafeFetcherService, 'checkLink'>,
): LinkChecker {
  return {
    async check(url, deadlineMs) {
      try {
        const { status } = await fetcher.checkLink(url.href, { deadlineMs });
        if (status >= 200 && status < 300) {
          return { outcome: 'available', status, reason: null };
        }
        if (status === 404 || status === 410) {
          return { outcome: 'broken', status, reason: null };
        }
        // 403, 429, 5xx, ...: no reliable conclusion (a 5xx is never
        // described as permanently broken).
        return { outcome: 'unverified', status, reason: 'http_status' };
      } catch (error) {
        return { outcome: 'unverified', status: null, reason: reasonOf(error) };
      }
    },
  };
}

function reasonOf(error: unknown): UnverifiedReason {
  if (error instanceof FetchTimeoutError) return 'timeout';
  if (error instanceof DomainNotFoundError) return 'dns_failure';
  if (error instanceof UpstreamUnreachableError) return 'network_error';
  if (error instanceof TooManyRedirectsError) return 'too_many_redirects';
  if (error instanceof BlockedUrlError || error instanceof InvalidUrlError) {
    return 'blocked_by_policy';
  }
  return 'error';
}
