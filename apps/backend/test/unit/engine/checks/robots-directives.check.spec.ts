import { Logger } from '@nestjs/common';
import type { CheckResult, CheckStatus } from '@seo-audit/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MAX_DETAILS } from '../../../../src/engine/check.js';
import { robotsDirectivesCheck } from '../../../../src/engine/checks/robots-directives.check.js';
import { EngineService } from '../../../../src/engine/service/engine.service.js';
import {
  contextFor,
  fixture,
  inputFor,
  page,
} from '../../../support/engine-test-kit.js';

// robots_directives: robots/googlebot meta tags and X-Robots-Tag headers.
// Repeated X-Robots-Tag lines arrive joined with "\n" (SafeFetcher).

/** Runs the check on a page, with an optional X-Robots-Tag header value. */
function run(html: string, xRobotsTag?: string): CheckResult {
  const context = contextFor(html);
  const headers =
    xRobotsTag === undefined
      ? context.headers
      : { ...context.headers, 'x-robots-tag': xRobotsTag };
  const results = robotsDirectivesCheck.run({
    ...context,
    headers,
  }) as CheckResult[];
  expect(results).toHaveLength(1);
  return results[0];
}

/** A page with one meta tag per [name, content] pair, in <head>. */
function metas(...tags: [string, string][]): string {
  return page(
    '<title>Page</title>' +
      tags.map(([n, c]) => `<meta name="${n}" content="${c}">`).join(''),
  );
}

const EMPTY = page('<title>Page</title>');

/** Only the X-Robots-Tag header, on a page without robots meta tags. */
const header = (value: string) => run(EMPTY, value);

const detail = (
  directive: string,
  scope: string,
  source: 'meta' | 'header',
) => ({ directive, scope, source });

const restrictions = (noindex: boolean, nofollow: boolean) => ({
  noindex,
  nofollow,
});

const NO_DIRECTIVES =
  'The page declares no robots directives, so search engines may index it and follow its links.';
const ALLOWED =
  'The robots directives allow search engines to index the page and follow its links.';
