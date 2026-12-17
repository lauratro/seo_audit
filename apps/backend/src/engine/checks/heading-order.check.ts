import type { CheckDetail } from '@seo-audit/shared';

import { type Check, MAX_DETAILS, result } from '../check.js';
import { normalizeText } from '../text.js';

const HEADINGS = 'h1, h2, h3, h4, h5, h6';
const RULE =
  'Each heading should be at most one level deeper than the one before it, e.g. h2 → h3.';

/**
 * heading_order.
 *
 * Reads the h1–h6 headings with text in document order. A level is skipped
 * when a heading is more than one level deeper than the previous one
 * (currentLevel > previousLevel + 1, e.g. h2 → h4). Going back up by any
 * number of levels (h4 → h2) closes subsections and is never a skip. The
 * first heading may have any level: a missing h1 is h1_presence's job.
 *
 * Empty headings are ignored for the order (as in h1.check.ts) and counted
 * separately. Headings inside <template> are ignored: a browser does not
 * render them.
 *
 * measured: headingCount, emptyHeadingCount, skipCount (every skip).
 * details: one `{ position, fromLevel, toLevel }` per skip, in document
 * order, at most MAX_DETAILS; `position` is the 1-based number of the
 * heading that skips, counting headings with text only.
 *
 * Google: heading order "doesn't matter" for Search (SEO Starter Guide), but
 * skipped levels are confusing for screen-reader users (W3C WAI tutorial
 * "Headings"), so a skip is a `warn`, never a `fail`.
 */
export const headingOrderCheck: Check = {
  ids: ['heading_order'],

  run({ $ }) {
    const levels: number[] = [];
    let emptyHeadingCount = 0;
    for (const element of $(HEADINGS).toArray()) {
      // Template content has no <html> ancestor: it is never rendered.
      if ($(element).parents('html').length === 0) continue;
      if (normalizeText($(element).text()) === '') {
        emptyHeadingCount += 1;
        continue;
      }
      levels.push(Number(element.tagName.slice(1))); // "h3" → 3
    }

    let skipCount = 0;
    const details: CheckDetail[] = [];
    for (let i = 1; i < levels.length; i++) {
      const fromLevel = levels[i - 1];
      const toLevel = levels[i];
      if (toLevel > fromLevel + 1) {
        // Every skip is counted; only the first MAX_DETAILS are listed.
        skipCount += 1;
        if (details.length < MAX_DETAILS) {
          details.push({ position: i + 1, fromLevel, toLevel });
        }
      }
    }

    const headingCount = levels.length;
    const measured = { headingCount, emptyHeadingCount, skipCount };

    if (headingCount === 0) {
      return [
        result(
          'heading_order',
          'not_applicable',
          measured,
          emptyHeadingCount === 0
            ? 'The page has no headings with text.'
            : `The page has no headings with text; ${emptyHeadingCount} heading ${emptyHeadingCount === 1 ? 'element is' : 'elements are'} empty.`,
          details,
        ),
      ];
    }

    if (skipCount === 0) {
      return [
        result(
          'heading_order',
          'pass',
          measured,
          headingCount === 1
            ? 'The page has one heading with text, so no heading level can be skipped.'
            : `The ${headingCount} headings with text follow each other without skipping a level.`,
          details,
        ),
      ];
    }

    const [first] = details;
    const firstSkip = `h${String(first.fromLevel)} is followed by h${String(first.toLevel)}`;
    return [
      result(
        'heading_order',
        'warn',
        measured,
        skipCount === 1
          ? `The heading structure skips a level once: ${firstSkip}. ${RULE}`
          : `The heading structure skips levels ${skipCount} times; the first time, ${firstSkip}. ${RULE}`,
        details,
      ),
    ];
  },
};
