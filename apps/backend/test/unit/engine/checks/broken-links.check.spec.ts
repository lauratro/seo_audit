import { Logger } from '@nestjs/common';
import type { CheckResult, CheckStatus } from '@seo-audit/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createBrokenLinksCheck } from '../../../../src/engine/checks/broken-links.check.js';
import type {
  LinkChecker,
  LinkOutcome,
} from '../../../../src/engine/link-checker.js';
import { EngineService } from '../../../../src/engine/service/engine.service.js';
import { BROKEN_LINKS } from '../../../../src/engine/thresholds.js';
import {
  contextFor,
  fixture,
  inputFor,
  page,
} from '../../../support/engine-test-kit.js';

// broken_links: <a href> links, deduplicated, internal first, at most 50,
// checked by an injected LinkChecker (a fake here: no network). Results hold
// positions and codes only, never a URL.

const PAGE = 'https://www.example.com/shoes/';

const AVAILABLE: LinkOutcome = {
  outcome: 'available',
  status: 200,
  reason: null,
};
const NOT_FOUND: LinkOutcome = { outcome: 'broken', status: 404, reason: null };
const GONE: LinkOutcome = { outcome: 'broken', status: 410, reason: null };
const TIMEOUT: LinkOutcome = {
  outcome: 'unverified',
  status: null,
  reason: 'timeout',
};
const FORBIDDEN: LinkOutcome = {
  outcome: 'unverified',
  status: 403,
  reason: 'http_status',
};

/** Outcome by the first path segment: /ok, /missing, /gone, /slow, /forbidden. */
function byPath(url: URL): LinkOutcome {
  const segment = url.pathname.split('/')[1];
  if (segment === 'missing') return NOT_FOUND;
  if (segment === 'gone') return GONE;
  if (segment === 'slow') return TIMEOUT;
  if (segment === 'forbidden') return FORBIDDEN;
  return AVAILABLE;
}

/** A fake LinkChecker that records every call. */
function fakeChecker(outcomeOf: (url: URL) => LinkOutcome = byPath) {
  const calls: { href: string; deadlineMs: number }[] = [];
  const checker: LinkChecker = {
    check(url, deadlineMs) {
      calls.push({ href: url.href, deadlineMs });
      return Promise.resolve(outcomeOf(url));
    },
  };
  return { checker, calls };
}

async function run(
  html: string,
  checker: LinkChecker = fakeChecker().checker,
  now?: () => number,
): Promise<CheckResult> {
  const check = createBrokenLinksCheck(checker, now ? { now } : {});
  const results = await check.run(contextFor(html, PAGE));
  expect(results).toHaveLength(1);
  return results[0];
}

/** The hrefs a page's links are checked with, in order. */
async function checkedHrefs(html: string): Promise<string[]> {
  const { checker, calls } = fakeChecker();
  await run(html, checker);
  return calls.map((c) => c.href);
}

const links = (...hrefs: string[]) =>
  page(
    '<title>Page</title>',
    hrefs.map((h) => `<a href="${h}">Link</a>`).join(''),
  );

const detail = (
  position: number,
  internal: boolean,
  outcome: string,
  status: number | null,
  reason: string | null,
) => ({ position, internal, outcome, status, reason });

