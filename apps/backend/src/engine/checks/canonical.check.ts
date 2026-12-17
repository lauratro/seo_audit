import type { CheckDetail } from '@seo-audit/shared';

import { type Check, MAX_DETAILS, result } from '../check.js';

const CANONICAL = 'link[rel~="canonical" i]';

type Issue =
  | 'empty_href'
  | 'malformed_url'
  | 'unsupported_protocol'
  | 'credentials_present'
  | 'relative_url'
  | 'multiple'
  | 'fragment'
  | 'http_on_https'
  | 'different_host';

const SEVERITY: Readonly<Record<Issue, 'fail' | 'warn'>> = {
  empty_href: 'fail',
  malformed_url: 'fail',
  unsupported_protocol: 'fail',
  credentials_present: 'fail',
  relative_url: 'warn',
  multiple: 'warn',
  fragment: 'warn',
  http_on_https: 'warn',
  different_host: 'warn',
};

const DESCRIPTIONS: Readonly<Record<Issue, string>> = {
  empty_href: 'the href attribute is missing or empty',
  malformed_url: 'the URL cannot be parsed',
  unsupported_protocol: 'the URL does not use http or https',
  credentials_present: 'the URL contains a username or password',
  relative_url: 'the URL is relative; Google recommends an absolute URL',
  multiple: 'the page declares more than one canonical link',
  fragment:
    'the URL contains a fragment (#), which Google generally does not support',
  http_on_https: 'the page uses HTTPS but the canonical URL uses HTTP',
  different_host:
    'the URL points to a different host, which may be intentional',
};

/**
 * canonical_presence, canonical_validity.
 *
 * Reads <link rel="canonical"> in <head> only: Google accepts it nowhere
 * else. Canonical links in <body> are counted as bodyCount; links inside
 * <template> are ignored (never rendered, same rule as the heading checks).
 *
 * Every declaration in <head> is inspected; the most severe issue sets the
 * status (fail > warn > pass). Relative URLs are resolved against finalUrl
 * (<base> is not applied). Hosts are compared without one leading "www."
 * and a trailing dot; the port is kept. A canonical pointing to another page
 * or host can be intentional, so it is never a `fail`.
 *
 * measured: presence `{ count, bodyCount }`; validity `{ canonicalCount,
 * issueCount, pointsToSelf }`, where issueCount counts every issue and
 * pointsToSelf compares the first declaration with finalUrl (fragments
 * ignored), null when its URL cannot be used.
 * details (validity): `{ position, issue }`, position = 1-based declaration
 * number, null for the page-level `multiple`; at most MAX_DETAILS.
 * Only issue codes and positions are stored, never the URL.
 *
 * Sources: Google Search Central, "How to specify a canonical URL"
 * (absolute URLs, <head> only, no fragments, HTTPS preferred).
 */
export const canonicalCheck: Check = {
  ids: ['canonical_presence', 'canonical_validity'],

  run({ $, finalUrl }) {
    // Template content has no <html> ancestor: it is never rendered.
    const all = $(CANONICAL).filter(
      (_index, element) => $(element).parents('html').length > 0,
    );
    const links = all
      .filter((_index, element) => $(element).parents('head').length > 0)
      .toArray();
    const count = links.length;
    const bodyCount = all.filter(
      (_index, element) => $(element).parents('body').length > 0,
    ).length;

    const presence =
      count > 0
        ? result(
            'canonical_presence',
            'pass',
            { count, bodyCount },
            count === 1
              ? 'The page declares a canonical URL in <head>.'
              : `The page declares ${count} canonical URLs in <head>.`,
          )
        : result(
            'canonical_presence',
            'warn',
            { count, bodyCount },
            bodyCount === 0
              ? 'The page has no canonical link in <head>, so search engines choose the canonical URL themselves.'
              : `The page has no canonical link in <head>; ${bodyCount === 1 ? '1 canonical link in <body> is' : `${bodyCount} canonical links in <body> are`} ignored by search engines.`,
          );

    if (count === 0) {
      return [
        presence,
        result(
          'canonical_validity',
          'not_applicable',
          { canonicalCount: 0, issueCount: 0, pointsToSelf: null },
          'There is no canonical link to validate.',
          [],
        ),
      ];
    }

    // Every issue is collected; only the first MAX_DETAILS are listed.
    const found: { position: number | null; issue: Issue }[] = [];
    if (count > 1) found.push({ position: null, issue: 'multiple' });
    let firstUrl: URL | null = null;
    for (const [index, link] of links.entries()) {
      const { issues, url } = inspect($(link).attr('href'), finalUrl);
      if (index === 0) firstUrl = url;
      for (const issue of issues) found.push({ position: index + 1, issue });
    }

    const status = found.some(({ issue }) => SEVERITY[issue] === 'fail')
      ? 'fail'
      : found.length > 0
        ? 'warn'
        : 'pass';
    const pointsToSelf =
      firstUrl === null
        ? null
        : withoutFragment(firstUrl) === withoutFragment(finalUrl);
    const measured = {
      canonicalCount: count,
      issueCount: found.length,
      pointsToSelf,
    };
    const details: CheckDetail[] = found.slice(0, MAX_DETAILS);

    let message: string;
    if (status === 'pass') {
      message = pointsToSelf
        ? 'The canonical URL is a valid absolute URL that points to this page.'
        : 'The canonical URL is a valid absolute URL that points to another URL on the same host.';
    } else {
      // The most severe issue, taken from the full list, not the listed one.
      const worst =
        found.find(({ issue }) => SEVERITY[issue] === status) ?? found[0];
      message =
        found.length === 1
          ? `The canonical link has one issue: ${DESCRIPTIONS[worst.issue]}.`
          : `The canonical link has ${found.length} issues; the most severe: ${DESCRIPTIONS[worst.issue]}.`;
    }

    return [
      presence,
      result('canonical_validity', status, measured, message, details),
    ];
  },
};

/** The issues of one declaration, and its URL when it can be used. */
function inspect(
  href: string | undefined,
  page: URL,
): { issues: Issue[]; url: URL | null } {
  const value = href?.trim() ?? '';
  if (value === '') return { issues: ['empty_href'], url: null };

  const issues: Issue[] = [];
  let url: URL;
  // Absolute URLs are parsed without a base: with one, "https:/x" would be
  // read as a relative path.
  if (URL.canParse(value)) {
    url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return { issues: ['unsupported_protocol'], url: null };
    }
  } else if (URL.canParse(value, page)) {
    url = new URL(value, page);
    issues.push('relative_url');
  } else {
    return { issues: ['malformed_url'], url: null };
  }

  if (url.username !== '' || url.password !== '') {
    issues.push('credentials_present');
  }
  // In a serialised URL, "#" only ever starts the fragment (even an empty one).
  if (url.href.includes('#')) issues.push('fragment');
  if (page.protocol === 'https:' && url.protocol === 'http:') {
    issues.push('http_on_https');
  }
  if (siteHost(url) !== siteHost(page)) issues.push('different_host');
  return { issues, url };
}

/** The host without one leading "www." and a trailing dot; the port is kept. */
function siteHost(url: URL): string {
  const name = url.hostname.replace(/^www\./, '').replace(/\.$/, '');
  return url.port === '' ? name : `${name}:${url.port}`;
}

function withoutFragment(url: URL): string {
  return url.href.split('#')[0];
}
