import { type Check, result } from '../check.js';
import { codePointLength, normalizeText } from '../text.js';
import { META_DESCRIPTION_LENGTH } from '../thresholds.js';

/**
 * meta_description_presence, meta_description_length.
 *
 * The description is the content attribute of the first
 * <meta name="description"> in <head> (name matched case-insensitively, as
 * in HTML). With several, only the first is measured and the count is
 * reported. A missing content attribute counts as empty. Missing or empty is
 * a `warn`, not a `fail`: Google then builds the snippet from page content.
 */
export const metaDescriptionCheck: Check = {
  ids: ['meta_description_presence', 'meta_description_length'],

  run({ $ }) {
    const descriptions = $('head meta[name="description" i]');
    const count = descriptions.length;
    const text = normalizeText(descriptions.first().attr('content') ?? '');

    if (text === '') {
      return [
        result(
          'meta_description_presence',
          'warn',
          { count },
          count === 0
            ? 'The page has no meta description.'
            : 'The meta description is empty.',
        ),
        result(
          'meta_description_length',
          'not_applicable',
          {},
          'There is no meta description text to measure.',
        ),
      ];
    }

    const length = codePointLength(text);
    const { min, max } = META_DESCRIPTION_LENGTH;
    const lengthOk = length >= min && length <= max;

    return [
      result(
        'meta_description_presence',
        'pass',
        { count },
        count === 1
          ? 'The page has a meta description.'
          : `The page has ${count} meta descriptions; the first one is used.`,
      ),
      result(
        'meta_description_length',
        lengthOk ? 'pass' : 'warn',
        { length },
        lengthOk
          ? `The meta description is ${length} characters long.`
          : `The meta description is ${length} characters long; ${min}–${max} is recommended.`,
      ),
    ];
  },
};
