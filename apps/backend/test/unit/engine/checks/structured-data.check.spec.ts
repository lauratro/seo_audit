import { Logger } from '@nestjs/common';
import type { CheckId, CheckResult, CheckStatus } from '@seo-audit/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MAX_DETAILS } from '../../../../src/engine/check.js';
import { structuredDataCheck } from '../../../../src/engine/checks/structured-data.check.js';
import { EngineService } from '../../../../src/engine/service/engine.service.js';
import {
  contextFor,
  fixture,
  inputFor,
  page,
  resultFor,
} from '../../../support/engine-test-kit.js';

// structured_data_presence / structured_data_validity: JSON-LD only.
// fail: JSON syntax and JSON-LD structure; warn: SEO heuristics.

function run(html: string): CheckResult[] {
  return structuredDataCheck.run(contextFor(html)) as CheckResult[];
}
const presence = (html: string) =>
  resultFor(run(html), 'structured_data_presence');
const validity = (html: string) =>
  resultFor(run(html), 'structured_data_validity');

/** A JSON-LD script element with `content` as written. */
const ld = (content: string, type = 'application/ld+json') =>
  `<script type="${type}">${content}</script>`;

/** A page whose <head> holds one JSON-LD script per content string. */
const blocks = (...contents: string[]) =>
  page('<title>Page</title>' + contents.map((c) => ld(c)).join(''));

/** The issues found in a page with a single JSON-LD block. */
const issuesOf = (content: string) =>
  (validity(blocks(content)).details ?? []).map((d) => d.issue);

const CONTEXT = '"@context": "https://schema.org"';
const VALID = `{${CONTEXT}, "@type": "Organization", "name": "Acme"}`;
const issue = (position: number, code: string) => ({ position, issue: code });

