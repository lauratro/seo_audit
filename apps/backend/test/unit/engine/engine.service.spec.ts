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

import type { Check, CheckContext } from '../../../src/engine/check.js';
import { h1Check } from '../../../src/engine/checks/h1.check.js';
import { metaDescriptionCheck } from '../../../src/engine/checks/meta-description.check.js';
import { titleCheck } from '../../../src/engine/checks/title.check.js';
import { EngineModule } from '../../../src/engine/module/engine.module.js';
import {
  ENGINE_CHECKS,
  EngineService,
} from '../../../src/engine/service/engine.service.js';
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

describe('EngineModule', () => {
  it('wires the title, meta description and h1 checks', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [EngineModule],
    }).compile();

    expect(moduleRef.get(ENGINE_CHECKS)).toEqual([
      titleCheck,
      metaDescriptionCheck,
      h1Check,
    ]);

    const results = await moduleRef.get(EngineService).run(inputFor(HTML));
    expect(results.map((r) => r.checkId)).toEqual([
      'title_presence',
      'title_length',
      'title_pixel_width',
      'h1_presence',
      'h1_multiple',
      'meta_description_presence',
      'meta_description_length',
    ]);
    expect(results.every((r) => r.status !== 'not_checked')).toBe(true);
    await moduleRef.close();
  });
});
