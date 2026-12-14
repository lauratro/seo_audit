import type { CheckId, CheckResult, CheckStatus } from '@seo-audit/shared';
import { describe, expect, it } from 'vitest';

import { metaDescriptionCheck } from '../../../../src/engine/checks/meta-description.check.js';
import {
  contextFor,
  fixture,
  page,
  resultFor,
} from '../../../support/engine-test-kit.js';

function run(html: string): CheckResult[] {
  return metaDescriptionCheck.run(contextFor(html)) as CheckResult[];
}

function statusOf(html: string, checkId: CheckId): CheckStatus {
  return resultFor(run(html), checkId).status;
}

const descriptionPage = (content: string) =>
  page(`<meta name="description" content="${content}">`);

describe('metaDescriptionCheck', () => {
  it('declares its two CheckIds and returns one result for each', () => {
    expect(metaDescriptionCheck.ids).toEqual([
      'meta_description_presence',
      'meta_description_length',
    ]);
    const ids = run(fixture('meta_description_presence', 'pass')).map(
      (r) => r.checkId,
    );
    expect(ids).toEqual(metaDescriptionCheck.ids);
  });

  describe('fixtures: one per status', () => {
    it.each<[CheckId, CheckStatus]>([
      ['meta_description_presence', 'pass'],
      ['meta_description_presence', 'warn'],
      ['meta_description_length', 'pass'],
      ['meta_description_length', 'warn'],
      ['meta_description_length', 'not_applicable'],
    ])('%s → %s', (checkId, status) => {
      expect(statusOf(fixture(checkId, status), checkId)).toBe(status);
    });
  });

  describe('meta_description_presence', () => {
    it.each([
      ['missing', page(''), 0],
      ['empty', descriptionPage(''), 1],
      ['whitespace only', descriptionPage('  \n  '), 1],
      ['without a content attribute', page('<meta name="description">'), 1],
    ])('warns (never fails) when the description is %s', (_l, html, count) => {
      const presence = resultFor(run(html), 'meta_description_presence');
      expect(presence.status).toBe('warn');
      expect(presence.measured).toEqual({ count });
      expect(statusOf(html, 'meta_description_length')).toBe('not_applicable');
    });

    it('matches the name attribute case-insensitively', () => {
      const html = page('<meta NAME="Description" content="Shoes">');
      expect(statusOf(html, 'meta_description_presence')).toBe('pass');
    });

    it('ignores other meta names, e.g. og:description', () => {
      const html = page('<meta property="og:description" content="Shoes">');
      expect(statusOf(html, 'meta_description_presence')).toBe('warn');
    });

    it('ignores a description meta element outside <head>', () => {
      const html = page('', '<p>Text</p><meta name="description" content="x">');
      expect(statusOf(html, 'meta_description_presence')).toBe('warn');
    });
  });

  describe('duplicate description elements', () => {
    it('uses the first one and reports the count', () => {
      const html = page(
        '<meta name="description" content="Short."><meta name="description" content="Another description">',
      );
      const results = run(html);
      expect(resultFor(results, 'meta_description_presence').measured).toEqual({
        count: 2,
      });
      expect(resultFor(results, 'meta_description_length').measured).toEqual({
        length: 6,
      });
    });

    it('warns when the first one is empty, even if a later one has text', () => {
      const html = page(
        '<meta name="description" content=""><meta name="description" content="Text">',
      );
      expect(statusOf(html, 'meta_description_presence')).toBe('warn');
    });
  });

  describe('meta_description_length (70–160 code points)', () => {
    it.each([
      [69, 'warn'],
      [70, 'pass'],
      [160, 'pass'],
      [161, 'warn'],
    ])('%i characters → %s', (length, status) => {
      const html = descriptionPage('a'.repeat(length));
      const descriptionLength = resultFor(run(html), 'meta_description_length');
      expect(descriptionLength.status).toBe(status);
      expect(descriptionLength.measured).toEqual({ length });
    });

    it('measures the text after collapsing whitespace and decoding entities', () => {
      // "Shoes & Boots" after normalization: 13 code points.
      const html = descriptionPage('  Shoes\n  &amp;  Boots ');
      expect(resultFor(run(html), 'meta_description_length').measured).toEqual({
        length: 13,
      });
    });

    it('counts code points, not UTF-16 units', () => {
      const html = descriptionPage('😀'.repeat(70));
      const descriptionLength = resultFor(run(html), 'meta_description_length');
      expect(descriptionLength.measured).toEqual({ length: 70 });
      expect(descriptionLength.status).toBe('pass');
    });
  });

  it('never puts the description text into results', () => {
    const secret = 'Unique-Marker-Description-Text';
    expect(JSON.stringify(run(descriptionPage(secret)))).not.toContain(secret);
  });
});
