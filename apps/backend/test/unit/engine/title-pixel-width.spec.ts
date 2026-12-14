import { describe, expect, it } from 'vitest';

import {
  ASCII_WIDTHS,
  charWidth,
  estimateTitleWidthPx,
  FALLBACK_WIDTH,
  WIDE_FALLBACK_WIDTH,
} from '../../../src/engine/title-pixel-width.js';

// Widths in 1/1000 em from the Helvetica AFM metrics (metric-compatible with
// Arial); titles assumed in 20 px (see title-pixel-width.ts).

describe('ASCII width table', () => {
  it('covers every printable ASCII character, U+0020 to U+007E', () => {
    expect(ASCII_WIDTHS).toHaveLength(95);
  });

  it.each([
    [' ', 278],
    ["'", 191], // glyph quotesingle (AFM code 169), not quoteright (222)
    ['`', 333], // glyph grave (AFM code 193), not quoteleft (222)
    ['0', 556],
    ['@', 1015],
    ['A', 667],
    ['W', 944],
    ['Z', 611],
    ['a', 556],
    ['i', 222],
    ['m', 833],
    ['z', 500],
    ['|', 260],
    ['~', 584],
  ])('%j is %i', (char, width) => {
    expect(charWidth(char)).toBe(width);
  });
});

describe('fallback for characters missing from the table', () => {
  it.each([
    ['é', FALLBACK_WIDTH], // Latin-1: average lowercase width
    ['Ω', FALLBACK_WIDTH],
    ['–', FALLBACK_WIDTH], // en dash
    ['⹿', FALLBACK_WIDTH], // last code point before the wide range
    ['⺀', WIDE_FALLBACK_WIDTH], // first CJK radical
    ['日', WIDE_FALLBACK_WIDTH],
    ['한', WIDE_FALLBACK_WIDTH],
    ['😀', WIDE_FALLBACK_WIDTH],
  ])('%j is %i', (char, width) => {
    expect(charWidth(char)).toBe(width);
  });

  it('is deterministic: the same input always gives the same width', () => {
    const title = 'Café – 日本 😀';
    expect(estimateTitleWidthPx(title)).toBe(estimateTitleWidthPx(title));
  });
});

describe('estimateTitleWidthPx', () => {
  it('is 0 for an empty string', () => {
    expect(estimateTitleWidthPx('')).toBe(0);
  });

  it('sums the widths and scales them to 20 px', () => {
    // H 722 + e 556 + l 222 + l 222 + o 556 = 2278 → 45.56 px
    expect(estimateTitleWidthPx('Hello')).toBeCloseTo(45.56, 10);
  });

  it('counts a character outside the BMP once, not per UTF-16 unit', () => {
    expect(estimateTitleWidthPx('😀')).toBe(20);
  });

  it('is exact at the 580 px boundary (58 × "x" = 29000 units)', () => {
    expect(estimateTitleWidthPx('x'.repeat(58))).toBe(580);
  });
});