const scriptCounts = (
  scriptCount: number,
  validScriptCount: number,
  warningScriptCount: number,
  invalidScriptCount: number,
  issueCount: number,
) => ({
  scriptCount,
  validScriptCount,
  warningScriptCount,
  invalidScriptCount,
  issueCount,
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('structuredDataCheck', () => {
  it('declares its two CheckIds and returns one result for each', () => {
    expect(structuredDataCheck.ids).toEqual([
      'structured_data_presence',
      'structured_data_validity',
    ]);
    const ids = run(fixture('structured_data_presence', 'pass')).map(
      (r) => r.checkId,
    );
    expect(ids).toEqual(structuredDataCheck.ids);
  });

  describe('fixtures: one per status', () => {
    it.each<[CheckId, CheckStatus]>([
      ['structured_data_presence', 'pass'],
      ['structured_data_presence', 'info'],
      ['structured_data_validity', 'pass'],
      ['structured_data_validity', 'warn'],
      ['structured_data_validity', 'fail'],
      ['structured_data_validity', 'not_applicable'],
    ])('%s → %s', (checkId, status) => {
      expect(resultFor(run(fixture(checkId, status)), checkId).status).toBe(
        status,
      );
    });
  });

  describe('structured_data_presence', () => {
    it('is info (not an issue) without JSON-LD', () => {
      const result = presence(page('<title>Page</title>'));
      expect(result.status).toBe('info');
      expect(result.measured).toEqual({ count: 0 });
      expect(result.message).toBe(
        'The page has no JSON-LD structured data. Structured data is optional; it can make the page eligible for rich results. Microdata, RDFa and JSON-LD added by JavaScript are not checked.',
      );
    });

    it.each([
      [1, 'The page has 1 JSON-LD structured data block.'],
      [3, 'The page has 3 JSON-LD structured data blocks.'],
    ])('passes with %i block(s)', (count, message) => {
      const result = presence(
        blocks(...Array.from({ length: count }, () => VALID)),
      );
      expect(result.status).toBe('pass');
      expect(result.measured).toEqual({ count });
      expect(result.message).toBe(message);
    });

    it('counts empty and malformed scripts: presence is independent of validity', () => {
      const html = blocks('', '{ broken', '"text"');
      expect(presence(html).status).toBe('pass');
      expect(presence(html).measured).toEqual({ count: 3 });
      expect(validity(html).status).toBe('fail');
    });

    it('counts scripts in <head> and in <body>', () => {
      const html = page(`<title>Page</title>${ld(VALID)}`, ld(VALID));
      expect(presence(html).measured).toEqual({ count: 2 });
    });

    it.each([
      ['upper case', 'Application/LD+JSON'],
      ['surrounding spaces', ' application/ld+json '],
      ['a charset parameter', 'application/ld+json; charset=utf-8'],
    ])('matches a type attribute with %s', (_label, type) => {
      const html = page(`<title>Page</title>${ld(VALID, type)}`);
      expect(presence(html).measured).toEqual({ count: 1 });
    });

    it.each([
      ['an ordinary script', '<script>var a = 1;</script>'],
      ['text/javascript', ld(VALID, 'text/javascript')],
      ['application/json', ld(VALID, 'application/json')],
      ['a script without type', `<script>${VALID}</script>`],
      [
        'Microdata',
        '<div itemscope itemtype="https://schema.org/Organization"><span itemprop="name">Acme</span></div>',
      ],
      [
        'RDFa',
        '<div vocab="https://schema.org/" typeof="Organization"><span property="name">Acme</span></div>',
      ],
    ])('does not count %s', (_label, body) => {
      const html = page('<title>Page</title>', body);
      expect(presence(html).status).toBe('info');
      expect(validity(html).status).toBe('not_applicable');
    });

    it.each([
      [
        'in <head>',
        page(`<title>Page</title><template>${ld(VALID)}</template>`),
      ],
      [
        'in <body>',
        page(
          '<title>Page</title>',
          `<template><div>${ld('{ broken')}</div></template>`,
        ),
      ],
    ])('ignores a script inside <template> %s', (_label, html) => {
      expect(presence(html).measured).toEqual({ count: 0 });
      expect(validity(html).status).toBe('not_applicable');
    });
  });

  describe('structured_data_validity: statuses and counts', () => {
    it('is not_applicable without JSON-LD', () => {
      const result = validity(page('<title>Page</title>'));
      expect(result.status).toBe('not_applicable');
      expect(result.measured).toEqual(scriptCounts(0, 0, 0, 0, 0));
      expect(result.details).toEqual([]);
      expect(result.message).toBe(
        'There is no JSON-LD structured data to validate.',
      );
    });

    it.each([
      [1, 'The JSON-LD block is valid JSON with a basic structure.'],
      [3, 'All 3 JSON-LD blocks are valid JSON with a basic structure.'],
    ])('passes with %i valid block(s)', (count, message) => {
      const result = validity(
        blocks(...Array.from({ length: count }, () => VALID)),
      );
      expect(result.status).toBe('pass');
      expect(result.measured).toEqual(scriptCounts(count, count, 0, 0, 0));
      expect(result.details).toEqual([]);
      expect(result.message).toBe(message);
    });

    it('takes the highest severity and counts each script once', () => {
      const result = validity(
        blocks(VALID, '{"@type": "Organization"}', '{ broken'),
      );
      expect(result.status).toBe('fail');
      expect(result.measured).toEqual(scriptCounts(3, 1, 1, 1, 2));
      expect(result.details).toEqual([
        issue(2, 'missing_context'),
        issue(3, 'invalid_json'),
      ]);
      expect(result.message).toBe(
        'The JSON-LD structured data has 2 issues; the most severe, in block 3: the content is not valid JSON, so search engines cannot read it.',
      );
    });

    it('counts a script with several warnings once, with every issue', () => {
      const result = validity(blocks('{"name": "Acme"}'));
      expect(result.status).toBe('warn');
      expect(result.measured).toEqual(scriptCounts(1, 0, 1, 0, 2));
      expect(result.details).toEqual([
        issue(1, 'missing_context'),
        issue(1, 'missing_type'),
      ]);
    });

    it('deduplicates the same issue within one script (distinct script/issue pairs)', () => {
      const graph = `{${CONTEXT}, "@graph": [{"name": "A"}, {"name": "B"}, {"name": "C"}]}`;
      const result = validity(blocks(graph));
      expect(result.measured).toMatchObject({ issueCount: 1 });
      expect(result.details).toEqual([issue(1, 'missing_type')]);
    });

    it('keeps the same issue from different scripts apart', () => {
      const result = validity(blocks('{"@type": "A"}', '{"@type": "B"}'));
      expect(result.measured).toEqual(scriptCounts(2, 0, 2, 0, 2));
      expect(result.details).toEqual([
        issue(1, 'missing_context'),
        issue(2, 'missing_context'),
      ]);
    });
  });

  describe('JSON syntax → fail', () => {
    it.each([
      ['an empty script', '', 'empty_script'],
      ['a whitespace-only script', ' \n\t ', 'empty_script'],
      ['a trailing comma', `{${CONTEXT}, "@type": "A",}`, 'invalid_json'],
      ['single quotes', "{'@type': 'A'}", 'invalid_json'],
      ['a // comment', `{${CONTEXT}, // note\n "@type": "A"}`, 'invalid_json'],
      ['an HTML comment wrapper', `<!-- ${VALID} -->`, 'invalid_json'],
      ['text cut off', `{${CONTEXT}, "@type": "A"`, 'invalid_json'],
    ])('%s', (_label, content, code) => {
      const result = validity(blocks(content));
      expect(result.status).toBe('fail');
      expect(result.details).toEqual([issue(1, code)]);
    });

    it('accepts valid JSON after a byte order mark', () => {
      expect(validity(blocks(`\uFEFF${VALID}`)).status).toBe('pass');
    });

    it('describes an empty script', () => {
      expect(validity(blocks('')).message).toBe(
        'The JSON-LD structured data has one issue, in block 1: the script is empty.',
      );
    });
  });

  describe('JSON-LD structure → fail', () => {
    it.each([['"text"'], ['42'], ['true'], ['null']])(
      'the root %s is invalid_root',
      (content) => {
        expect(issuesOf(content)).toEqual(['invalid_root']);
        expect(validity(blocks(content)).status).toBe('fail');
      },
    );

    it.each([
      ['a string in the root array', `[${VALID}, "x"]`],
      ['an array in the root array', `[[${VALID}]]`],
      ['a string @graph', `{${CONTEXT}, "@graph": "x"}`],
      ['a null @graph', `{${CONTEXT}, "@graph": null}`],
      ['a number in @graph', `{${CONTEXT}, "@graph": [{"@type": "A"}, 1]}`],
    ])('%s is invalid_node', (_label, content) => {
      expect(issuesOf(content)).toEqual(['invalid_node']);
      expect(validity(blocks(content)).status).toBe('fail');
    });
  });

  describe('empty structures → warn', () => {
    it.each([
      ['an empty object', '{}', 'empty_object'],
      ['an empty array', '[]', 'empty_array'],
      ['an empty @graph', `{${CONTEXT}, "@graph": []}`, 'empty_array'],
      [
        'an empty object in @graph',
        `{${CONTEXT}, "@graph": [{}]}`,
        'empty_object',
      ],
    ])('%s', (_label, content, code) => {
      expect(issuesOf(content)).toEqual([code]);
      expect(validity(blocks(content)).status).toBe('warn');
    });

    it('accepts a single node object as @graph', () => {
      expect(issuesOf(`{${CONTEXT}, "@graph": {"@type": "A"}}`)).toEqual([]);
    });
  });

  describe('@context (heuristic → warn)', () => {
    it.each([
      ['a root array whose items each have @context', `[${VALID}, ${VALID}]`],
      [
        '@graph items inheriting the wrapper context',
        `{${CONTEXT}, "@graph": [{"@type": "A"}, {"@type": "B"}]}`,
      ],
      [
        'a nested @graph inheriting the outer context',
        `{${CONTEXT}, "@graph": [{"@graph": [{"@type": "A"}]}]}`,
      ],
      [
        'an object @context',
        '{"@context": {"@vocab": "https://schema.org/"}, "@type": "A"}',
      ],
      [
        'an array @context',
        '{"@context": ["https://schema.org", {"x": "y"}], "@type": "A"}',
      ],
    ])('accepts %s', (_label, content) => {
      expect(issuesOf(content)).toEqual([]);
    });

    it.each([
      ['no @context', '{"@type": "A"}'],
      ['@context: null', '{"@context": null, "@type": "A"}'],
      [
        'a root array item without its own @context',
        `[${VALID}, {"@type": "A"}]`,
      ],
    ])('warns for %s', (_label, content) => {
      expect(issuesOf(content)).toEqual(['missing_context']);
    });

    it('does not carry a context from one script to another', () => {
      expect(validity(blocks(VALID, '{"@type": "A"}')).details).toEqual([
        issue(2, 'missing_context'),
      ]);
    });

    it('resets the inherited context with an explicit @context: null', () => {
      const content = `{${CONTEXT}, "@graph": [{"@type": "A"}, {"@context": null, "@type": "B"}]}`;
      expect(issuesOf(content)).toEqual(['missing_context']);
    });

    it('resets it for a nested @graph too', () => {
      const content = `{${CONTEXT}, "@graph": [{"@context": null, "@graph": [{"@type": "A"}]}]}`;
      expect(issuesOf(content)).toEqual(['missing_context']);
    });

    it('describes a missing context cautiously (a heuristic, not a JSON-LD error)', () => {
      expect(validity(blocks('{"@type": "A"}')).message).toBe(
        'The JSON-LD structured data has one issue, in block 1: a top-level item has no @context, so search engines may not map its properties to a vocabulary such as schema.org.',
      );
    });
  });

  describe('@type (heuristic → warn)', () => {
    it.each([
      ['a string @type', `{${CONTEXT}, "@type": "Product"}`],
      ['an array of types', `{${CONTEXT}, "@type": ["Product", "Thing"]}`],
      [
        'a nested object without @type',
        `{${CONTEXT}, "@type": "Article", "author": {"name": "X"}}`,
      ],
      [
        'an @id-only reference in @graph',
        `{${CONTEXT}, "@graph": [{"@type": "A", "@id": "#a"}, {"@id": "#a"}]}`,
      ],
      [
        'a pure @graph wrapper without @type',
        `{${CONTEXT}, "@graph": [{"@type": "A"}]}`,
      ],
      [
        'a named graph: @id with @graph',
        `{${CONTEXT}, "@id": "#g", "@graph": [{"@type": "A"}]}`,
      ],
    ])('accepts %s', (_label, content) => {
      expect(issuesOf(content)).toEqual([]);
    });

    it.each([
      ['no @type', `{${CONTEXT}, "name": "Acme"}`],
      ['an empty string', `{${CONTEXT}, "@type": ""}`],
      ['a whitespace string', `{${CONTEXT}, "@type": "  "}`],
      ['an empty array', `{${CONTEXT}, "@type": []}`],
      [
        'an array with an empty string',
        `{${CONTEXT}, "@type": ["Product", ""]}`,
      ],
      ['an array with a non-string', `{${CONTEXT}, "@type": ["Product", 1]}`],
      ['a number', `{${CONTEXT}, "@type": 5}`],
      ['an object holding only @context', `{${CONTEXT}}`],
    ])('warns for %s', (_label, content) => {
      expect(issuesOf(content)).toEqual(['missing_type']);
    });

    it('checks the own properties of an object that also has @graph', () => {
      // Not a pure wrapper: it describes something itself (name) without @type.
      const content = `{${CONTEXT}, "name": "Acme", "@graph": [{"@type": "A"}]}`;
      expect(issuesOf(content)).toEqual(['missing_type']);
    });

    it('accepts an object with @graph and its own @type', () => {
      const content = `{${CONTEXT}, "@type": "WebSite", "name": "Acme", "@graph": [{"@type": "A"}]}`;
      expect(issuesOf(content)).toEqual([]);
    });

    it('needs its own context for an object with @graph and own properties', () => {
      const content =
        '{"@type": "WebSite", "@graph": [{"@context": "https://schema.org", "@type": "A"}]}';
      expect(issuesOf(content)).toEqual(['missing_context']);
    });

    it('describes a missing type cautiously (a heuristic, not a JSON-LD error)', () => {
      expect(validity(blocks(`{${CONTEXT}, "name": "Acme"}`)).message).toBe(
        'The JSON-LD structured data has one issue, in block 1: a top-level item has no @type, so search engines may not be able to tell what it describes.',
      );
    });
  });

  describe('mixed valid and invalid structures', () => {
    it('inspects every item of a root array', () => {
      expect(issuesOf(`[${VALID}, {}, {"@type": "A"}, "x"]`)).toEqual([
        'empty_object',
        'missing_context',
        'invalid_node',
      ]);
    });

    it('reports a fail inside @graph next to valid nodes', () => {
      const result = validity(
        blocks(`{${CONTEXT}, "@graph": [{"@type": "A"}, "x", {"@type": "B"}]}`),
      );
      expect(result.status).toBe('fail');
      expect(result.details).toEqual([issue(1, 'invalid_node')]);
    });
  });

  describe('deeply nested @graph (iterative traversal)', () => {
    it('handles 100 000 nested @graph levels without a stack overflow', () => {
      const depth = 100_000;
      const content =
        `{${CONTEXT}, ` +
        '"@graph": {'.repeat(depth) +
        '"@type": "A"' +
        '}'.repeat(depth) +
        '}';
      const result = validity(blocks(content));
      expect(result.status).toBe('pass');
    });
  });

  describe(`details: at most MAX_DETAILS (${MAX_DETAILS}), every issue counted`, () => {
    const brokenScripts = (n: number) =>
      blocks(...Array.from({ length: n }, () => '{ broken'));

    it('counts all 60 issues but lists only the first 50', () => {
      const result = validity(brokenScripts(60));
      expect(result.status).toBe('fail');
      expect(result.measured).toEqual(scriptCounts(60, 0, 0, 60, 60));
      expect(result.details).toHaveLength(MAX_DETAILS);
      expect(result.details?.at(-1)).toEqual(
        issue(MAX_DETAILS, 'invalid_json'),
      );
    });

    it('takes the status and message from all issues, not only the listed ones', () => {
      // 55 warnings first; the only fail is script 56, beyond the listed details.
      const contents = [
        ...Array.from({ length: 55 }, () => '{"@type": "A"}'),
        '{ broken',
      ];
      const result = validity(blocks(...contents));
      expect(result.status).toBe('fail');
      expect(result.details).not.toContainEqual(issue(56, 'invalid_json'));
      expect(result.measured).toEqual(scriptCounts(56, 0, 55, 1, 56));
      expect(result.message).toBe(
        'The JSON-LD structured data has 56 issues; the most severe, in block 56: the content is not valid JSON, so search engines cannot read it.',
      );
    });

    it('passes the engine validation with more issues than the limit', async () => {
      const errorLog = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => {});
      const engine = new EngineService([structuredDataCheck]);

      const results = await engine.run(inputFor(brokenScripts(60)));

      expect(resultFor(results, 'structured_data_validity').status).toBe(
        'fail',
      );
      expect(errorLog).not.toHaveBeenCalled();
    });
  });

  describe('safety', () => {
    it('handles "__proto__" keys as ordinary data', () => {
      const content = `{${CONTEXT}, "@type": "A", "__proto__": {"@graph": "x"}}`;
      expect(issuesOf(content)).toEqual([]);
    });

    it('does not modify the shared document', () => {
      const html = blocks(VALID, '{ broken', `{${CONTEXT}, "@graph": [{}]}`);
      const context = contextFor(html);
      const before = context.$.html();
      expect(structuredDataCheck.run(context)).toHaveLength(2);
      expect(context.$.html()).toBe(before);
    });
  });

  it('always returns the same measured keys and a details list', () => {
    const shape = (html: string) =>
      run(html).map((r) => [
        r.checkId,
        Object.keys(r.measured).sort(),
        Array.isArray(r.details),
      ]);
    const expected = shape(blocks(VALID));
    expect(shape(blocks('{ broken'))).toEqual(expected);
    expect(shape(page('<title>Page</title>'))).toEqual(expected);
  });

  it('never puts JSON-LD content, URLs or parser messages into results', () => {
    const secret = 'unique-marker-jsonld';
    const results = run(
      blocks(
        `{${CONTEXT}, "@type": "Product", "name": "${secret}", "url": "https://${secret}.example/"}`,
        `{"${secret}": 1}`,
        `{ "${secret}": broken`,
      ),
    );
    const json = JSON.stringify(results);
    expect(json).not.toContain(secret);
    expect(json).not.toContain('schema.org/');
    expect(json).not.toMatch(/SyntaxError|Unexpected|position \d/);
  });
});
