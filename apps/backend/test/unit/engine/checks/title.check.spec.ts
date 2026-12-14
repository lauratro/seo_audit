import type { CheckId, CheckResult, CheckStatus } from '@seo-audit/shared';
import { describe, expect, it } from 'vitest';

import { titleCheck } from '../../../../src/engine/checks/title.check.js';
import {
  contextFor,
  fixture,
  page,
  resultFor,
} from '../../../support/engine-test-kit.js';

function run(html: string): CheckResult[] {
  return titleCheck.run(contextFor(html)) as CheckResult[];
}

function statusOf(html: string, checkId: CheckId): CheckStatus {
  return resultFor(run(html), checkId).status;
}

const titlePage = (title: string) => page(`<title>${title}</title>`);

describe('titleCheck', () => {
  it('declares its three CheckIds and returns one result for each', () => {
    expect(titleCheck.ids).toEqual([
      'title_presence',
      'title_length',
      'title_pixel_width',
    ]);
    const ids = run(fixture('title_presence', 'pass')).map((r) => r.checkId);
    expect(ids).toEqual(titleCheck.ids);
  });

  describe('fixtures: one per status', () => {
    it.each<[CheckId, CheckStatus]>([
      ['title_presence', 'pass'],
      ['title_presence', 'fail'],
      ['title_length', 'pass'],
      ['title_length', 'warn'],
      ['title_length', 'not_applicable'],
      ['title_pixel_width', 'pass'],
      ['title_pixel_width', 'warn'],
      ['title_pixel_width', 'not_applicable'],
    ])('%s → %s', (checkId, status) => {
      expect(statusOf(fixture(checkId, status), checkId)).toBe(status);
    });
  });

  describe('title_presence', () => {
    it.each([
      ['missing', page('')],
      ['empty', titlePage('')],
      ['whitespace only', titlePage(' \n\t ')],
      ['no-break spaces only', titlePage('&nbsp;&nbsp;')],
    ])('fails when the title is %s', (_label, html) => {
      const presence = resultFor(run(html), 'title_presence');
      expect(presence.status).toBe('fail');
      expect(presence.measured).toEqual({
        count: html.includes('<title>') ? 1 : 0,
      });
    });

    it('marks length and width not_applicable when there is no title text', () => {
      const results = run(titlePage('   '));
      expect(resultFor(results, 'title_length').status).toBe('not_applicable');
      expect(resultFor(results, 'title_pixel_width').status).toBe(
        'not_applicable',
      );
    });

    it('ignores an SVG <title> in the body', () => {
      const html = page(
        '',
        '<svg><title>An icon with a long name</title></svg>',
      );
      expect(statusOf(html, 'title_presence')).toBe('fail');
    });

    it('ignores a <title> the parser places in the body', () => {
      // A <title> after body content is not the document title.
      const html = page('', '<p>Text</p><title>Late title</title>');
      expect(statusOf(html, 'title_presence')).toBe('fail');
    });
  });

  describe('duplicate <title> elements', () => {
    it('uses the first title and reports the count', () => {
      const html = page(
        '<title>Home</title><title>A second title that is long enough to pass</title>',
      );
      const results = run(html);
      expect(resultFor(results, 'title_presence').measured).toEqual({
        count: 2,
      });
      // "Home" (4 characters) is measured, not the second title.
      expect(resultFor(results, 'title_length').measured).toEqual({
        length: 4,
      });
    });

    it('fails when the first title is empty, even if a later one has text', () => {
      const html = page('<title> </title><title>Second title</title>');
      expect(statusOf(html, 'title_presence')).toBe('fail');
    });
  });

  describe('title_length (30–60 code points)', () => {
    it.each([
      [29, 'warn'],
      [30, 'pass'],
      [60, 'pass'],
      [61, 'warn'],
    ])('%i characters → %s', (length, status) => {
      const html = titlePage('a'.repeat(length));
      const titleLength = resultFor(run(html), 'title_length');
      expect(titleLength.status).toBe(status);
      expect(titleLength.measured).toEqual({ length });
    });

    it('measures the text after collapsing whitespace and decoding entities', () => {
      // "Shoes & Boots" after normalization: 13 code points.
      const html = titlePage('  Shoes\n   &amp;   Boots  ');
      expect(resultFor(run(html), 'title_length').measured).toEqual({
        length: 13,
      });
    });

    it.each([
      ['😀', 1],
      ['日本語のタイトル', 8],
      ['Ünïcödé', 7],
    ])('counts %j as %i code points', (title, length) => {
      expect(resultFor(run(titlePage(title)), 'title_length').measured).toEqual(
        { length },
      );
    });
  });

  describe('title_pixel_width (≤ 580 px estimated)', () => {
    it('passes at exactly 580 px', () => {
      const width = resultFor(
        run(titlePage('x'.repeat(58))),
        'title_pixel_width',
      );
      expect(width.status).toBe('pass');
      expect(width.measured).toEqual({ widthPx: 580 });
    });

    it('warns above 580 px', () => {
      // 580 px + "l" (222 units = 4.44 px)
      const width = resultFor(
        run(titlePage(`${'x'.repeat(58)}l`)),
        'title_pixel_width',
      );
      expect(width.status).toBe('warn');
      expect(width.measured).toEqual({ widthPx: 584.44 });
    });

    it('warns just above 580 px and reports the same fractional width', () => {
      // Regression: 54 × "x" (500) + 3 × "A" (667) = 29001 units = 580.02 px
      // was a warn reported as "580 px". Status, measured value and message
      // must all use the same width.
      const width = resultFor(
        run(titlePage(`${'x'.repeat(54)}AAA`)),
        'title_pixel_width',
      );
      expect(width.status).toBe('warn');
      expect(width.measured).toEqual({ widthPx: 580.02 });
      expect(width.message).toContain('580.02 px');
    });

    it('keeps two decimals for a fractional width that passes', () => {
      // "Hello" = 2278 units = 45.56 px
      const width = resultFor(run(titlePage('Hello')), 'title_pixel_width');
      expect(width.status).toBe('pass');
      expect(width.measured).toEqual({ widthPx: 45.56 });
      expect(width.message).toContain('45.56 px');
    });

    it('never fails, however wide the title is', () => {
      expect(statusOf(titlePage('W'.repeat(500)), 'title_pixel_width')).toBe(
        'warn',
      );
    });

    it('says the width is an estimate', () => {
      const width = resultFor(
        run(fixture('title_pixel_width', 'warn')),
        'title_pixel_width',
      );
      expect(width.message).toMatch(/estimate/i);
    });
  });

  it('never puts the title text into results', () => {
    const secret = 'Unique-Marker-Title-Text';
    const results = run(titlePage(secret));
    expect(JSON.stringify(results)).not.toContain(secret);
  });
});
