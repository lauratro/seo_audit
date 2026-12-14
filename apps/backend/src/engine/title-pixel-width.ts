import { TITLE_PIXEL_WIDTH } from './thresholds.js';

// Estimated display width of a title in Google's desktop results. An
// APPROXIMATION, never a measurement:
// - Font assumption: Arial at 20 px, as SEO tools assume for desktop title
//   links (Screaming Frog, SERP preview tools). Google publishes no font,
//   size or width limit and changes its layout without notice.
// - Widths: the WX (advance width) values, in 1/1000 em, of Adobe's
//   Helvetica.afm from the Core 14 AFM set ("FontName Helvetica",
//   "Version 002.000", "Comment Creation Date: Thu May  1 12:38:23 1997").
//   Verifiable copy, shipped with Apache PDFBox:
//   https://github.com/apache/pdfbox/blob/trunk/pdfbox/src/main/resources/org/apache/pdfbox/resources/afm/Helvetica.afm
//   Arial was designed to be metric-compatible with Helvetica, so its
//   advance widths match. Kerning and font fallback are ignored.
// - Lookup is by glyph name, not by the AFM's "C" code: the AFM uses Adobe
//   StandardEncoding, where codes 39 and 96 are the curly quotes
//   (quoteright, quoteleft: 222). ASCII "'" is the glyph quotesingle (191,
//   AFM code 169) and "`" is grave (333, AFM code 193). All other entries
//   below have the same code in ASCII and in the AFM.

/** Widths of the printable ASCII characters U+0020 (space) to U+007E (~). */
// prettier-ignore
export const ASCII_WIDTHS: readonly number[] = [
  // space !    "    #    $    %    &    '    (    )    *    +    ,    -    .    /
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  // 0   1    2    3    4    5    6    7    8    9    :    ;    <    =    >    ?
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  // @    A    B    C    D    E    F    G    H    I    J    K    L    M    N    O
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  // P   Q    R    S    T    U    V    W    X    Y    Z    [    \    ]    ^    _
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  // `   a    b    c    d    e    f    g    h    i    j    k    l    m    n    o
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
  // p   q    r    s    t    u    v    w    x    y    z    {    |    }    ~
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];

const FIRST_ASCII = 0x20;

/**
 * Deterministic fallback for characters missing from the table: the width
 * of a lowercase "n" or a digit (556). Accented Latin letters are close to
 * it; wider capitals such as "É" (667) are slightly underestimated.
 */
export const FALLBACK_WIDTH = 556;

/**
 * Fallback from U+2E80 (CJK radicals) upwards: one full em. This covers CJK,
 * Hangul and most emoji, which are about square, but also some narrower
 * scripts in that range.
 */
export const WIDE_FALLBACK_WIDTH = 1000;
const FIRST_WIDE_CODE_POINT = 0x2e80;

/** Width of one character (one code point) in 1/1000 em. */
export function charWidth(char: string): number {
  const codePoint = char.codePointAt(0) ?? 0;
  const tableWidth = ASCII_WIDTHS[codePoint - FIRST_ASCII];
  if (tableWidth !== undefined) {
    return tableWidth;
  }
  return codePoint >= FIRST_WIDE_CODE_POINT
    ? WIDE_FALLBACK_WIDTH
    : FALLBACK_WIDTH;
}

/** Estimated width of `title` in pixels, at the assumed 20 px font size. */
export function estimateTitleWidthPx(title: string): number {
  let units = 0;
  // for...of walks code points, so "😀" is one character, not two halves.
  for (const char of title) {
    units += charWidth(char);
  }
  // One multiplication at the end keeps whole-number results exact.
  return (units * TITLE_PIXEL_WIDTH.fontSizePx) / 1000;
}
