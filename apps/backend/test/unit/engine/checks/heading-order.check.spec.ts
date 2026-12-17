import { Logger } from '@nestjs/common';
import type { CheckResult, CheckStatus } from '@seo-audit/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MAX_DETAILS } from '../../../../src/engine/check.js';
import { headingOrderCheck } from '../../../../src/engine/checks/heading-order.check.js';
import { EngineService } from '../../../../src/engine/service/engine.service.js';
import {
  contextFor,
  fixture,
  inputFor,
  page,
} from '../../../support/engine-test-kit.js';

// heading_order: a level is skipped when currentLevel > previousLevel + 1.
// measured holds the totals; details lists each skip (at most MAX_DETAILS).

/** Runs the check and returns its only result. */
function run(html: string): CheckResult {
  const results = headingOrderCheck.run(contextFor(html)) as CheckResult[];
  expect(results).toHaveLength(1);
  return results[0];
}

/** A page with one heading with text per level, in order, e.g. (1, 3). */
function headings(...levels: number[]): string {
  return page(
    '<title>Page</title>',
    levels.map((l, i) => `<h${l}>Heading ${i + 1}</h${l}>`).join(''),
  );
}

/** Expected measured values when no level is skipped. */
function noSkips(headingCount: number, emptyHeadingCount = 0) {
  return { headingCount, emptyHeadingCount, skipCount: 0 };
}

/** One expected detail: the skip ending at heading `position`. */
function skip(position: number, fromLevel: number, toLevel: number) {
  return { position, fromLevel, toLevel };
}