const MAY_BE_INTENTIONAL = 'This may be intentional.';
const CONTRADICTORY =
  'The page also declares contradictory directives; the more restrictive one applies.';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('robotsDirectivesCheck', () => {
  it('declares robots_directives and returns one result for it', () => {
    expect(robotsDirectivesCheck.ids).toEqual(['robots_directives']);
    expect(run(fixture('robots_directives', 'pass')).checkId).toBe(
      'robots_directives',
    );
  });

  describe('fixtures: one per status', () => {
    it.each<CheckStatus>(['pass', 'warn'])('%s', (status) => {
      expect(run(fixture('robots_directives', status)).status).toBe(status);
    });
  });

  describe('pass: indexing and following allowed', () => {
    it('passes when no directive is declared (the default allows both)', () => {
      const result = run(EMPTY);
      expect(result.status).toBe('pass');
      expect(result.measured).toEqual({
        noindex: false,
        nofollow: false,
        contradictory: false,
        declarationCount: 0,
      });
      expect(result.details).toEqual([]);
      expect(result.message).toBe(NO_DIRECTIVES);
    });

    it.each([['index'], ['follow'], ['all'], ['index, follow']])(
      'passes for "%s"',
      (content) => {
        const result = run(metas(['robots', content]));
        expect(result.status).toBe('pass');
        expect(result.measured).toMatchObject({
          ...restrictions(false, false),
          contradictory: false,
        });
        expect(result.message).toBe(ALLOWED);
      },
    );

    it.each([
      ['nosnippet'],
      ['max-snippet:20'],
      ['max-image-preview:large'],
      ['noarchive'],
      ['unavailable_after: 2020-09-21'],
    ])('ignores the out-of-scope directive "%s"', (content) => {
      const result = run(metas(['robots', content]));
      expect(result.status).toBe('pass');
      expect(result.measured).toMatchObject({ declarationCount: 0 });
      expect(result.details).toEqual([]);
      expect(result.message).toBe(NO_DIRECTIVES);
    });
  });

  describe('warn: noindex / nofollow (may be intentional, never a fail)', () => {
    it.each([
      ['noindex', true, false],
      ['nofollow', false, true],
      ['noindex, nofollow', true, true],
      ['none', true, true],
    ])('"%s" in the robots meta tag', (content, noindex, nofollow) => {
      const result = run(metas(['robots', content]));
      expect(result.status).toBe('warn');
      expect(result.measured).toMatchObject(restrictions(noindex, nofollow));
    });

    it.each([
      ['noindex', 'not to index the page (noindex)'],
      ['nofollow', "not to follow the page's links (nofollow)"],
      [
        'noindex, nofollow',
        'not to index the page or follow its links (noindex, nofollow)',
      ],
      ['none', 'not to index the page or follow its links (noindex, nofollow)'],
    ])('describes generic "%s"', (content, phrase) => {
      expect(run(metas(['robots', content])).message).toBe(
        `Search engines are asked ${phrase}. ${MAY_BE_INTENTIONAL}`,
      );
    });

    it('keeps "none" as written in details', () => {
      expect(run(metas(['robots', 'none'])).details).toEqual([
        detail('none', 'generic', 'meta'),
      ]);
    });

    it('never fails, whatever the combination', () => {
      const result = run(
        metas(['robots', 'none'], ['googlebot', 'noindex, nofollow']),
        'none',
      );
      expect(result.status).toBe('warn');
    });
  });

  describe('meta tags', () => {
    it.each([
      ['an upper-case directive', 'robots', 'NOINDEX'],
      ['a mixed-case directive', 'robots', 'NoIndex'],
      ['an upper-case name', 'ROBOTS', 'noindex'],
      ['a name with spaces', ' robots ', 'noindex'],
      ['an upper-case crawler name', 'GoogleBot', 'noindex'],
    ])('matches %s', (_label, name, content) => {
      expect(run(metas([name, content])).measured).toMatchObject({
        noindex: true,
      });
    });

    it.each([
      ['no space after the comma', 'noindex,nofollow'],
      ['extra whitespace', '  noindex ,   nofollow  '],
      ['empty items', ',noindex,,nofollow,'],
    ])('parses a list with %s', (_label, content) => {
      const result = run(metas(['robots', content]));
      expect(result.measured).toMatchObject(restrictions(true, true));
      expect(result.details).toEqual([
        detail('noindex', 'generic', 'meta'),
        detail('nofollow', 'generic', 'meta'),
      ]);
    });

    it('reads several meta tags', () => {
      const result = run(metas(['robots', 'noindex'], ['robots', 'nofollow']));
      expect(result.measured).toMatchObject(restrictions(true, true));
      expect(result.measured.declarationCount).toBe(2);
    });

    it.each([
      ['an empty content', metas(['robots', ''])],
      ['a whitespace-only content', metas(['robots', '   '])],
      ['no content attribute', page('<title>Page</title><meta name="robots">')],
    ])('declares nothing with %s', (_label, html) => {
      const result = run(html);
      expect(result.status).toBe('pass');
      expect(result.measured.declarationCount).toBe(0);
    });

    it('deduplicates the same directive from the same scope and source', () => {
      const result = run(
        metas(['robots', 'noindex, noindex'], ['ROBOTS', 'NOINDEX']),
      );
      expect(result.measured.declarationCount).toBe(1);
      expect(result.details).toEqual([detail('noindex', 'generic', 'meta')]);
    });

    it('reads a meta tag in <body> (Google respects it there)', () => {
      const html = page(
        '<title>Page</title>',
        '<meta name="robots" content="noindex">',
      );
      expect(run(html).measured).toMatchObject({ noindex: true });
    });

    it.each([
      [
        'in <head>',
        page(
          '<title>Page</title><template><meta name="robots" content="noindex"></template>',
        ),
      ],
      [
        'in <body>',
        page(
          '<title>Page</title>',
          '<template><div><meta name="robots" content="noindex"></div></template>',
        ),
      ],
    ])('ignores a meta tag inside <template> %s', (_label, html) => {
      const result = run(html);
      expect(result.status).toBe('pass');
      expect(result.measured.declarationCount).toBe(0);
    });

    it('reads the googlebot meta tag as Googlebot-specific', () => {
      const result = run(metas(['googlebot', 'noindex']));
      expect(result.details).toEqual([detail('noindex', 'googlebot', 'meta')]);
      expect(result.message).toBe(
        `Googlebot is asked not to index the page (noindex). ${MAY_BE_INTENTIONAL}`,
      );
    });

    it.each([
      ['googlebot-news'],
      ['bingbot'],
      ['AdsBot-Google'],
      ['description'],
    ])('ignores the meta name "%s"', (name) => {
      const result = run(metas([name, 'noindex']));
      expect(result.status).toBe('pass');
      expect(result.measured.declarationCount).toBe(0);
    });

    it('ignores a crawler prefix inside meta content', () => {
      // Meta tags name the crawler in the name attribute, not in content.
      const result = run(metas(['robots', 'googlebot: noindex']));
      expect(result.status).toBe('pass');
      expect(result.measured.declarationCount).toBe(0);
    });
  });

  describe('X-Robots-Tag header', () => {
    it('reads a directive without a prefix as generic', () => {
      const result = header('noindex');
      expect(result.status).toBe('warn');
      expect(result.details).toEqual([detail('noindex', 'generic', 'header')]);
    });

    it.each([
      ['an upper-case value', 'NOINDEX'],
      ['an upper-case crawler prefix', 'GOOGLEBOT: noindex'],
    ])('matches %s', (_label, value) => {
      expect(header(value).measured).toMatchObject({ noindex: true });
    });

    it('finds the header whatever the case of its name', () => {
      const context = contextFor(EMPTY);
      const [result] = robotsDirectivesCheck.run({
        ...context,
        headers: { 'X-Robots-Tag': 'noindex' },
      }) as CheckResult[];
      expect(result.measured).toMatchObject({ noindex: true });
    });

    it('applies a crawler prefix to every directive after it on the line', () => {
      const result = header('googlebot: noindex, nofollow');
      expect(result.details).toEqual([
        detail('noindex', 'googlebot', 'header'),
        detail('nofollow', 'googlebot', 'header'),
      ]);
      expect(result.message).toBe(
        `Googlebot is asked not to index the page or follow its links (noindex, nofollow). ${MAY_BE_INTENTIONAL}`,
      );
    });

    it('accepts a prefix without a space after the colon', () => {
      expect(header('googlebot:noindex').details).toEqual([
        detail('noindex', 'googlebot', 'header'),
      ]);
    });

    it.each([
      ['bingbot: noindex'],
      ['bingbot: noindex, nofollow'],
      ['googlebot-news: noindex'],
      ['otherbot: none'],
    ])(
      'ignores "%s" (unsupported crawler), never reading it as generic',
      (value) => {
        const result = header(value);
        expect(result.status).toBe('pass');
        expect(result.measured.declarationCount).toBe(0);
      },
    );

    it('ignores a prefix literally named "generic"', () => {
      expect(header('generic: noindex').status).toBe('pass');
    });

    it('switches scope at each prefix on one line', () => {
      const result = header('googlebot: noindex, bingbot: nofollow');
      expect(result.details).toEqual([
        detail('noindex', 'googlebot', 'header'),
      ]);
      expect(result.measured).toMatchObject(restrictions(true, false));
    });

    it('starts each header line generic again', () => {
      // Two X-Robots-Tag lines, joined with "\n" by SafeFetcher.
      const result = header('bingbot: noindex, nofollow\nnoindex');
      expect(result.details).toEqual([detail('noindex', 'generic', 'header')]);
      expect(result.measured).toMatchObject(restrictions(true, false));
    });

    it.each([
      ['max-snippet:20, noindex'],
      ['max-snippet: 20, noindex'],
      ['max-image-preview:large, noindex'],
      ['max-video-preview:-1, noindex'],
      ['unavailable_after: 25 Jun 2010 15:00:00 PST, noindex'],
      // An RFC 850 date contains a comma: its second half is no prefix.
      ['unavailable_after: Friday, 25-Jun-10 15:00:00 PST, noindex'],
    ])('does not read the rule in "%s" as a crawler prefix', (value) => {
      expect(header(value).details).toEqual([
        detail('noindex', 'generic', 'header'),
      ]);
    });

    it('reads an unknown "name: value" as a crawler prefix (documented limitation)', () => {
      expect(header('foo:bar, noindex').status).toBe('pass');
    });

    it.each([[''], ['   '], [',,'], ['\n']])(
      'declares nothing for the value %j',
      (value) => {
        expect(header(value).measured.declarationCount).toBe(0);
      },
    );
  });

  describe('combining sources and crawlers', () => {
    it('separates generic and Googlebot-specific restrictions in the message', () => {
      // Google's own example: Googlebot applies noindex, nofollow.
      const result = run(
        metas(['robots', 'nofollow'], ['googlebot', 'noindex']),
      );
      expect(result.status).toBe('warn');
      expect(result.measured).toEqual({
        noindex: true,
        nofollow: true,
        contradictory: false,
        declarationCount: 2,
      });
      expect(result.details).toEqual([
        detail('nofollow', 'generic', 'meta'),
        detail('noindex', 'googlebot', 'meta'),
      ]);
      expect(result.message).toBe(
        "Search engines are asked not to follow the page's links (nofollow). Googlebot is additionally asked not to index the page (noindex). This may be intentional.",
      );
    });

    it('does not repeat a generic restriction for Googlebot', () => {
      const result = run(
        metas(['robots', 'noindex'], ['googlebot', 'noindex, nofollow']),
      );
      expect(result.message).toBe(
        `Search engines are asked not to index the page (noindex). Googlebot is additionally asked not to follow the page's links (nofollow). ${MAY_BE_INTENTIONAL}`,
      );
    });

    it('names only search engines when Googlebot adds nothing new', () => {
      const result = run(
        metas(['robots', 'noindex, nofollow'], ['googlebot', 'noindex']),
      );
      expect(result.message).toBe(
        `Search engines are asked not to index the page or follow its links (noindex, nofollow). ${MAY_BE_INTENTIONAL}`,
      );
    });

    it('combines a generic header with a Googlebot meta tag', () => {
      const result = run(metas(['googlebot', 'nofollow']), 'noindex');
      expect(result.details).toEqual([
        detail('nofollow', 'googlebot', 'meta'),
        detail('noindex', 'generic', 'header'),
      ]);
      expect(result.message).toBe(
        `Search engines are asked not to index the page (noindex). Googlebot is additionally asked not to follow the page's links (nofollow). ${MAY_BE_INTENTIONAL}`,
      );
    });

    it('keeps the same directive from the meta tag and the header apart', () => {
      const result = run(metas(['robots', 'noindex']), 'noindex');
      expect(result.measured.declarationCount).toBe(2);
      expect(result.details).toEqual([
        detail('noindex', 'generic', 'meta'),
        detail('noindex', 'generic', 'header'),
      ]);
    });
  });

  describe('contradictory directives (effective rules per crawler)', () => {
    it.each([
      [
        'index and noindex in one tag',
        metas(['robots', 'index, noindex']),
        undefined,
      ],
      [
        'follow and nofollow in one tag',
        metas(['robots', 'follow, nofollow']),
        undefined,
      ],
      ['all with nofollow', metas(['robots', 'all, nofollow']), undefined],
      ['meta index with header noindex', metas(['robots', 'index']), 'noindex'],
      [
        'generic noindex with Googlebot index',
        metas(['robots', 'noindex'], ['googlebot', 'index']),
        undefined,
      ],
      [
        'generic index with Googlebot noindex',
        metas(['robots', 'index']),
        'googlebot: noindex',
      ],
    ])('%s', (_label, html, xRobotsTag) => {
      const result = run(html, xRobotsTag);
      expect(result.status).toBe('warn');
      expect(result.measured.contradictory).toBe(true);
      expect(result.message).toContain(CONTRADICTORY);
      expect(result.message.endsWith(MAY_BE_INTENTIONAL)).toBe(true);
    });

    it('applies the more restrictive directive', () => {
      const result = run(metas(['robots', 'index, noindex']));
      expect(result.measured).toMatchObject(restrictions(true, false));
      expect(result.message).toBe(
        `Search engines are asked not to index the page (noindex). ${CONTRADICTORY} ${MAY_BE_INTENTIONAL}`,
      );
    });

    it('ignores index from an unsupported crawler', () => {
      const result = run(metas(['robots', 'noindex']), 'bingbot: index');
      expect(result.measured.contradictory).toBe(false);
    });

    it('does not treat noindex with follow as contradictory', () => {
      expect(
        run(metas(['robots', 'noindex, follow'])).measured.contradictory,
      ).toBe(false);
    });
  });

  describe(`details: at most MAX_DETAILS (${MAX_DETAILS}), every declaration counted`, () => {
    // Every supported directive × scope × source: 6 × 2 × 2 = 24 distinct.
    const ALL = 'index, follow, all, noindex, nofollow, none';
    const crowded = () =>
      metas(
        ...Array.from({ length: 30 }, (): [string, string] => ['robots', ALL]),
        ['googlebot', ALL],
      );

    it('counts all distinct declarations and stays within the limit', () => {
      const result = run(crowded(), `${ALL}\ngooglebot: ${ALL}`);
      expect(result.measured.declarationCount).toBe(24);
      expect(result.details).toHaveLength(24);
      expect(result.details?.length).toBeLessThanOrEqual(MAX_DETAILS);
    });

    it('passes the engine validation on a crowded page', async () => {
      const errorLog = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => {});
      const engine = new EngineService([robotsDirectivesCheck]);
      const input = inputFor(crowded());

      const [result] = await engine.run({
        ...input,
        headers: {
          ...input.headers,
          'x-robots-tag': `${ALL}\ngooglebot: ${ALL}`,
        },
      });

      expect(result?.status).toBe('warn');
      expect(result?.measured.declarationCount).toBe(24);
      expect(errorLog).not.toHaveBeenCalled();
    });
  });

  it('always returns the same measured keys and a details list', () => {
    const shape = (result: CheckResult) => [
      Object.keys(result.measured).sort(),
      Array.isArray(result.details),
    ];
    const expected = shape(run(EMPTY));
    expect(shape(run(metas(['robots', 'noindex'])))).toEqual(expected);
    expect(shape(header('googlebot: none'))).toEqual(expected);
  });

  it('never puts meta content or header values into the result', () => {
    const secret = 'unique-marker-robots';
    const result = run(
      metas(['robots', `noindex, ${secret}, max-snippet:${secret}`]),
      `${secret}: nofollow\nnofollow, ${secret}`,
    );
    expect(JSON.stringify(result)).not.toContain(secret);
  });
});
