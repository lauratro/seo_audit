import { Logger } from '@nestjs/common';
import type { CheckResult, CheckStatus } from '@seo-audit/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { initialRenderCheck } from '../../../../src/engine/checks/initial-render.check.js';
import { EngineService } from '../../../../src/engine/service/engine.service.js';
import { INITIAL_RENDER } from '../../../../src/engine/thresholds.js';
import {
  contextFor,
  fixture,
  inputFor,
  page,
} from '../../../support/engine-test-kit.js';

// initial_render: a heuristic on the initial HTML. warn only when the body
// text is short AND the text-to-HTML ratio is low; never fail.

/** Runs the check and returns its only result. */
function run(html: string): CheckResult {
  const results = initialRenderCheck.run(contextFor(html)) as CheckResult[];
  expect(results).toHaveLength(1);
  return results[0];
}

const bodyPage = (body: string) => page('<title>Page</title>', body);
const codePoints = (text: string) => [...text].length;

/**
 * A document whose body text has exactly `textLength` code points and whose
 * HTML has exactly `htmlLength` code points (padding in a comment, which is
 * not text).
 */
function withLengths(textLength: number, htmlLength: number): string {
  const shell = (padding: string) =>
    `<body><p>${'a'.repeat(textLength)}</p><!--${padding}--></body>`;
  const html = shell('x'.repeat(htmlLength - shell('').length));
  expect(html).toHaveLength(htmlLength);
  return html;
}

const TAIL =
  'The page may depend on JavaScript to display its main content. This is a heuristic based on the HTML response, not a rendering test.';
const NO_TEXT = `The initial HTML contains no text in the body. ${TAIL}`;

afterEach(() => {
  vi.restoreAllMocks();
});