const RULE =
  'Each heading should be at most one level deeper than the one before it, e.g. h2 → h3.';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('headingOrderCheck', () => {
  it('declares heading_order and returns one result for it', () => {
    expect(headingOrderCheck.ids).toEqual(['heading_order']);
    expect(run(fixture('heading_order', 'pass')).checkId).toBe('heading_order');
  });

  describe('fixtures: one per status', () => {
    it.each<CheckStatus>(['pass', 'warn', 'not_applicable'])('%s', (status) => {
      expect(run(fixture('heading_order', status)).status).toBe(status);
    });

    it('warn fixture: 2 skips, at headings 2 and 5', () => {
      const result = run(fixture('heading_order', 'warn'));
      expect(result.measured).toEqual({
        headingCount: 5,
        emptyHeadingCount: 0,
        skipCount: 2,
      });
      expect(result.details).toEqual([skip(2, 1, 3), skip(5, 2, 4)]);
    });
  });

  describe('pass: no heading level is skipped', () => {
    it.each([
      ['straight down', [1, 2, 3]],
      ['the order starting again', [1, 2, 3, 2, 3]],
      ['going back up several levels', [1, 2, 3, 4, 2]],
      ['going back up to h1', [1, 2, 3, 1, 2]],
      ['the same level repeated', [1, 2, 2, 2]],
      ['every level h1 to h6', [1, 2, 3, 4, 5, 6]],
      ['no h1: starting at h2', [2, 3, 4]],
      ['no h1: starting deep, then going up', [4, 3, 2]],
      ['several h1 sections', [1, 2, 1, 2]],
    ])('%s (%j)', (_label, levels) => {
      const result = run(headings(...levels));
      expect(result.status).toBe('pass');
      expect(result.measured).toEqual(noSkips(levels.length));
      expect(result.details).toEqual([]);
      expect(result.message).toBe(
        `The ${levels.length} headings with text follow each other without skipping a level.`,
      );
    });

    it.each([[1], [3]])('a single h%i passes, whatever its level', (level) => {
      const result = run(headings(level));
      expect(result.status).toBe('pass');
      expect(result.measured).toEqual(noSkips(1));
      expect(result.details).toEqual([]);
      expect(result.message).toBe(
        'The page has one heading with text, so no heading level can be skipped.',
      );
    });
  });

  describe('warn: currentLevel > previousLevel + 1', () => {
    it.each([
      ['h1 → h3', [1, 3], [skip(2, 1, 3)]],
      ['h1 → h4', [1, 4], [skip(2, 1, 4)]],
      ['h1 → h6', [1, 6], [skip(2, 1, 6)]],
      ['a skip after going back up', [1, 2, 3, 2, 4], [skip(5, 2, 4)]],
      ['a skip without any h1', [2, 4], [skip(2, 2, 4)]],
      ['two skips', [1, 3, 2, 5], [skip(2, 1, 3), skip(4, 2, 5)]],
      [
        'three skips',
        [1, 3, 1, 3, 1, 3],
        [skip(2, 1, 3), skip(4, 1, 3), skip(6, 1, 3)],
      ],
    ])('%s (%j)', (_label, levels, details) => {
      const result = run(headings(...levels));
      expect(result.status).toBe('warn');
      expect(result.measured).toEqual({
        headingCount: levels.length,
        emptyHeadingCount: 0,
        skipCount: details.length,
      });
      expect(result.details).toEqual(details);
    });

    it('explains a single skip', () => {
      expect(run(headings(1, 3)).message).toBe(
        `The heading structure skips a level once: h1 is followed by h3. ${RULE}`,
      );
    });

    it('explains several skips with the first one', () => {
      expect(run(headings(1, 3, 2, 5)).message).toBe(
        `The heading structure skips levels 2 times; the first time, h1 is followed by h3. ${RULE}`,
      );
    });

    it('never fails, however large the skips', () => {
      expect(run(headings(1, 6, 1, 6, 1, 6)).status).toBe('warn');
    });
  });

  describe(`details: at most MAX_DETAILS (${MAX_DETAILS}), every skip counted`, () => {
    /** h1 → h3 repeated: one skip per pair, at headings 2, 4, 6, ... */
    const skipsTimes = (n: number) =>
      headings(...Array.from({ length: n }, () => [1, 3]).flat());

    it('lists all skips up to the limit', () => {
      const result = run(skipsTimes(MAX_DETAILS));
      expect(result.measured).toMatchObject({ skipCount: MAX_DETAILS });
      expect(result.details).toHaveLength(MAX_DETAILS);
    });

    it.each([MAX_DETAILS + 1, 200])(
      'counts all %i skips but lists only the first 50',
      (count) => {
        const result = run(skipsTimes(count));
        expect(result.status).toBe('warn');
        expect(result.measured).toEqual({
          headingCount: count * 2,
          emptyHeadingCount: 0,
          skipCount: count,
        });
        expect(result.details).toHaveLength(MAX_DETAILS);
        // The first skips in document order are kept.
        expect(result.details?.[0]).toEqual(skip(2, 1, 3));
        expect(result.details?.at(-1)).toEqual(skip(MAX_DETAILS * 2, 1, 3));
        expect(result.message).toBe(
          `The heading structure skips levels ${count} times; the first time, h1 is followed by h3. ${RULE}`,
        );
      },
    );

    it('passes the engine validation with more skips than the limit', async () => {
      // Regression guard: a list over the limit would make the engine mark
      // the check not_checked.
      const errorLog = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => {});
      const engine = new EngineService([headingOrderCheck]);

      const [result] = await engine.run(inputFor(skipsTimes(200)));

      expect(result?.status).toBe('warn');
      expect(result?.details).toHaveLength(MAX_DETAILS);
      expect(errorLog).not.toHaveBeenCalled();
    });
  });

  describe('not_applicable: no heading with text', () => {
    it('has no headings', () => {
      const result = run(page('<title>Page</title>', '<p>Text</p>'));
      expect(result.status).toBe('not_applicable');
      expect(result.measured).toEqual(noSkips(0));
      expect(result.details).toEqual([]);
      expect(result.message).toBe('The page has no headings with text.');
    });

    it('has only empty headings', () => {
      const html = page(
        '<title>Page</title>',
        '<h1></h1><h2> \n </h2><h3>&nbsp;</h3>',
      );
      const result = run(html);
      expect(result.status).toBe('not_applicable');
      expect(result.measured).toEqual(noSkips(0, 3));
      expect(result.message).toBe(
        'The page has no headings with text; 3 heading elements are empty.',
      );
    });

    it('uses the singular for one empty heading', () => {
      expect(run(page('<title>Page</title>', '<h2></h2>')).message).toBe(
        'The page has no headings with text; 1 heading element is empty.',
      );
    });
  });

  describe('which elements count as headings', () => {
    it('ignores empty headings for the order and counts them', () => {
      // h1 → (empty h2) → h3: the empty h2 is not shown, so h1 → h3 skips.
      // Positions count headings with text only: the h3 is heading 2.
      const result = run(
        page('<title>Page</title>', '<h1>A</h1><h2></h2><h3>B</h3>'),
      );
      expect(result.status).toBe('warn');
      expect(result.measured).toEqual({
        headingCount: 2,
        emptyHeadingCount: 1,
        skipCount: 1,
      });
      expect(result.details).toEqual([skip(2, 1, 3)]);
    });

    it('reads nested headings in document order', () => {
      const html = page(
        '<title>Page</title>',
        '<header><h1>A</h1></header><main><section><h2>B</h2><div><h3>C</h3></div></section></main><footer><h2>D</h2></footer>',
      );
      expect(run(html).measured).toEqual(noSkips(4));
    });

    it('ignores headings inside <template>, which are never rendered', () => {
      const html = page(
        '<title>Page</title>',
        '<h1>A</h1><template><h4>Hidden</h4></template><h2>B</h2>',
      );
      const result = run(html);
      expect(result.status).toBe('pass');
      expect(result.measured).toEqual(noSkips(2));
    });

    it('counts text inside nested elements', () => {
      const html = page(
        '<title>Page</title>',
        '<h1><a href="/"><span>A</span></a></h1><h2><em>B</em></h2>',
      );
      expect(run(html).measured).toEqual(noSkips(2));
    });

    it('reads uppercase tags (the parser lowercases them)', () => {
      const result = run(page('<title>Page</title>', '<H1>A</H1><H3>B</H3>'));
      expect(result.status).toBe('warn');
      expect(result.details).toEqual([skip(2, 1, 3)]);
    });

    it('does not treat <h7> or other elements as headings', () => {
      const html = page(
        '<title>Page</title>',
        '<h1>A</h1><h7>Not a heading</h7><p class="h3">B</p><h2>C</h2>',
      );
      expect(run(html).measured).toEqual(noSkips(2));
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
    const expected = shape(headings(1, 2));
    expect(shape(headings(1, 3))).toEqual(expected);
    expect(shape(page('<title>Page</title>', ''))).toEqual(expected);
  });

  it('never puts heading text into the result', () => {
    const secret = 'Unique-Marker-Heading-Text';
    const html = page(
      '<title>Page</title>',
      `<h1>${secret}</h1><h3>${secret}</h3>`,
    );
    expect(JSON.stringify(run(html))).not.toContain(secret);
  });
});
