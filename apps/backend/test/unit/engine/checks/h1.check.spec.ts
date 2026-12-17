import type { CheckId, CheckResult, CheckStatus } from '@seo-audit/shared';
import { describe, expect, it } from 'vitest';

import { h1Check } from '../../../../src/engine/checks/h1.check.js';
import {
  contextFor,
  fixture,
  page,
  resultFor,
} from '../../../support/engine-test-kit.js';

function run(html: string): CheckResult[] {
  return h1Check.run(contextFor(html)) as CheckResult[];
}

function statusOf(html: string, checkId: CheckId): CheckStatus {
  return resultFor(run(html), checkId).status;
}

const bodyPage = (body: string) => page('<title>Page</title>', body);

describe('h1Check', () => {
  it('declares its two CheckIds and returns one result for each', () => {
    expect(h1Check.ids).toEqual(['h1_presence', 'h1_multiple']);
    const ids = run(fixture('h1_presence', 'pass')).map((r) => r.checkId);
    expect(ids).toEqual(h1Check.ids);
  });

  describe('fixtures: one per status', () => {
    it.each<[CheckId, CheckStatus]>([
      ['h1_presence', 'pass'],
      ['h1_presence', 'warn'],
      ['h1_multiple', 'pass'],
      ['h1_multiple', 'info'],
      ['h1_multiple', 'not_applicable'],
    ])('%s → %s', (checkId, status) => {
      expect(statusOf(fixture(checkId, status), checkId)).toBe(status);
    });
  });

  describe('h1_presence', () => {
    it.each([
      ['missing', bodyPage('<h2>Sub</h2>'), 0, 0],
      ['empty', bodyPage('<h1></h1>'), 0, 1],
      ['whitespace only', bodyPage('<h1> \n </h1>'), 0, 1],
      ['no-break spaces only', bodyPage('<h1>&nbsp;</h1>'), 0, 1],
      [
        'an image without text',
        bodyPage('<h1><img src="logo.png" alt="Acme"></h1>'),
        0,
        1,
      ],
    ])(
      'warns (never fails) when the h1 is %s',
      (_l, html, count, emptyCount) => {
        const presence = resultFor(run(html), 'h1_presence');
        expect(presence.status).toBe('warn');
        expect(presence.measured).toEqual({ count, emptyCount });
      },
    );

    it('passes with text inside nested elements', () => {
      const html = bodyPage('<h1><a href="/"><span>Acme</span> shoes</a></h1>');
      expect(statusOf(html, 'h1_presence')).toBe('pass');
    });
  });

  describe('h1_multiple', () => {
    it.each([
      ['no h1', bodyPage(''), 'not_applicable'],
      [
        'only empty h1 elements',
        bodyPage('<h1></h1><h1> </h1>'),
        'not_applicable',
      ],
      ['one h1', bodyPage('<h1>One</h1>'), 'pass'],
      [
        'one h1 with text and one empty',
        bodyPage('<h1>One</h1><h1> </h1>'),
        'pass',
      ],
      ['two h1 with text', bodyPage('<h1>One</h1><h1>Two</h1>'), 'info'],
      [
        'three h1 with text',
        bodyPage('<h1>1</h1><h1>2</h1><h1>3</h1>'),
        'info',
      ],
    ])('%s → %s', (_label, html, status) => {
      expect(statusOf(html, 'h1_multiple')).toBe(status);
    });

    it('reports the counts of h1 elements with and without text', () => {
      const html = bodyPage('<h1>One</h1><h1>Two</h1><h1></h1>');
      expect(resultFor(run(html), 'h1_multiple').measured).toEqual({
        count: 2,
        emptyCount: 1,
      });
    });

    it('is never a warn or fail: multiple h1 elements are allowed', () => {
      const html = bodyPage('<h1>1</h1>'.repeat(20));
      expect(statusOf(html, 'h1_multiple')).toBe('info');
    });
  });

  describe('messages refer to h1 headings with text', () => {
    // Empty h1 elements are not counted, so every message says "with text".
    it.each([
      [
        'no h1',
        bodyPage(''),
        'The page has no <h1> heading with text.',
        'There is no <h1> heading with text.',
      ],
      [
        'only empty h1 elements',
        bodyPage('<h1></h1><h1> </h1>'),
        'The page has no <h1> heading with text; 2 <h1> elements are empty.',
        'There is no <h1> heading with text.',
      ],
      [
        'one h1 with text and one empty',
        bodyPage('<h1>One</h1><h1></h1>'),
        'The page has an <h1> heading with text.',
        'The page has one <h1> heading with text.',
      ],
      [
        'two h1 with text',
        bodyPage('<h1>One</h1><h1>Two</h1>'),
        'The page has an <h1> heading with text.',
        'The page has 2 <h1> headings with text.',
      ],
    ])('%s', (_label, html, presenceMessage, multipleMessage) => {
      const results = run(html);
      expect(resultFor(results, 'h1_presence').message).toBe(presenceMessage);
      expect(resultFor(results, 'h1_multiple').message).toBe(multipleMessage);
    });

    it('uses the singular for one empty h1 element', () => {
      expect(resultFor(run(bodyPage('<h1></h1>')), 'h1_presence').message).toBe(
        'The page has no <h1> heading with text; 1 <h1> element is empty.',
      );
    });
  });

  describe('<h1> inside <template> (never rendered) is ignored', () => {
    // Same rule as heading_order: template content has no <html> ancestor.
    it('does not count a template h1 as present', () => {
      const html = bodyPage('<template><h1>Hidden</h1></template>');
      const results = run(html);
      expect(resultFor(results, 'h1_presence').status).toBe('warn');
      expect(resultFor(results, 'h1_presence').measured).toEqual({
        count: 0,
        emptyCount: 0,
      });
      expect(resultFor(results, 'h1_multiple').status).toBe('not_applicable');
    });

    it('does not count a template h1 as a second h1', () => {
      const html = bodyPage('<h1>One</h1><template><h1>Two</h1></template>');
      const multiple = resultFor(run(html), 'h1_multiple');
      expect(multiple.status).toBe('pass');
      expect(multiple.measured).toEqual({ count: 1, emptyCount: 0 });
    });

    it('does not count an empty template h1 as empty', () => {
      const html = bodyPage('<h1>One</h1><template><h1></h1></template>');
      expect(resultFor(run(html), 'h1_presence').measured).toEqual({
        count: 1,
        emptyCount: 0,
      });
    });

    it('ignores an h1 nested deeper inside a template', () => {
      const html = bodyPage(
        '<h1>One</h1><template><section><div><h1>Two</h1></div></section></template>',
      );
      expect(resultFor(run(html), 'h1_multiple').status).toBe('pass');
    });
  });

  it('never puts heading text into results', () => {
    const secret = 'Unique-Marker-Heading-Text';
    expect(JSON.stringify(run(bodyPage(`<h1>${secret}</h1>`)))).not.toContain(
      secret,
    );
  });
});
