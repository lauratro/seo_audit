import { describe, expect, it } from 'vitest';

import { codePointLength, normalizeText } from '../../../src/engine/text.js';

describe('normalizeText', () => {
  it.each([
    ['', ''],
    ['   ', ''],
    ['\n\t \r\n', ''],
    ['  ', ''], // no-break spaces only
    [' 　', ''], // em space, ideographic space
    ['  Hello   world  ', 'Hello world'],
    ['Line\none\ttab', 'Line one tab'],
    ['a b', 'a b'],
    // A zero-width space is not white space in Unicode: it is kept.
    ['​', '​'],
  ])('normalizes %j to %j', (input, expected) => {
    expect(normalizeText(input)).toBe(expected);
  });
});

describe('codePointLength', () => {
  it.each([
    ['', 0],
    ['abc', 3],
    ['Ünïcödé', 7], // precomposed letters: one code point each
    ['é', 2], // e + combining acute accent: two code points
    ['日本語', 3],
    ['😀', 1], // outside the BMP: one code point, two UTF-16 units
    ['👍🏽', 2], // emoji + skin-tone modifier
  ])('counts %j as %i', (input, expected) => {
    expect(codePointLength(input)).toBe(expected);
  });
});