describe('initialRenderCheck', () => {
  it('declares initial_render and returns one result for it', () => {
    expect(initialRenderCheck.ids).toEqual(['initial_render']);
    expect(run(fixture('initial_render', 'pass')).checkId).toBe(
      'initial_render',
    );
  });

  it('uses the documented thresholds', () => {
    expect(INITIAL_RENDER).toEqual({
      minTextLength: 150,
      minTextRatioPercent: 5,
    });
  });

  describe('fixtures: one per status', () => {
    it.each<CheckStatus>(['pass', 'warn'])('%s', (status) => {
      expect(run(fixture('initial_render', status)).status).toBe(status);
    });

    it('warn fixture: a React app shell with no body text', () => {
      const html = fixture('initial_render', 'warn');
      const result = run(html);
      expect(result.measured).toEqual({
        htmlLength: codePoints(html),
        textLength: 0,
        textRatio: 0,
      });
      expect(result.message).toBe(NO_TEXT);
    });

    it('pass fixture: a server-rendered article', () => {
      const result = run(fixture('initial_render', 'pass'));
      expect(result.measured.textLength).toBeGreaterThanOrEqual(150);
    });
  });

  describe('typical pages', () => {
    it('passes a server-rendered page with enough text', () => {
      const text = 'Trail running shoes need grip and protection. '.repeat(10);
      expect(run(bodyPage(`<main><p>${text}</p></main>`)).status).toBe('pass');
    });

    it('warns for a nearly empty shell with a loading message', () => {
      const html = page(
        `<title>App</title><script src="/app.js"></script>${'<link rel="preload" href="/chunk.js" as="script">'.repeat(20)}`,
        '<div id="root"><p>Loading…</p></div>',
      );
      const result = run(html);
      expect(result.status).toBe('warn');
      expect(result.measured.textLength).toBe(8);
    });
  });

  describe('empty pages and division by zero', () => {
    it('warns for an empty body', () => {
      const result = run(bodyPage(''));
      expect(result.status).toBe('warn');
      expect(result.measured).toMatchObject({ textLength: 0, textRatio: 0 });
      expect(result.message).toBe(NO_TEXT);
    });

    it('handles empty HTML without dividing by zero', () => {
      const result = run('');
      expect(result.measured).toEqual({
        htmlLength: 0,
        textLength: 0,
        textRatio: 0,
      });
      expect(Number.isFinite(result.measured.textRatio)).toBe(true);
      expect(result.status).toBe('warn');
    });

    it('warns for a body with only comments', () => {
      expect(run(bodyPage('<!-- nothing here -->')).measured.textLength).toBe(
        0,
      );
    });

    it('warns for a page with only scripts and styles', () => {
      const html = bodyPage(
        '<script>console.log("app")</script><style>body { color: red }</style>',
      );
      const result = run(html);
      expect(result.status).toBe('warn');
      expect(result.measured.textLength).toBe(0);
    });
  });

  describe('excluded elements', () => {
    const lots = 'Lorem ipsum dolor sit amet. '.repeat(400); // > 10 000

    it.each([
      ['script', `<script>/* ${lots} */</script>`],
      [
        'JSON in a script',
        `<script type="application/json">"${lots}"</script>`,
      ],
      ['style', `<style>/* ${lots} */</style>`],
      ['noscript', `<noscript>${lots}</noscript>`],
      ['template', `<template><p>${lots}</p></template>`],
      ['svg <text>', `<svg><text>${lots}</text></svg>`],
      ['svg <title>', `<svg><title>${lots}</title></svg>`],
      [
        'nested svg',
        `<div><section><svg><g><text>${lots}</text></g></svg></section></div>`,
      ],
    ])('does not count text in %s', (_label, body) => {
      const result = run(bodyPage(body));
      expect(result.measured.textLength).toBe(0);
      expect(result.status).toBe('warn');
    });

    it('counts the text around excluded elements', () => {
      const html = bodyPage(
        `<p>Before</p><script>${lots}</script><p>After</p>`,
      );
      expect(run(html).measured.textLength).toBe('Before After'.length);
    });
  });

  describe('a low ratio alone is not a warning', () => {
    it('passes a page with enough text and a large hydration script', () => {
      const text = 'Server-rendered content with plenty of text. '.repeat(45);
      const data = `{"props":"${'x'.repeat(200_000)}"}`;
      const html = bodyPage(
        `<main><p>${text}</p></main><script id="__NEXT_DATA__" type="application/json">${data}</script>`,
      );
      const result = run(html);
      expect(result.measured.textRatio).toBeLessThan(5);
      expect(result.measured.textLength).toBeGreaterThanOrEqual(150);
      expect(result.status).toBe('pass');
    });
  });

  describe('normalisation and measurement', () => {
    it('collapses whitespace, including &nbsp;', () => {
      const html = bodyPage('<p>  one \n\t two&nbsp;&nbsp;three  </p>');
      expect(run(html).measured.textLength).toBe('one two three'.length);
    });

    it('does not merge words from adjacent elements', () => {
      expect(
        run(bodyPage('<p>Hello</p><p>World</p>')).measured.textLength,
      ).toBe(11);
    });

    it('adds a space inside an inline split (documented approximation)', () => {
      expect(run(bodyPage('<b>He</b>llo')).measured.textLength).toBe(6);
    });

    it('counts a decoded entity as one character', () => {
      expect(run(bodyPage('<p>A &amp; B</p>')).measured.textLength).toBe(5);
    });

    it('counts code points: an emoji is 1', () => {
      expect(run(bodyPage('<p>😀</p>')).measured.textLength).toBe(1);
    });

    it('measures the HTML in code points too', () => {
      const html = bodyPage('<p>😀</p>');
      expect(run(html).measured.htmlLength).toBe(codePoints(html));
    });

    it('does not count text in <head> or in attributes', () => {
      const html = page(
        '<title>A long page title</title><meta name="description" content="A description">',
        '<p>Hi</p><img src="a.png" alt="Alt text" title="Title text"><input placeholder="Placeholder">',
      );
      expect(run(html).measured.textLength).toBe(2);
    });

    it('counts stray text in <head>, which the parser moves into <body>', () => {
      const html =
        '<!doctype html><html><head><title>T</title>Stray</head><body></body></html>';
      expect(run(html).measured.textLength).toBe(5);
    });

    it('rounds the ratio to 2 decimals', () => {
      // 1 / 3 → 33.33 %.
      const result = run(withLengths(100, 300));
      expect(result.measured.textRatio).toBe(33.33);
    });
  });

  describe('threshold boundaries (both conditions must hold for a warning)', () => {
    it.each([
      ['text 149, ratio 1.49', 149, 10_000, 'warn', 1.49],
      ['text 150, ratio 1.5', 150, 10_000, 'pass', 1.5],
      ['text 149, ratio exactly 5', 149, 2980, 'pass', 5],
      ['text 149, ratio 4.99', 149, 2986, 'warn', 4.99],
      ['text 149, ratio 4.998 rounded to 5', 149, 2981, 'pass', 5],
      ['text 0, any length', 0, 50, 'warn', 0],
    ])('%s → %s', (_label, textLength, htmlLength, status, textRatio) => {
      const result = run(withLengths(textLength, htmlLength));
      expect(result.measured).toEqual({ htmlLength, textLength, textRatio });
      expect(result.status).toBe(status);
    });

    it('never fails', () => {
      for (const html of ['', bodyPage(''), withLengths(1, 100_000)]) {
        expect(run(html).status).not.toBe('fail');
      }
    });
  });

  describe('messages', () => {
    it('describes a pass with the text length and ratio', () => {
      expect(run(withLengths(150, 10_000)).message).toBe(
        'The initial HTML contains 150 characters of text in the body (1.5% of the HTML).',
      );
    });

    it('describes a warning with little text cautiously', () => {
      expect(run(withLengths(42, 11_000)).message).toBe(
        `The initial HTML contains little text in the body (42 characters, 0.38% of the HTML). ${TAIL}`,
      );
    });

    it('uses the singular for one character', () => {
      expect(run(withLengths(1, 1000)).message).toBe(
        `The initial HTML contains little text in the body (1 character, 0.1% of the HTML). ${TAIL}`,
      );
    });

    it('never claims the page cannot be rendered, crawled or indexed, or that text is visible', () => {
      for (const html of [
        bodyPage(''),
        withLengths(42, 11_000),
        withLengths(150, 10_000),
      ]) {
        expect(run(html).message).not.toMatch(
          /visible|cannot|can't|not (be )?(rendered|crawled|indexed)/i,
        );
      }
    });
  });

  describe('the shared document', () => {
    it('is not modified', () => {
      const html = bodyPage(
        '<p>Text</p><script>s()</script><style>a{}</style><noscript>n</noscript><template><p>t</p></template><svg><text>v</text></svg>',
      );
      const context = contextFor(html);
      const before = context.$.html();
      const first = initialRenderCheck.run(context);
      expect(context.$.html()).toBe(before);
      expect(context.$('script, style, noscript, template, svg')).toHaveLength(
        5,
      );
      // A second run on the same context gives the same result.
      expect(initialRenderCheck.run(context)).toEqual(first);
    });
  });

  it('passes the engine validation, with the same measured keys and no details', async () => {
    const errorLog = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    const engine = new EngineService([initialRenderCheck]);
    for (const html of [
      '',
      fixture('initial_render', 'warn'),
      fixture('initial_render', 'pass'),
    ]) {
      const [result] = await engine.run(inputFor(html));
      expect(Object.keys(result?.measured ?? {}).sort()).toEqual([
        'htmlLength',
        'textLength',
        'textRatio',
      ]);
      expect(result).not.toHaveProperty('details');
    }
    expect(errorLog).not.toHaveBeenCalled();
  });

  it('never puts page content into the result', () => {
    const secret = 'unique-marker-render';
    const html = page(
      `<title>${secret}</title><style>.${secret}{}</style>`,
      `<p>${secret}</p><script>var ${secret} = 1;</script>`,
    );
    expect(JSON.stringify(run(html))).not.toContain(secret);
  });
});
