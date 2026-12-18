import { Logger } from '@nestjs/common';
import type { CheckResult, CheckStatus } from '@seo-audit/shared';
import { load } from 'cheerio';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MAX_DETAILS } from '../../../../src/engine/check.js';
import { imgAltCheck } from '../../../../src/engine/checks/img-alt.check.js';
import { EngineService } from '../../../../src/engine/service/engine.service.js';
import {
  contextFor,
  fixture,
  inputFor,
  page,
} from '../../../support/engine-test-kit.js';

// img_alt_presence: a missing alt is a warn; an empty alt is valid
// (decorative images) and only counted.

/** Runs the check and returns its only result. */
function run(html: string): CheckResult {
  const results = imgAltCheck.run(contextFor(html)) as CheckResult[];
  expect(results).toHaveLength(1);
  return results[0];
}

const bodyPage = (body: string) => page('<title>Page</title>', body);

const counts = (
  imageCount: number,
  missingAltCount: number,
  emptyAltCount: number,
) => ({ imageCount, missingAltCount, emptyAltCount });

const missing = (position: number) => ({ position, issue: 'missing_alt' });

const ADVICE =
  'Images that convey information need alt text; decorative images need an empty alt="".';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('imgAltCheck', () => {
  it('declares img_alt_presence and returns one result for it', () => {
    expect(imgAltCheck.ids).toEqual(['img_alt_presence']);
    expect(run(fixture('img_alt_presence', 'pass')).checkId).toBe(
      'img_alt_presence',
    );
  });

  describe('fixtures: one per status', () => {
    it.each<CheckStatus>(['pass', 'warn', 'not_applicable'])('%s', (status) => {
      expect(run(fixture('img_alt_presence', status)).status).toBe(status);
    });

    it('warn fixture: 2 of 5 images without alt, at positions 2 and 4', () => {
      const result = run(fixture('img_alt_presence', 'warn'));
      expect(result.measured).toEqual(counts(5, 2, 1));
      expect(result.details).toEqual([missing(2), missing(4)]);
    });

    it('pass fixture: one decorative image with an empty alt', () => {
      expect(run(fixture('img_alt_presence', 'pass')).measured).toEqual(
        counts(3, 0, 1),
      );
    });
  });

  describe('statuses', () => {
    it('is not_applicable without images', () => {
      const result = run(bodyPage('<p>Text</p>'));
      expect(result.status).toBe('not_applicable');
      expect(result.measured).toEqual(counts(0, 0, 0));
      expect(result.details).toEqual([]);
      expect(result.message).toBe('The page has no images.');
    });

    it.each([
      [
        'all alts with text',
        '<img src="a" alt="A"><img src="b" alt="B">',
        counts(2, 0, 0),
      ],
      [
        'all alts empty',
        '<img src="a" alt=""><img src="b" alt="">',
        counts(2, 0, 2),
      ],
      [
        'text and empty alts',
        '<img src="a" alt="A"><img src="b" alt="">',
        counts(2, 0, 1),
      ],
    ])('passes with %s', (_label, body, measured) => {
      const result = run(bodyPage(body));
      expect(result.status).toBe('pass');
      expect(result.measured).toEqual(measured);
      expect(result.details).toEqual([]);
    });

    it.each([
      [
        'one image without alt',
        '<img src="a" alt="A"><img src="b">',
        counts(2, 1, 0),
        [missing(2)],
      ],
      [
        'every image without alt',
        '<img src="a"><img src="b">',
        counts(2, 2, 0),
        [missing(1), missing(2)],
      ],
    ])('warns with %s', (_label, body, measured, details) => {
      const result = run(bodyPage(body));
      expect(result.status).toBe('warn');
      expect(result.measured).toEqual(measured);
      expect(result.details).toEqual(details);
    });

    it('never fails', () => {
      expect(run(bodyPage('<img src="a">'.repeat(100))).status).toBe('warn');
    });
  });

  describe('empty alt: counted, never a warning', () => {
    it.each([
      ['alt=""', '<img src="a" alt="">'],
      ['alt without a value', '<img src="a" alt>'],
      ['whitespace only', '<img src="a" alt="   ">'],
      ['a no-break space', '<img src="a" alt="&nbsp;">'],
      ['a line break', '<img src="a" alt="\n">'],
    ])('%s', (_label, body) => {
      const result = run(bodyPage(body));
      expect(result.status).toBe('pass');
      expect(result.measured).toEqual(counts(1, 0, 1));
    });

    it('reads an upper-case ALT attribute (the parser lowercases it)', () => {
      expect(run(bodyPage('<IMG SRC="a" ALT="A">')).measured).toEqual(
        counts(1, 0, 0),
      );
    });
  });

  describe('a missing alt is a warning whatever the ARIA attributes', () => {
    it.each([
      ['role="presentation"'],
      ['role="none"'],
      ['aria-hidden="true"'],
      ['aria-label="Label"'],
    ])('<img %s> without alt', (attribute) => {
      const result = run(bodyPage(`<img src="a" ${attribute}>`));
      expect(result.status).toBe('warn');
      expect(result.measured).toEqual(counts(1, 1, 0));
    });
  });

  describe('positions', () => {
    it('numbers images 1-based in document order across nested elements', () => {
      const html = bodyPage(
        '<header><img src="a"></header><main><section><img src="b" alt="B"><div><img src="c"></div></section></main>',
      );
      expect(run(html).details).toEqual([missing(1), missing(3)]);
    });

    it('does not count template images when numbering', () => {
      const html = bodyPage(
        '<img src="a"><img src="b" alt="B"><template><img src="t"></template><img src="c">',
      );
      const result = run(html);
      expect(result.measured).toEqual(counts(3, 2, 0));
      expect(result.details).toEqual([missing(1), missing(3)]);
    });
  });

  describe('which elements count as images', () => {
    it.each([
      ['loading="lazy"', '<img src="a" loading="lazy">'],
      ['data-src without src', '<img data-src="a">'],
      ['srcset only', '<img srcset="a 1x, b 2x">'],
      ['a 1×1 tracking pixel', '<img src="p.gif" width="1" height="1">'],
      ['a hidden image', '<img src="a" hidden>'],
      ['an image hidden with CSS', '<img src="a" style="display:none">'],
      ['the old <image> tag (parsed as <img>)', '<image src="a">'],
    ])('counts %s', (_label, body) => {
      expect(run(bodyPage(body)).measured).toEqual(counts(1, 1, 0));
    });

    it('counts an <img> inside <picture> once', () => {
      const html = bodyPage(
        '<picture><source srcset="a.webp"><source srcset="a.avif"><img src="a.jpg" alt="A"></picture>',
      );
      expect(run(html).measured).toEqual(counts(1, 0, 0));
    });

    it('counts an <img> written in <head> (the parser moves it)', () => {
      const html = page('<title>Page</title><img src="a">');
      expect(run(html).measured).toEqual(counts(1, 1, 0));
    });

    it.each([
      ['inline <svg>', '<svg><circle r="1"/></svg>'],
      ['an SVG <image>', '<svg><image href="a.png"/></svg>'],
      [
        'a CSS background image',
        '<div style="background-image:url(a.png)"></div>',
      ],
      ['<input type="image">', '<input type="image" src="a.png">'],
      ['<object>', '<object data="a.png"></object>'],
      [
        '<img> as text in <script>',
        '<script>const s = "<img src=a>";</script>',
      ],
      ['<img> as text in <textarea>', '<textarea><img src="a"></textarea>'],
    ])('does not count %s', (_label, body) => {
      const result = run(bodyPage(body));
      expect(result.status).toBe('not_applicable');
      expect(result.measured).toEqual(counts(0, 0, 0));
    });
  });

  describe('<template> and <noscript> images are ignored', () => {
    it('ignores a template image without alt', () => {
      const result = run(
        bodyPage('<img src="a" alt="A"><template><img src="t"></template>'),
      );
      expect(result.status).toBe('pass');
      expect(result.measured).toEqual(counts(1, 0, 0));
    });

    it('ignores an image nested deeper inside a template', () => {
      const html = bodyPage(
        '<template><section><div><img src="t"></div></section></template>',
      );
      expect(run(html).status).toBe('not_applicable');
    });

    it('is not_applicable when the only image is in a template', () => {
      expect(
        run(bodyPage('<template><img src="t" alt="T"></template>')).status,
      ).toBe('not_applicable');
    });

    it('ignores a lazy-loading <noscript> fallback', () => {
      // A common pattern: the same image again for browsers without JS.
      const html = bodyPage(
        '<img data-src="a.jpg" alt="A" loading="lazy"><noscript><img src="a.jpg"></noscript>',
      );
      const result = run(html);
      expect(result.status).toBe('pass');
      expect(result.measured).toEqual(counts(1, 0, 0));
    });

    it('ignores <noscript> images even when parsed as elements', () => {
      // With scripting disabled, the parser builds <noscript> content as
      // elements; the check must still skip it.
      const html = bodyPage(
        '<img src="a" alt="A"><noscript><div><img src="n"></div></noscript>',
      );
      const $ = load(html, { scriptingEnabled: false });
      expect($('noscript img')).toHaveLength(1);
      const [result] = imgAltCheck.run({
        ...contextFor(html),
        $,
      }) as CheckResult[];
      expect(result.measured).toEqual(counts(1, 0, 0));
    });
  });

  describe('messages', () => {
    it.each([
      [
        'one image with alt text',
        '<img src="a" alt="A">',
        'The image has an alt attribute.',
      ],
      [
        'one image with an empty alt',
        '<img src="a" alt="">',
        'The image has an empty alt attribute, which is correct if it is decorative.',
      ],
      [
        'several images with alt text',
        '<img src="a" alt="A"><img src="b" alt="B">',
        'All 2 images have an alt attribute.',
      ],
      [
        'several images, one empty alt',
        '<img src="a" alt="A"><img src="b" alt="">',
        'All 2 images have an alt attribute; 1 of them is empty, which is correct for decorative images.',
      ],
      [
        'several images, several empty alts',
        '<img src="a" alt="A"><img src="b" alt=""><img src="c" alt=" ">',
        'All 3 images have an alt attribute; 2 of them are empty, which is correct for decorative images.',
      ],
      [
        'one image without alt',
        '<img src="a">',
        `The image has no alt attribute. ${ADVICE}`,
      ],
      [
        'one of several images without alt',
        '<img src="a"><img src="b" alt="B"><img src="c" alt="C">',
        `1 of the 3 images has no alt attribute. ${ADVICE}`,
      ],
      [
        'several images without alt',
        '<img src="a"><img src="b"><img src="c" alt="C">',
        `2 of the 3 images have no alt attribute. ${ADVICE}`,
      ],
    ])('%s', (_label, body, message) => {
      expect(run(bodyPage(body)).message).toBe(message);
    });
  });

  describe(`details: at most MAX_DETAILS (${MAX_DETAILS}), every missing alt counted`, () => {
    const withoutAlt = (n: number) => bodyPage('<img src="a">'.repeat(n));

    it('lists all missing alts up to the limit', () => {
      const result = run(withoutAlt(MAX_DETAILS));
      expect(result.measured).toMatchObject({ missingAltCount: MAX_DETAILS });
      expect(result.details).toHaveLength(MAX_DETAILS);
    });

    it('counts all 60 missing alts but lists only the first 50', () => {
      const result = run(withoutAlt(60));
      expect(result.measured).toEqual(counts(60, 60, 0));
      expect(result.details).toHaveLength(MAX_DETAILS);
      expect(result.details?.[0]).toEqual(missing(1));
      expect(result.details?.at(-1)).toEqual(missing(MAX_DETAILS));
      expect(result.message).toBe(
        `60 of the 60 images have no alt attribute. ${ADVICE}`,
      );
    });

    it('passes the engine validation with more missing alts than the limit', async () => {
      const errorLog = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => {});
      const engine = new EngineService([imgAltCheck]);

      const [result] = await engine.run(inputFor(withoutAlt(200)));

      expect(result?.status).toBe('warn');
      expect(result?.details).toHaveLength(MAX_DETAILS);
      expect(errorLog).not.toHaveBeenCalled();
    });
  });

  it('always returns the same measured keys and a details list', () => {
    const shape = (html: string) => {
      const result = run(html);
      return [
        Object.keys(result.measured).sort(),
        Array.isArray(result.details),
      ];
    };
    const expected = shape(bodyPage('<img src="a" alt="A">'));
    expect(shape(bodyPage('<img src="a">'))).toEqual(expected);
    expect(shape(bodyPage(''))).toEqual(expected);
  });

  it('never puts image URLs or alt text into the result', () => {
    const secret = 'unique-marker-image';
    const result = run(
      bodyPage(
        `<img src="/${secret}.jpg" alt="${secret}" title="${secret}"><img src="https://cdn.example.com/${secret}.png" srcset="${secret}.webp 2x">`,
      ),
    );
    expect(JSON.stringify(result)).not.toContain(secret);
  });
});
