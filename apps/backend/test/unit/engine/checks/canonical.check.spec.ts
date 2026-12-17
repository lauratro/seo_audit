import { Logger } from '@nestjs/common';
import type { CheckId, CheckResult, CheckStatus } from '@seo-audit/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MAX_DETAILS } from '../../../../src/engine/check.js';
import { canonicalCheck } from '../../../../src/engine/checks/canonical.check.js';
import { EngineService } from '../../../../src/engine/service/engine.service.js';
import {
  contextFor,
  fixture,
  inputFor,
  page,
  resultFor,
} from '../../../support/engine-test-kit.js';

// Every test page lives at PAGE unless it says otherwise.
const PAGE = 'https://www.example.com/shoes/';

function run(html: string, pageUrl = PAGE): CheckResult[] {
  return canonicalCheck.run(contextFor(html, pageUrl)) as CheckResult[];
}

const presence = (html: string, pageUrl?: string) =>
  resultFor(run(html, pageUrl), 'canonical_presence');
const validity = (html: string, pageUrl?: string) =>
  resultFor(run(html, pageUrl), 'canonical_validity');

/** A page whose <head> holds one canonical link per href (null: no href). */
function canonicals(...hrefs: (string | null)[]): string {
  const links = hrefs
    .map((href) =>
      href === null
        ? '<link rel="canonical">'
        : `<link rel="canonical" href="${href}">`,
    )
    .join('');
  return page(`<title>Page</title>${links}`);
}

