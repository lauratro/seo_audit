/**
 * Collapses every run of white space into one space and trims the ends.
 * "White space" is JavaScript's `\s`: ASCII spaces, tabs and line breaks,
 * and Unicode spaces such as the no-break space (`&nbsp;`). A title or
 * heading made only of these is therefore empty. Zero-width characters
 * (U+200B) are not white space in Unicode and are kept.
 */
export function normalizeText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Length in Unicode code points: "😀" counts 1 (2 UTF-16 units), "e" plus a
 * combining accent counts 2. Not what a reader sees as characters
 * (graphemes), but simple, deterministic and close for most text.
 */
export function codePointLength(text: string): number {
  return [...text].length;
}