const counts = (fields: Partial<Record<string, number | boolean>>) => ({
  uniqueLinkCount: 0,
  internalLinkCount: 0,
  externalLinkCount: 0,
  selectedLinkCount: 0,
  availableLinkCount: 0,
  brokenLinkCount: 0,
  unverifiedLinkCount: 0,
  allLinksSelected: true,
  ...fields,
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('createBrokenLinksCheck', () => {
  it('declares broken_links and returns one result for it', async () => {
    expect(createBrokenLinksCheck(fakeChecker().checker).ids).toEqual([
      'broken_links',
    ]);
    expect((await run(fixture('broken_links', 'pass'))).checkId).toBe(
      'broken_links',
    );
  });

  it('uses the approved limits', () => {
    expect(BROKEN_LINKS).toEqual({
      maxLinks: 50,
      concurrency: 5,
      totalBudgetMs: 15_000,
      minRequestMs: 1_000,
    });
  });

  describe('fixtures: one per status', () => {
    it.each<CheckStatus>([
      'pass',
      'warn',
      'fail',
      'not_applicable',
      'not_checked',
    ])('%s', async (status) => {
      expect((await run(fixture('broken_links', status))).status).toBe(status);
    });

    it('fail fixture: 2 broken, 1 unverified, 1 available', async () => {
      const result = await run(fixture('broken_links', 'fail'));
      expect(result.measured).toEqual(
        counts({
          uniqueLinkCount: 4,
          internalLinkCount: 2,
          externalLinkCount: 2,
          selectedLinkCount: 4,
          availableLinkCount: 1,
          brokenLinkCount: 2,
          unverifiedLinkCount: 1,
        }),
      );
      expect(result.details).toEqual([
        detail(2, true, 'broken', 404, null),
        detail(3, false, 'broken', 410, null),
        detail(4, false, 'unverified', null, 'timeout'),
      ]);
    });
  });

  describe('extraction', () => {
    it('resolves relative links against the final page URL', async () => {
      expect(
        await checkedHrefs(
          links('/a', 'b', '../c', '?page=2', '//cdn.example.org/d'),
        ),
      ).toEqual([
        'https://www.example.com/a',
        'https://www.example.com/shoes/b',
        'https://www.example.com/c',
        'https://www.example.com/shoes/?page=2',
        'https://cdn.example.org/d',
      ]);
    });

    it('applies the first <base href>, resolved against the page URL', async () => {
      const html = page(
        '<title>Page</title><base href="/docs/"><base href="https://other.example/">',
        '<a href="guide">Guide</a>',
      );
      expect(await checkedHrefs(html)).toEqual([
        'https://www.example.com/docs/guide',
      ]);
    });

    it('ignores a <base href> that is not http(s)', async () => {
      const html = page(
        '<title>Page</title><base href="javascript:void(0)">',
        '<a href="guide">Guide</a>',
      );
      expect(await checkedHrefs(html)).toEqual([
        'https://www.example.com/shoes/guide',
      ]);
    });

    it.each([
      ['an empty href', ''],
      ['a whitespace href', '   '],
      ['a fragment-only link', '#reviews'],
      ['a bare #', '#'],
      ['mailto:', 'mailto:shop@example.com'],
      ['tel:', 'tel:+100'],
      ['javascript:', 'javascript:void(0)'],
      ['data:', 'data:text/html,x'],
      ['ftp:', 'ftp://example.com/file'],
      ['an unparseable URL', 'http://exa mple.com/'],
      ['a link to the page itself', PAGE],
      ['the page itself with a fragment', `${PAGE}#top`],
      ['the page itself, relative', './'],
    ])('skips %s', async (_label, href) => {
      const result = await run(links(href));
      expect(result.status).toBe('not_applicable');
      expect(result.measured.uniqueLinkCount).toBe(0);
    });

    it('skips links inside <template> and <a> without href', async () => {
      const html = page(
        '<title>Page</title>',
        '<template><a href="/hidden">x</a></template><a name="anchor">x</a><a>x</a>',
      );
      expect((await run(html)).status).toBe('not_applicable');
    });

    it('removes fragments and merges duplicates', async () => {
      expect(
        await checkedHrefs(
          links('/a#one', '/a#two', '/a', 'https://WWW.EXAMPLE.COM:443/a'),
        ),
      ).toEqual(['https://www.example.com/a']);
    });

    it('keeps links with different queries apart', async () => {
      expect(await checkedHrefs(links('/a?x=1', '/a?x=2', '/a'))).toEqual([
        'https://www.example.com/a?x=1',
        'https://www.example.com/a?x=2',
        'https://www.example.com/a',
      ]);
    });

    it('counts internal and external links (www. and http/https are the same site)', async () => {
      const result = await run(
        links(
          '/a',
          'https://example.com/b',
          'http://www.example.com/c',
          'https://shop.example.com/d',
          'https://other.example/e',
          'https://www.example.com:8443/f',
        ),
      );
      expect(result.measured).toMatchObject({
        uniqueLinkCount: 6,
        internalLinkCount: 3,
        externalLinkCount: 3,
      });
    });
  });

  describe('positions: the first occurrence among the anchors, in document order', () => {
    it('counts every <a href> outside <template>, including skipped ones', async () => {
      // anchors: 1 #top (skipped), 2 /missing, 3 mailto (skipped), 4 /missing#x (duplicate), 5 /gone
      const html = links(
        '#top',
        '/missing/a',
        'mailto:a@example.com',
        '/missing/a#x',
        '/gone/b',
      );
      expect((await run(html)).details).toEqual([
        detail(2, true, 'broken', 404, null),
        detail(5, true, 'broken', 410, null),
      ]);
    });

    it('does not count template anchors', async () => {
      const html = page(
        '<title>Page</title>',
        '<template><a href="/x">x</a></template><a href="/missing/a">a</a>',
      );
      expect((await run(html)).details).toEqual([
        detail(1, true, 'broken', 404, null),
      ]);
    });

    it('keeps positions when internal links are selected before external ones', async () => {
      const html = links('https://other.example/missing/x', '/missing/y');
      expect((await run(html)).details).toEqual([
        detail(1, false, 'broken', 404, null),
        detail(2, true, 'broken', 404, null),
      ]);
    });
  });

  describe(`selection: at most ${BROKEN_LINKS.maxLinks}, internal first`, () => {
    const internal = (n: number) =>
      Array.from({ length: n }, (_, i) => `/page-${i + 1}`);
    const external = (n: number) =>
      Array.from(
        { length: n },
        (_, i) => `https://other.example/page-${i + 1}`,
      );

    it('checks every link up to the limit', async () => {
      const result = await run(links(...internal(30), ...external(20)));
      expect(result.measured).toMatchObject({
        uniqueLinkCount: 50,
        selectedLinkCount: 50,
        allLinksSelected: true,
      });
    });

    it('selects the first 50 internal links when there are more', async () => {
      // External links come first in the document; internal ones win.
      const hrefs = await checkedHrefs(links(...external(40), ...internal(70)));
      expect(hrefs).toHaveLength(50);
      expect(hrefs[0]).toBe('https://www.example.com/page-1');
      expect(hrefs.at(-1)).toBe('https://www.example.com/page-50');
      expect(hrefs.every((h) => h.startsWith('https://www.example.com/'))).toBe(
        true,
      );
    });

    it('fills the rest with external links in document order', async () => {
      const hrefs = await checkedHrefs(links(...external(40), ...internal(30)));
      expect(hrefs.slice(0, 30)).toEqual(
        internal(30).map((p) => `https://www.example.com${p}`),
      );
      expect(hrefs.slice(30)).toEqual(external(20));
    });

    it('reports a sample, not a complete check', async () => {
      const result = await run(links(...internal(70), ...external(40)));
      expect(result.measured).toEqual(
        counts({
          uniqueLinkCount: 110,
          internalLinkCount: 70,
          externalLinkCount: 40,
          selectedLinkCount: 50,
          availableLinkCount: 50,
          allLinksSelected: false,
        }),
      );
      expect(result.status).toBe('pass');
      expect(result.message).toBe(
        'All 50 links selected for checking are available. The page has 110 unique links; internal links were selected first, and the other 60 were not checked.',
      );
    });

    it('is deterministic', async () => {
      const html = links(...external(30), ...internal(30));
      expect(await checkedHrefs(html)).toEqual(await checkedHrefs(html));
    });
  });

  describe('credentials: never requested', () => {
    it.each([
      ['user and password', 'https://user:pw@www.example.com/a'],
      ['user only', 'https://user@other.example/a'],
    ])(
      'reports a link with %s as unverified without checking it',
      async (_label, href) => {
        const { checker, calls } = fakeChecker();
        const result = await run(links(href, '/ok'), checker);
        expect(calls.map((c) => c.href)).toEqual([
          'https://www.example.com/ok',
        ]);
        expect(result.status).toBe('warn');
        expect(result.details).toEqual([
          detail(
            1,
            href.includes('www.example.com'),
            'unverified',
            null,
            'credentials_in_url',
          ),
        ]);
      },
    );
  });

  describe('concurrency and the time budget', () => {
    it(`never runs more than ${BROKEN_LINKS.concurrency} checks at once, and checks all`, async () => {
      let inFlight = 0;
      let maxInFlight = 0;
      let done = 0;
      const checker: LinkChecker = {
        async check() {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await new Promise((resolve) => setTimeout(resolve, 2));
          inFlight -= 1;
          done += 1;
          return AVAILABLE;
        },
      };
      await run(
        links(...Array.from({ length: 50 }, (_, i) => `/p${i}`)),
        checker,
      );
      expect(maxInFlight).toBe(5);
      expect(done).toBe(50);
    });

    it('gives each check at most 5 s, and less when the budget runs low', async () => {
      // Each check takes 4 s on the fake clock.
      let clock = 0;
      const deadlines: number[] = [];
      const checker: LinkChecker = {
        check(_url, deadlineMs) {
          deadlines.push(deadlineMs);
          clock += 4000;
          return Promise.resolve(AVAILABLE);
        },
      };
      const result = await run(
        links(...Array.from({ length: 10 }, (_, i) => `/p${i}`)),
        checker,
        () => clock,
      );
      // 15 s budget: 5000, 5000, 5000, then 3000 left; then under 1 s.
      expect(deadlines).toEqual([5000, 5000, 5000, 3000]);
      expect(result.measured).toMatchObject({
        selectedLinkCount: 10,
        availableLinkCount: 4,
        unverifiedLinkCount: 6,
      });
      expect(result.details).toHaveLength(6);
      expect(result.details?.every((d) => d.reason === 'time_budget')).toBe(
        true,
      );
    });

    it('does not start a check with less than 1 s of budget left', async () => {
      // The check starts at 0; by the first request 14.5 s have passed.
      let reads = 0;
      const now = () => (reads++ === 0 ? 0 : 14_500);
      const { checker, calls } = fakeChecker();
      const result = await run(links('/a'), checker, now);
      expect(calls).toEqual([]);
      expect(result.status).toBe('not_checked');
      expect(result.details).toEqual([
        detail(1, true, 'unverified', null, 'time_budget'),
      ]);
    });
  });

  describe('statuses', () => {
    it('is not_applicable without eligible links', async () => {
      const result = await run(page('<title>Page</title>', '<p>No links</p>'));
      expect(result.status).toBe('not_applicable');
      expect(result.measured).toEqual(counts({}));
      expect(result.details).toEqual([]);
      expect(result.message).toBe(
        'The page has no http or https links to check.',
      );
    });

    it('passes when every selected link is available', async () => {
      const result = await run(links('/ok/a', 'https://other.example/ok'));
      expect(result.status).toBe('pass');
      expect(result.details).toEqual([]);
      expect(result.message).toBe('All 2 links on the page are available.');
    });

    it('fails with one confirmed broken link, even when others are unverified', async () => {
      const result = await run(links('/missing/a', '/slow/b', '/ok/c'));
      expect(result.status).toBe('fail');
    });

    it('fails when every link is broken', async () => {
      expect((await run(links('/missing/a', '/gone/b'))).status).toBe('fail');
    });

    it('warns when some links are unverified and none is broken', async () => {
      const result = await run(links('/ok/a', '/forbidden/b'));
      expect(result.status).toBe('warn');
      expect(result.details).toEqual([
        detail(2, true, 'unverified', 403, 'http_status'),
      ]);
    });

    it('is not_checked when no link could be verified', async () => {
      const result = await run(links('/slow/a', '/forbidden/b'));
      expect(result.status).toBe('not_checked');
      expect(result.measured).toMatchObject({
        selectedLinkCount: 2,
        availableLinkCount: 0,
        brokenLinkCount: 0,
        unverifiedLinkCount: 2,
      });
    });

    it('lists broken links first, then unverified ones, each by position', async () => {
      const result = await run(
        links('/slow/a', '/missing/b', '/forbidden/c', '/gone/d'),
      );
      expect(result.details?.map((d) => [d.outcome, d.position])).toEqual([
        ['broken', 2],
        ['broken', 4],
        ['unverified', 1],
        ['unverified', 3],
      ]);
    });
  });

  describe('messages', () => {
    it.each([
      [
        'one available link',
        links('/ok'),
        'The only link on the page is available.',
      ],
      [
        'broken and unverified',
        links('/missing/a', '/slow/b', '/ok/c'),
        '1 of 3 links on the page is broken (404 or 410, confirmed with GET). 1 link could not be verified (for example a timeout, 403 or 5xx response), so it is not counted as broken. 1 is available.',
      ],
      [
        'several broken',
        links('/missing/a', '/gone/b', '/ok/c'),
        '2 of 3 links on the page are broken (404 or 410, confirmed with GET). 1 is available.',
      ],
      [
        'unverified only',
        links('/ok/a', '/forbidden/b', '/slow/c'),
        '2 of 3 links on the page could not be verified (for example a timeout, 403 or 5xx response); none is confirmed broken. A link that could not be verified is not necessarily broken. 1 is available.',
      ],
      [
        'none verified',
        links('/slow/a', '/forbidden/b'),
        'None of 2 links on the page could be verified (for example timeouts, 403 or 5xx responses), so no link is confirmed available or broken.',
      ],
    ])('%s', async (_label, html, message) => {
      expect((await run(html)).message).toBe(message);
    });

    it('adds the sample sentence to a failure', async () => {
      const hrefs = [
        '/missing/a',
        ...Array.from({ length: 59 }, (_, i) => `/ok/${i}`),
      ];
      expect((await run(links(...hrefs))).message).toBe(
        '1 of 50 links selected for checking is broken (404 or 410, confirmed with GET). 49 are available. The page has 60 unique links; internal links were selected first, and the other 10 were not checked.',
      );
    });
  });

  describe('privacy: no URL, host, path, query or anchor text in results or logs', () => {
    it('keeps every part of the URLs out of the result', async () => {
      const secret = 'unique-marker-link';
      const html = page(
        '<title>Page</title>',
        [
          `<a href="/missing/${secret}?token=${secret}#${secret}">${secret} text</a>`,
          `<a href="https://${secret}.example.org/slow/x?session=${secret}">x</a>`,
          `<a href="https://${secret}:pw@www.example.com/a">x</a>`,
          `<a href="/forbidden/users/${secret}@mail.example">x</a>`,
        ].join(''),
      );
      const json = JSON.stringify(await run(html));
      expect(json).not.toContain(secret);
      expect(json).not.toMatch(
        /example\.(com|org)|https?:|\/missing|token|session/,
      );
    });

    it('logs nothing', async () => {
      const spies = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map(
        (level) =>
          vi.spyOn(Logger.prototype, level).mockImplementation(() => {}),
      );
      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      await run(links('/missing/a?token=x', '/slow/b'));
      for (const spy of [...spies, consoleSpy])
        expect(spy).not.toHaveBeenCalled();
    });
  });

  describe('engine integration', () => {
    it('passes the engine validation for every status', async () => {
      const errorLog = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => {});
      const engine = new EngineService([
        createBrokenLinksCheck(fakeChecker().checker),
      ]);
      for (const status of [
        'pass',
        'warn',
        'fail',
        'not_applicable',
        'not_checked',
      ] as const) {
        const [result] = await engine.run({
          ...inputFor(fixture('broken_links', status), PAGE),
        });
        expect(result?.status).toBe(status);
      }
      expect(errorLog).not.toHaveBeenCalled();
    });

    it('always returns the same measured keys and a details list', async () => {
      const shape = async (html: string) => {
        const result = await run(html);
        return [
          Object.keys(result.measured).sort(),
          Array.isArray(result.details),
        ];
      };
      const expected = await shape(links('/ok'));
      expect(await shape(links('/missing/a'))).toEqual(expected);
      expect(await shape(page('<title>Page</title>'))).toEqual(expected);
    });
  });
});
