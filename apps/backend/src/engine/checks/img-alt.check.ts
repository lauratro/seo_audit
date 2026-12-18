import type { CheckDetail } from '@seo-audit/shared';

import { type Check, MAX_DETAILS, result } from '../check.js';
import { normalizeText } from '../text.js';

const ADVICE =
  'Images that convey information need alt text; decorative images need an empty alt="".';

/**
 * img_alt_presence.
 *
 * Reads every <img> in document order. Images inside <template> (never
 * rendered) and <noscript> (a fallback, usually repeating a lazy-loaded
 * image) are ignored. Lazy-loaded, hidden and 1×1 tracking images are
 * ordinary <img> elements and are counted: CSS is not evaluated.
 *
 * An alt attribute that is empty after normalizeText (whitespace only,
 * including &nbsp;) is valid for decorative images (W3C WAI tutorial
 * "Decorative Images"): it is counted, never an issue. A missing alt is a
 * `warn` (Google Search Central, "Image SEO best practices": missing alt
 * text), whatever the role, aria-hidden or aria-label attributes. The
 * quality of alt text is not judged. SVG, CSS images, <input type="image">
 * and <object> are not read.
 *
 * measured: imageCount, missingAltCount (every one), emptyAltCount.
 * details: one `{ position, issue: 'missing_alt' }` per image without alt,
 * at most MAX_DETAILS; `position` is the 1-based number of the image,
 * counting only the images this check reads.
 * Never the image URL or the alt text.
 */
export const imgAltCheck: Check = {
  ids: ['img_alt_presence'],

  run({ $ }) {
    let imageCount = 0;
    let missingAltCount = 0;
    let emptyAltCount = 0;
    const details: CheckDetail[] = [];

    for (const element of $('img').toArray()) {
      // Template content has no <html> ancestor: it is never rendered.
      if ($(element).parents('html').length === 0) continue;
      // The engine's parser reads <noscript> content as text; this also
      // covers a parser that builds it as elements.
      if ($(element).parents('noscript').length > 0) continue;

      imageCount += 1;
      const alt = $(element).attr('alt');
      if (alt === undefined) {
        // Every missing alt is counted; only the first MAX_DETAILS are listed.
        missingAltCount += 1;
        if (details.length < MAX_DETAILS) {
          details.push({ position: imageCount, issue: 'missing_alt' });
        }
      } else if (normalizeText(alt) === '') {
        emptyAltCount += 1;
      }
    }

    const measured = { imageCount, missingAltCount, emptyAltCount };

    if (imageCount === 0) {
      return [
        result(
          'img_alt_presence',
          'not_applicable',
          measured,
          'The page has no images.',
          details,
        ),
      ];
    }

    if (missingAltCount > 0) {
      return [
        result(
          'img_alt_presence',
          'warn',
          measured,
          imageCount === 1
            ? `The image has no alt attribute. ${ADVICE}`
            : `${missingAltCount} of the ${imageCount} images ${missingAltCount === 1 ? 'has' : 'have'} no alt attribute. ${ADVICE}`,
          details,
        ),
      ];
    }

    let message: string;
    if (imageCount === 1) {
      message =
        emptyAltCount === 0
          ? 'The image has an alt attribute.'
          : 'The image has an empty alt attribute, which is correct if it is decorative.';
    } else {
      message =
        emptyAltCount === 0
          ? `All ${imageCount} images have an alt attribute.`
          : `All ${imageCount} images have an alt attribute; ${emptyAltCount} of them ${emptyAltCount === 1 ? 'is' : 'are'} empty, which is correct for decorative images.`;
    }
    return [result('img_alt_presence', 'pass', measured, message, details)];
  },
};
