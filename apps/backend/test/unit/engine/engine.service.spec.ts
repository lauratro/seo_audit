import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { CHECK_IDS, type CheckId, type CheckResult } from '@seo-audit/shared';
import type { CheerioAPI } from 'cheerio';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from 'vitest';

import {
  type Check,
  type CheckContext,
  MAX_DETAILS,
} from '../../../src/engine/check.js';
import { canonicalCheck } from '../../../src/engine/checks/canonical.check.js';
import { h1Check } from '../../../src/engine/checks/h1.check.js';
import { headingOrderCheck } from '../../../src/engine/checks/heading-order.check.js';
import { imgAltCheck } from '../../../src/engine/checks/img-alt.check.js';
import { initialRenderCheck } from '../../../src/engine/checks/initial-render.check.js';
import { metaDescriptionCheck } from '../../../src/engine/checks/meta-description.check.js';
import { robotsDirectivesCheck } from '../../../src/engine/checks/robots-directives.check.js';
import { structuredDataCheck } from '../../../src/engine/checks/structured-data.check.js';
import { titleCheck } from '../../../src/engine/checks/title.check.js';
import { EngineModule } from '../../../src/engine/module/engine.module.js';
import {
  ENGINE_CHECKS,
  EngineService,
} from '../../../src/engine/service/engine.service.js';
import {
  FETCH_POLICY,
  STRICT_FETCH_POLICY,
} from '../../../src/fetcher/fetch-policy.js';
import { inputFor, page } from '../../support/engine-test-kit.js';

// The engine parses once, runs every check, keeps results in catalogue
// order, and isolates a check that throws or returns invalid results.

const HTML = page(
  '<title>Unique-Marker-Page-Title</title>',
  '<h1>Unique-Marker-Heading</h1>',
);

function passResult(checkId: CheckId): CheckResult {
  return { checkId, status: 'pass', measured: {}, message: 'OK.' };
}

/** A check that returns a pass for each of its ids. */
function passingCheck(ids: CheckId[]): Check {
  return { ids, run: () => ids.map(passResult) };
}

/** A check whose run() returns whatever it is given (to test validation). */
function checkReturning(ids: CheckId[], value: unknown): Check {
  return { ids, run: () => value as CheckResult[] };
}

let errorLog: MockInstance<Logger['error']>;

