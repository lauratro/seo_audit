import { type Check, result } from '../check.js';
import { codePointLength, normalizeText } from '../text.js';
import { TITLE_LENGTH, TITLE_PIXEL_WIDTH } from '../thresholds.js';
import { estimateTitleWidthPx } from '../title-pixel-width.js';

const NO_TEXT = 'There is no title text to measure.';

/**
 * title_presence, title_length, title_pixel_width.
 *
 * The title is the first <title> that is a direct child of <head>, as in a
 * browser's document.title. An SVG <title> or a <title> the parser placed in
 * <body> is ignored. With several titles, only the first is measured and the
 * count is reported. Text is entity-decoded, whitespace-collapsed and
 * trimmed; empty text counts as no title.
 *
 * The estimated pixel width is kept to 2 decimals, and that one value is
 * used for the status, `measured.widthPx` and the message.
 */
export const titleCheck: Check = {
  ids: ['title_presence', 'title_length', 'title_pixel_width'],

  run({ $ }) {
    const titles = $('head > title');
    const count = titles.length;
    const text = normalizeText(titles.first().text());

    if (text === '') {
      return [
        result(
          'title_presence',
          'fail',
          { count },
          count === 0
            ? 'The page has no <title> element.'
            : 'The <title> element is empty.',
        ),
        result('title_length', 'not_applicable', {}, NO_TEXT),
        result('title_pixel_width', 'not_applicable', {}, NO_TEXT),
      ];
    }

    const length = codePointLength(text);
    const lengthOk = length >= TITLE_LENGTH.min && length <= TITLE_LENGTH.max;

    // One value for the status, `measured` and the message: the estimate
    // rounded to 2 decimals (it is always a multiple of 0.02 px; rounding
    // only removes floating-point noise).
    const widthPx = Math.round(estimateTitleWidthPx(text) * 100) / 100;
    const widthOk = widthPx <= TITLE_PIXEL_WIDTH.maxPx;

    return [
      result(
        'title_presence',
        'pass',
        { count },
        count === 1
          ? 'The page has a title.'
          : `The page has ${count} <title> elements; the first one is used.`,
      ),
      result(
        'title_length',
        lengthOk ? 'pass' : 'warn',
        { length },
        lengthOk
          ? `The title is ${length} characters long.`
          : `The title is ${length} characters long; ${TITLE_LENGTH.min}–${TITLE_LENGTH.max} is recommended.`,
      ),
      result(
        'title_pixel_width',
        widthOk ? 'pass' : 'warn',
        { widthPx },
        widthOk
          ? `The title is an estimated ${widthPx} px wide.`
          : `The title is an estimated ${widthPx} px wide and may be truncated above about ${TITLE_PIXEL_WIDTH.maxPx} px.`,
      ),
    ];
  },
};
