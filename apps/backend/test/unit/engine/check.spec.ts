import { describe, expect, it } from 'vitest';

import { result } from '../../../src/engine/check.js';

// The result() helper used by every check file.

describe('result', () => {
  it('builds a result without details', () => {
    const built = result('h1_presence', 'pass', { count: 1 }, 'OK.');
    expect(built).toEqual({
      checkId: 'h1_presence',
      status: 'pass',
      measured: { count: 1 },
      message: 'OK.',
    });
    expect('details' in built).toBe(false);
  });

  it('adds details when they are given', () => {
    const details = [{ position: 2, fromLevel: 1, toLevel: 3 }];
    expect(
      result('heading_order', 'warn', { skipCount: 1 }, 'Skipped.', details),
    ).toEqual({
      checkId: 'heading_order',
      status: 'warn',
      measured: { skipCount: 1 },
      message: 'Skipped.',
      details,
    });
  });
});