beforeEach(() => {
  errorLog = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('EngineService — running checks', () => {
  it('parses the HTML once and gives every check the same document', async () => {
    const seen: CheerioAPI[] = [];
    const recording = (ids: CheckId[]): Check => ({
      ids,
      run: (context: CheckContext) => {
        seen.push(context.$);
        return ids.map(passResult);
      },
    });
    const engine = new EngineService([
      recording(['title_presence']),
      recording(['h1_presence']),
    ]);

    await engine.run(inputFor(HTML));

    expect(seen).toHaveLength(2);
    expect(seen[0]).toBe(seen[1]);
    expect(seen[0]?.('title').text()).toBe('Unique-Marker-Page-Title');
  });

  it('passes the input fields through to the context', async () => {
    let received: CheckContext | undefined;
    const engine = new EngineService([
      {
        ids: ['title_presence'],
        run: (context) => {
          received = context;
          return [passResult('title_presence')];
        },
      },
    ]);
    const input = inputFor(HTML);

    await engine.run(input);

    expect(received).toMatchObject(input);
  });

  it('returns results in catalogue order, whatever the check order', async () => {
    const engine = new EngineService([
      passingCheck(['h1_multiple', 'h1_presence']),
      passingCheck(['meta_description_length']),
      passingCheck(['title_pixel_width', 'title_presence']),
    ]);

    const ids = (await engine.run(inputFor(HTML))).map((r) => r.checkId);

    expect(ids).toEqual(
      CHECK_IDS.filter((id) =>
        [
          'title_presence',
          'title_pixel_width',
          'h1_presence',
          'h1_multiple',
          'meta_description_length',
        ].includes(id),
      ),
    );
  });

  it('awaits an async check', async () => {
    const engine = new EngineService([
      {
        ids: ['h1_presence'],
        run: () => Promise.resolve([passResult('h1_presence')]),
      },
    ]);
    expect(await engine.run(inputFor(HTML))).toEqual([
      passResult('h1_presence'),
    ]);
  });

  it('rejects two checks that declare the same CheckId', () => {
    expect(
      () =>
        new EngineService([
          passingCheck(['title_presence']),
          passingCheck(['title_presence']),
        ]),
    ).toThrow(/title_presence/);
  });
});

describe('EngineService — a failing check does not stop the others', () => {
  const notChecked = (checkId: CheckId): CheckResult => ({
    checkId,
    status: 'not_checked',
    measured: {},
    message: 'This check could not run.',
  });

  it.each([
    [
      'throws',
      (): CheckResult[] => {
        throw new Error('boom: Unique-Marker-Heading');
      },
    ],
    [
      'rejects',
      (): Promise<CheckResult[]> =>
        Promise.reject(new Error('boom: Unique-Marker-Heading')),
    ],
  ])('records every id of a check that %s as not_checked', async (_l, run) => {
    const engine = new EngineService([
      passingCheck(['title_presence']),
      { ids: ['h1_presence', 'h1_multiple'], run },
      passingCheck(['meta_description_presence']),
    ]);

    const results = await engine.run(inputFor(HTML));

    // Catalogue order: title, headings, ..., metadata.
    expect(results).toEqual([
      passResult('title_presence'),
      notChecked('h1_presence'),
      notChecked('h1_multiple'),
      passResult('meta_description_presence'),
    ]);
  });

  it('logs the failed CheckIds, but no page content or error message', async () => {
    const engine = new EngineService([
      {
        ids: ['h1_presence'],
        run: () => {
          throw new Error('boom: Unique-Marker-Heading');
        },
      },
    ]);

    await engine.run(inputFor(HTML));

    expect(errorLog).toHaveBeenCalledTimes(1);
    const logged = errorLog.mock.calls.flat().join(' ');
    expect(logged).toBe(
      'Check threw an error, recorded as not_checked: h1_presence',
    );
    expect(logged).not.toContain('Unique-Marker');
    expect(logged).not.toContain('boom');
    expect(logged).not.toContain('<html');
  });
});

describe('EngineService — invalid check results', () => {
  const ids: CheckId[] = ['h1_presence', 'h1_multiple'];
  const valid = ids.map(passResult);

  it.each<[string, unknown]>([
    ['not an array', passResult('h1_presence')],
    ['undefined', undefined],
    ['a missing result', [valid[0]]],
    ['an extra result', [...valid, passResult('title_presence')]],
    ['an undeclared CheckId', [valid[0], passResult('title_presence')]],
    ['a duplicate CheckId', [valid[0], valid[0]]],
    ['an unknown CheckId', [valid[0], { ...valid[1], checkId: 'h1_magic' }]],
    ['an unknown status', [valid[0], { ...valid[1], status: 'great' }]],
    ['an empty message', [valid[0], { ...valid[1], message: '' }]],
    [
      'a whitespace-only message',
      [valid[0], { ...valid[1], message: ' \n\t ' }],
    ],
    ['a non-string message', [valid[0], { ...valid[1], message: 42 }]],
    [
      'measured that is not an object',
      [valid[0], { ...valid[1], measured: 3 }],
    ],
    [
      'a nested measured value',
      [valid[0], { ...valid[1], measured: { a: {} } }],
    ],
    ['a NaN measured value', [valid[0], { ...valid[1], measured: { a: NaN } }]],
    [
      'an Infinity measured value',
      [valid[0], { ...valid[1], measured: { a: Infinity } }],
    ],
    ['an extra property', [valid[0], { ...valid[1], html: '<p>' }]],
    ['null instead of a result', [valid[0], null]],
  ])('records all ids as not_checked for %s', async (_label, value) => {
    const engine = new EngineService([
      passingCheck(['title_presence']),
      checkReturning(ids, value),
    ]);

    const results = await engine.run(inputFor(HTML));

    expect(results.map((r) => [r.checkId, r.status])).toEqual([
      ['title_presence', 'pass'],
      ['h1_presence', 'not_checked'],
      ['h1_multiple', 'not_checked'],
    ]);
    expect(errorLog.mock.calls).toEqual([
      [
        'Check returned invalid results, recorded as not_checked: h1_presence, h1_multiple',
      ],
    ]);
  });

  it('isolates an exception thrown while validating the output', async () => {
    // A getter that throws makes Zod's safeParse throw instead of returning
    // an error result. The remaining checks must still run.
    const throwingGetter = {
      ...valid[1],
      get status(): never {
        throw new Error('getter: Unique-Marker-Heading');
      },
    };
    const engine = new EngineService([
      checkReturning(ids, [valid[0], throwingGetter]),
      passingCheck(['meta_description_presence']),
    ]);

    const results = await engine.run(inputFor(HTML));

    expect(results.map((r) => [r.checkId, r.status])).toEqual([
      ['h1_presence', 'not_checked'],
      ['h1_multiple', 'not_checked'],
      ['meta_description_presence', 'pass'],
    ]);
    expect(errorLog.mock.calls).toEqual([
      [
        'Check results could not be validated, recorded as not_checked: h1_presence, h1_multiple',
      ],
    ]);
  });

  it('accepts valid results in any order', async () => {
    const engine = new EngineService([
      checkReturning(ids, [...valid].reverse()),
    ]);
    const results = await engine.run(inputFor(HTML));
    expect(results.map((r) => r.status)).toEqual(['pass', 'pass']);
    expect(errorLog).not.toHaveBeenCalled();
  });

  it('trims surrounding whitespace from a valid message', async () => {
    const engine = new EngineService([
      checkReturning(ids, [valid[0], { ...valid[1], message: '  OK.\n' }]),
    ]);
    const results = await engine.run(inputFor(HTML));
    expect(results.map((r) => r.message)).toEqual(['OK.', 'OK.']);
  });
});

describe('EngineService — details and structural values', () => {
  // `details` lists per-element data (e.g. every skipped heading level).
  // Strings in `measured` and `details` must be short lowercase identifiers,
  // so text copied from the page cannot pass validation.

  /** Runs one h1_presence check returning `fields` merged into a pass. */
  async function runWith(fields: Record<string, unknown>) {
    const engine = new EngineService([
      checkReturning(
        ['h1_presence'],
        [{ ...passResult('h1_presence'), ...fields }],
      ),
      passingCheck(['title_presence']),
    ]);
    return engine.run(inputFor(HTML));
  }

  /** The h1_presence result of a run. */
  async function h1ResultWith(fields: Record<string, unknown>) {
    const results = await runWith(fields);
    return results.find((r) => r.checkId === 'h1_presence');
  }

  it('limits details to 50 items', () => {
    expect(MAX_DETAILS).toBe(50);
  });

  it('accepts flat details with numbers, booleans, null and identifiers', async () => {
    const details = [
      { position: 2, fromLevel: 1, toLevel: 3 },
      { position: 5, reason: 'relative_url', fixed: false, ratio: 0.5 },
      { element: 'h2', note: null, code: 'missing-alt_2' },
    ];
    const result = await h1ResultWith({ details });
    expect(result?.status).toBe('pass');
    expect(result?.details).toEqual(details);
    expect(errorLog).not.toHaveBeenCalled();
  });

  it('accepts an empty details list', async () => {
    expect((await h1ResultWith({ details: [] }))?.details).toEqual([]);
  });

  it('accepts exactly 50 details', async () => {
    const details = Array.from({ length: 50 }, (_, i) => ({ position: i + 1 }));
    expect((await h1ResultWith({ details }))?.details).toHaveLength(50);
  });

  it('leaves out details when a check returns none', async () => {
    const result = await h1ResultWith({});
    expect(result).toEqual(passResult('h1_presence'));
    expect(result && 'details' in result).toBe(false);
  });

  it('accepts an identifier string in measured', async () => {
    const result = await h1ResultWith({ measured: { reason: 'multiple' } });
    expect(result?.status).toBe('pass');
  });

  it.each<[string, Record<string, unknown>]>([
    ['51 details', { details: Array.from({ length: 51 }, () => ({ a: 1 })) }],
    ['details that is not an array', { details: { position: 1 } }],
    ['a detail that is not an object', { details: [3] }],
    ['a detail that is null', { details: [null] }],
    ['a nested object in a detail', { details: [{ a: { b: 1 } }] }],
    ['an array in a detail', { details: [{ a: [1, 2] }] }],
    [
      'free text in a detail',
      { details: [{ title: 'Trail shoes for women' }] },
    ],
    ['uppercase text in a detail', { details: [{ element: 'H2' }] }],
    ['an empty string in a detail', { details: [{ reason: '' }] }],
    [
      'a 41-character string in a detail',
      { details: [{ reason: 'a'.repeat(41) }] },
    ],
    ['a URL in a detail', { details: [{ href: 'https://example.com/a' }] }],
    ['NaN in a detail', { details: [{ a: NaN }] }],
    ['Infinity in a detail', { details: [{ a: Infinity }] }],
    ['free text in measured', { measured: { title: 'Trail shoes for women' } }],
    ['a URL in measured', { measured: { canonical: 'https://example.com/' } }],
  ])('records the ids as not_checked for %s', async (_label, fields) => {
    const results = await runWith(fields);

    expect(results.map((r) => [r.checkId, r.status])).toEqual([
      ['title_presence', 'pass'],
      ['h1_presence', 'not_checked'],
    ]);
    expect(errorLog.mock.calls).toEqual([
      ['Check returned invalid results, recorded as not_checked: h1_presence'],
    ]);
  });

  it('never logs the rejected text', async () => {
    await runWith({ details: [{ title: 'Unique-Marker-Detail-Text here' }] });
    expect(errorLog.mock.calls.flat().join(' ')).not.toContain('Unique-Marker');
  });

  it('gives not_checked results no details', async () => {
    const results = await runWith({ details: [{ title: 'Some text' }] });
    const h1 = results.find((r) => r.checkId === 'h1_presence');
    expect(h1).toEqual({
      checkId: 'h1_presence',
      status: 'not_checked',
      measured: {},
      message: 'This check could not run.',
    });
  });
});

describe('EngineModule', () => {
  // No network: the HTML below has no links, and the wiring test only uses
  // links that the strict URL policy blocks before any DNS lookup.
  it('wires every check of the catalogue', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [EngineModule],
    }).compile();

    const checks = moduleRef.get<readonly Check[]>(ENGINE_CHECKS);
    expect(checks.slice(0, -1)).toEqual([
      titleCheck,
      metaDescriptionCheck,
      h1Check,
      headingOrderCheck,
      canonicalCheck,
      robotsDirectivesCheck,
      imgAltCheck,
      structuredDataCheck,
      initialRenderCheck,
    ]);
    // broken_links is built by a factory around SafeFetcher.
    expect(checks.at(-1)?.ids).toEqual(['broken_links']);

    const results = await moduleRef.get(EngineService).run(inputFor(HTML));
    expect(results.map((r) => r.checkId)).toEqual(CHECK_IDS);
    expect(results.every((r) => r.status !== 'not_checked')).toBe(true);
    await moduleRef.close();
  });

  it('checks links through the strict SafeFetcher policy', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [EngineModule],
    }).compile();
    expect(moduleRef.get(FETCH_POLICY, { strict: false })).toBe(
      STRICT_FETCH_POLICY,
    );

    const html = page(
      '<title>Page</title>',
      '<a href="http://127.0.0.1/admin">a</a><a href="http://169.254.169.254/latest/meta-data/">b</a><a href="http://localhost/">c</a>',
    );
    const results = await moduleRef.get(EngineService).run(inputFor(html));
    const brokenLinks = results.find((r) => r.checkId === 'broken_links');

    expect(brokenLinks?.status).toBe('not_checked');
    expect(brokenLinks?.details?.map((d) => d.reason)).toEqual([
      'blocked_by_policy',
      'blocked_by_policy',
      'blocked_by_policy',
    ]);
    await moduleRef.close();
  });
});
