import { type Check, result } from '../check.js';
import { normalizeText } from '../text.js';

/**
 * h1_presence, h1_multiple.
 *
 * Counts <h1> elements whose text (including nested elements, whitespace
 * collapsed) is not empty; empty ones are reported separately and never
 * count as a heading. An image-only <h1> has no text and counts as empty.
 * An <h1> inside <template> is ignored: a browser does not render it (same
 * rule as heading-order.check.ts).
 * Google sets no rule for the number of headings, so a missing h1 is a
 * `warn` and several h1 elements are `info`, never a `fail`.
 */
export const h1Check: Check = {
  ids: ['h1_presence', 'h1_multiple'],

  run({ $ }) {
    // Template content has no <html> ancestor: it is never rendered.
    const h1s = $('h1').filter(
      (_index, element) => $(element).parents('html').length > 0,
    );
    const count = h1s.filter(
      (_index, element) => normalizeText($(element).text()) !== '',
    ).length;
    const emptyCount = h1s.length - count;
    const measured = { count, emptyCount };

    if (count === 0) {
      return [
        result(
          'h1_presence',
          'warn',
          measured,
          emptyCount === 0
            ? 'The page has no <h1> heading with text.'
            : `The page has no <h1> heading with text; ${emptyCount} <h1> ${emptyCount === 1 ? 'element is' : 'elements are'} empty.`,
        ),
        result(
          'h1_multiple',
          'not_applicable',
          measured,
          'There is no <h1> heading with text.',
        ),
      ];
    }

    return [
      result(
        'h1_presence',
        'pass',
        measured,
        'The page has an <h1> heading with text.',
      ),
      count === 1
        ? result(
            'h1_multiple',
            'pass',
            measured,
            'The page has one <h1> heading with text.',
          )
        : result(
            'h1_multiple',
            'info',
            measured,
            `The page has ${count} <h1> headings with text.`,
          ),
    ];
  },
};