const issue = (position: number | null, code: string) => ({
  position,
  issue: code,
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('canonicalCheck', () => {
  it('declares its two CheckIds and returns one result for each', () => {
    expect(canonicalCheck.ids).toEqual([
      'canonical_presence',
      'canonical_validity',
    ]);
    const ids = run(fixture('canonical_presence', 'pass')).map(
      (r) => r.checkId,
    );
    expect(ids).toEqual(canonicalCheck.ids);
  });

  describe('fixtures: one per status', () => {
    it.each<[CheckId, CheckStatus]>([
      ['canonical_presence', 'pass'],
      ['canonical_presence', 'warn'],
      ['canonical_validity', 'pass'],
      ['canonical_validity', 'warn'],
      ['canonical_validity', 'fail'],
      ['canonical_validity', 'not_applicable'],
    ])('%s → %s', (checkId, status) => {
      expect(resultFor(run(fixture(checkId, status)), checkId).status).toBe(
        status,
      );
    });
  });

  describe('canonical_presence', () => {
    it.each([
      ['one canonical', canonicals(PAGE), 1],
      ['three canonicals', canonicals(PAGE, PAGE, PAGE), 3],
      ['a canonical without href', canonicals(null), 1],
      ['a canonical with an empty href', canonicals(''), 1],
    ])('passes with %s in <head>', (_label, html, count) => {
      const result = presence(html);
      expect(result.status).toBe('pass');
      expect(result.measured).toEqual({ count, bodyCount: 0 });
    });

    it.each([
      ['rel="Canonical"', 'Canonical'],
      ['rel=" CANONICAL "', ' CANONICAL '],
      ['rel="alternate canonical"', 'alternate canonical'],
    ])('matches %s (rel is a case-insensitive word list)', (_label, rel) => {
      const html = page(
        `<title>Page</title><link rel="${rel}" href="${PAGE}">`,
      );
      expect(presence(html).status).toBe('pass');
    });

    it('does not match rel="canonicalx"', () => {
      const html = page(
        `<title>Page</title><link rel="canonicalx" href="${PAGE}">`,
      );
      expect(presence(html).status).toBe('warn');
    });

    it('warns when there is no canonical link', () => {
      const result = presence(page('<title>Page</title>'));
      expect(result.status).toBe('warn');
      expect(result.measured).toEqual({ count: 0, bodyCount: 0 });
      expect(result.message).toBe(
        'The page has no canonical link in <head>, so search engines choose the canonical URL themselves.',
      );
    });

    it('warns when the only canonical is in <body>, and counts it', () => {
      const html = page(
        '<title>Page</title>',
        `<link rel="canonical" href="${PAGE}">`,
      );
      const results = run(html);
      const result = resultFor(results, 'canonical_presence');
      expect(result.status).toBe('warn');
      expect(result.measured).toEqual({ count: 0, bodyCount: 1 });
      expect(result.message).toBe(
        'The page has no canonical link in <head>; 1 canonical link in <body> is ignored by search engines.',
      );
      expect(resultFor(results, 'canonical_validity').status).toBe(
        'not_applicable',
      );
    });

    it('uses the plural for several canonicals in <body>', () => {
      const link = `<link rel="canonical" href="${PAGE}">`;
      expect(presence(page('<title>Page</title>', link + link)).message).toBe(
        'The page has no canonical link in <head>; 2 canonical links in <body> are ignored by search engines.',
      );
    });

    it('warns when a canonical after an invalid <head> element moves to <body>', () => {
      // The parser closes <head> at the <div>: the link ends up in <body>.
      const html = `<!doctype html><html><head><title>Page</title><div></div><link rel="canonical" href="${PAGE}"></head><body></body></html>`;
      expect(presence(html).measured).toEqual({ count: 0, bodyCount: 1 });
    });

    it.each([
      ['one', canonicals(PAGE), 'The page declares a canonical URL in <head>.'],
      [
        'two',
        canonicals(PAGE, PAGE),
        'The page declares 2 canonical URLs in <head>.',
      ],
    ])('describes %s canonical(s) in <head>', (_label, html, message) => {
      expect(presence(html).message).toBe(message);
    });
  });

  describe('canonical declarations inside <template> are ignored', () => {
    // Same rule as the heading checks: template content is never rendered.
    it('does not count a template canonical in <head>', () => {
      const html = page(
        `<title>Page</title><template><link rel="canonical" href="${PAGE}"></template>`,
      );
      const results = run(html);
      expect(resultFor(results, 'canonical_presence').status).toBe('warn');
      expect(resultFor(results, 'canonical_presence').measured).toEqual({
        count: 0,
        bodyCount: 0,
      });
      expect(resultFor(results, 'canonical_validity').status).toBe(
        'not_applicable',
      );
    });

    it('does not count a template canonical in <body>', () => {
      const html = page(
        '<title>Page</title>',
        `<template><div><link rel="canonical" href="${PAGE}"></div></template>`,
      );
      expect(presence(html).measured).toEqual({ count: 0, bodyCount: 0 });
    });

    it('does not inspect a broken template canonical next to a valid one', () => {
      const html = page(
        `<title>Page</title><link rel="canonical" href="${PAGE}"><template><link rel="canonical" href="javascript:void(0)"></template>`,
      );
      const result = validity(html);
      expect(result.status).toBe('pass');
      expect(result.measured).toEqual({
        canonicalCount: 1,
        issueCount: 0,
        pointsToSelf: true,
      });
    });
  });

  describe('canonical_validity: one declaration', () => {
    // pointsToSelf compares the parsed URLs exactly (after the URL parser's
    // own normalisation), so the bare domain is another URL on the same host.
    it.each([
      ['this page', PAGE, true],
      [
        'another page on the same host',
        'https://www.example.com/boots/',
        false,
      ],
      ['the bare domain of a www page', 'https://example.com/shoes/', false],
      ['an upper-case scheme and host', 'HTTPS://WWW.EXAMPLE.COM/shoes/', true],
      ['a host with a trailing dot', 'https://www.example.com./shoes/', false],
    ])('passes for %s', (_label, href, pointsToSelf) => {
      const result = validity(canonicals(href));
      expect(result.status).toBe('pass');
      expect(result.measured).toEqual({
        canonicalCount: 1,
        issueCount: 0,
        pointsToSelf,
      });
      expect(result.details).toEqual([]);
    });

    it('passes for an internationalised host written in Unicode', () => {
      const result = validity(
        canonicals('https://bücher.example/'),
        'https://xn--bcher-kva.example/',
      );
      expect(result.status).toBe('pass');
      expect(result.measured.pointsToSelf).toBe(true);
    });

    it.each<[string, string | null, string]>([
      ['no href', null, 'empty_href'],
      ['an empty href', '', 'empty_href'],
      ['a whitespace-only href', '   ', 'empty_href'],
      ['a scheme without a host', 'https://', 'malformed_url'],
      ['a space in the host', 'http://exa mple.com', 'malformed_url'],
      ['an unclosed IPv6 literal', 'http://[::1', 'malformed_url'],
      ['javascript:', 'javascript:void(0)', 'unsupported_protocol'],
      ['mailto:', 'mailto:a@example.com', 'unsupported_protocol'],
      ['ftp:', 'ftp://example.com/', 'unsupported_protocol'],
      ['data:', 'data:text/html,x', 'unsupported_protocol'],
      [
        'a username and password',
        'https://user:pw@www.example.com/shoes/',
        'credentials_present',
      ],
      [
        'a username only',
        'https://user@www.example.com/shoes/',
        'credentials_present',
      ],
      [
        'a password only',
        'https://:pw@www.example.com/shoes/',
        'credentials_present',
      ],
    ])('fails for %s', (_label, href, code) => {
      const result = validity(canonicals(href));
      expect(result.status).toBe('fail');
      expect(result.measured).toMatchObject({
        canonicalCount: 1,
        issueCount: 1,
      });
      expect(result.details).toEqual([issue(1, code)]);
    });

    it.each([
      ['a root-relative path', '/shoes/', 'relative_url'],
      ['a protocol-relative URL', '//www.example.com/shoes/', 'relative_url'],
      [
        'a host without a scheme (read as a path)',
        'example.com/shoes',
        'relative_url',
      ],
      ['a fragment', `${PAGE}#reviews`, 'fragment'],
      ['an empty fragment', `${PAGE}#`, 'fragment'],
      [
        'HTTP on an HTTPS page',
        'http://www.example.com/shoes/',
        'http_on_https',
      ],
      ['a subdomain', 'https://shop.example.com/', 'different_host'],
      ['another domain', 'https://another-domain.com/', 'different_host'],
      ['another port', 'https://www.example.com:8443/shoes/', 'different_host'],
    ])('warns for %s', (_label, href, code) => {
      const result = validity(canonicals(href));
      expect(result.status).toBe('warn');
      expect(result.measured).toMatchObject({
        canonicalCount: 1,
        issueCount: 1,
      });
      expect(result.details).toEqual([issue(1, code)]);
    });

    it('reports pointsToSelf as null when the URL cannot be used', () => {
      expect(validity(canonicals('javascript:void(0)')).measured).toEqual({
        canonicalCount: 1,
        issueCount: 1,
        pointsToSelf: null,
      });
    });

    it('reads "https:/host/path" as an absolute URL, not a relative path', () => {
      // Without a base, the URL parser reads it as https://host/path. With the
      // page as base it would become the path /www.example.com/shoes/.
      const result = validity(canonicals('https:/www.example.com/shoes/'));
      expect(result.status).toBe('pass');
      expect(result.measured.pointsToSelf).toBe(true);
    });

    it('does not apply <base href> (documented limitation)', () => {
      const html = page(
        '<title>Page</title><base href="https://cdn.other.com/"><link rel="canonical" href="/shoes/">',
      );
      expect(validity(html).details).toEqual([issue(1, 'relative_url')]);
    });
  });

  describe('canonical_validity: combinations and precedence', () => {
    it('reports a relative URL with a fragment twice', () => {
      expect(validity(canonicals('#reviews')).details).toEqual([
        issue(1, 'relative_url'),
        issue(1, 'fragment'),
      ]);
    });

    it('reports every issue of one URL', () => {
      const result = validity(canonicals('http://another-domain.com/#x'));
      expect(result.status).toBe('warn');
      expect(result.measured).toMatchObject({ issueCount: 3 });
      expect(result.details).toEqual([
        issue(1, 'fragment'),
        issue(1, 'http_on_https'),
        issue(1, 'different_host'),
      ]);
    });

    it('fails for credentials even when other warnings apply', () => {
      const result = validity(canonicals('http://user@another-domain.com/'));
      expect(result.status).toBe('fail');
      expect(result.details).toEqual([
        issue(1, 'credentials_present'),
        issue(1, 'http_on_https'),
        issue(1, 'different_host'),
      ]);
      expect(result.message).toBe(
        'The canonical link has 3 issues; the most severe: the URL contains a username or password.',
      );
    });

    it('fails when one of several declarations fails', () => {
      const result = validity(canonicals(PAGE, 'javascript:void(0)'));
      expect(result.status).toBe('fail');
      expect(result.measured).toEqual({
        canonicalCount: 2,
        issueCount: 2,
        pointsToSelf: true,
      });
      expect(result.details).toEqual([
        issue(null, 'multiple'),
        issue(2, 'unsupported_protocol'),
      ]);
      expect(result.message).toBe(
        'The canonical link has 2 issues; the most severe: the URL does not use http or https.',
      );
    });

    it('warns for two identical valid canonicals', () => {
      const result = validity(canonicals(PAGE, PAGE));
      expect(result.status).toBe('warn');
      expect(result.details).toEqual([issue(null, 'multiple')]);
      expect(result.message).toBe(
        'The canonical link has one issue: the page declares more than one canonical link.',
      );
    });

    it.each([
      ['an HTTP canonical', 'http://www.example.com/shoes/'],
      ['an HTTPS canonical', 'https://www.example.com/shoes/'],
    ])('passes %s on an HTTP page', (_label, href) => {
      expect(
        validity(canonicals(href), 'http://www.example.com/shoes/').status,
      ).toBe('pass');
    });
  });

  describe('canonical_validity: messages', () => {
    it.each<[string, string, string]>([
      [
        'points to this page',
        PAGE,
        'The canonical URL is a valid absolute URL that points to this page.',
      ],
      [
        'points to another URL',
        'https://www.example.com/boots/',
        'The canonical URL is a valid absolute URL that points to another URL on the same host.',
      ],
      [
        'empty href',
        '',
        'The canonical link has one issue: the href attribute is missing or empty.',
      ],
      [
        'malformed',
        'https://',
        'The canonical link has one issue: the URL cannot be parsed.',
      ],
      [
        'credentials',
        'https://user:pw@www.example.com/shoes/',
        'The canonical link has one issue: the URL contains a username or password.',
      ],
      [
        'relative',
        '/shoes/',
        'The canonical link has one issue: the URL is relative; Google recommends an absolute URL.',
      ],
      [
        'fragment',
        `${PAGE}#x`,
        'The canonical link has one issue: the URL contains a fragment (#), which Google generally does not support.',
      ],
      [
        'http on https',
        'http://www.example.com/shoes/',
        'The canonical link has one issue: the page uses HTTPS but the canonical URL uses HTTP.',
      ],
      [
        'different host',
        'https://another-domain.com/',
        'The canonical link has one issue: the URL points to a different host, which may be intentional.',
      ],
    ])('%s', (_label, href, message) => {
      expect(validity(canonicals(href)).message).toBe(message);
    });

    it('is not_applicable without a canonical in <head>', () => {
      const result = validity(page('<title>Page</title>'));
      expect(result.status).toBe('not_applicable');
      expect(result.measured).toEqual({
        canonicalCount: 0,
        issueCount: 0,
        pointsToSelf: null,
      });
      expect(result.details).toEqual([]);
      expect(result.message).toBe('There is no canonical link to validate.');
    });
  });

  describe(`details: at most MAX_DETAILS (${MAX_DETAILS}), every issue counted`, () => {
    // 60 relative canonicals: 1 page-level `multiple` + 60 `relative_url`.
    const sixtyRelative = () =>
      canonicals(...Array.from({ length: 60 }, () => '/shoes/'));

    it('counts all 61 issues but lists only the first 50', () => {
      const result = validity(sixtyRelative());
      expect(result.status).toBe('warn');
      expect(result.measured).toEqual({
        canonicalCount: 60,
        issueCount: 61,
        pointsToSelf: true,
      });
      expect(result.details).toHaveLength(MAX_DETAILS);
      expect(result.details?.[0]).toEqual(issue(null, 'multiple'));
      expect(result.details?.at(-1)).toEqual(issue(49, 'relative_url'));
    });

    it('takes the message from all issues, not only the listed ones', () => {
      // The only fail is declaration 60, beyond the listed details.
      const hrefs = [...Array.from({ length: 59 }, () => '/shoes/'), ''];
      const result = validity(canonicals(...hrefs));
      expect(result.status).toBe('fail');
      expect(result.details).not.toContainEqual(issue(60, 'empty_href'));
      expect(result.message).toBe(
        'The canonical link has 61 issues; the most severe: the href attribute is missing or empty.',
      );
    });

    it('passes the engine validation with more issues than the limit', async () => {
      const errorLog = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => {});
      const engine = new EngineService([canonicalCheck]);

      const results = await engine.run(inputFor(sixtyRelative(), PAGE));

      expect(resultFor(results, 'canonical_validity').status).toBe('warn');
      expect(resultFor(results, 'canonical_validity').details).toHaveLength(
        MAX_DETAILS,
      );
      expect(errorLog).not.toHaveBeenCalled();
    });
  });

  it('always returns the same measured keys and a details list', () => {
    const shape = (html: string) =>
      run(html).map((r) => [
        r.checkId,
        Object.keys(r.measured).sort(),
        Array.isArray(r.details),
      ]);
    const expected = shape(canonicals(PAGE));
    expect(shape(canonicals('/shoes/'))).toEqual(expected);
    expect(shape(canonicals(''))).toEqual(expected);
    expect(shape(page('<title>Page</title>'))).toEqual(expected);
  });

  it('never puts the canonical URL or page text into results', () => {
    const secret = 'unique-marker-canonical-path';
    const results = run(
      canonicals(
        `https://www.example.com/${secret}/`,
        `/${secret}#${secret}`,
        `https://${secret}:pw@another-domain.com/`,
      ),
    );
    const json = JSON.stringify(results);
    expect(json).not.toContain(secret);
    expect(json).not.toContain('example.com');
  });
});
