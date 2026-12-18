import { type Check, result } from '../check.js';
import { codePointLength, normalizeText } from '../text.js';
import { INITIAL_RENDER } from '../thresholds.js';

/** Never text content in the initial HTML: code, styles, fallbacks, graphics. */
const EXCLUDED = 'script, style, noscript, template, svg';

/** The DOM nodeType of a text node (as Node.TEXT_NODE in a browser). */
const TEXT_NODE = 3;

const TAIL =
  'The page may depend on JavaScript to display its main content. This is a heuristic based on the HTML response, not a rendering test.';

/**
 * initial_render.
 *
 * A heuristic on the initial HTML response, not a rendering or indexability
 * test: no JavaScript runs and no CSS is evaluated, so the text counted is
 * text present in the HTML, not text a reader is sure to see.
 *
 * textLength: code points of the <body> text after removing script, style,
 * noscript, template and svg elements, from a copy of <body> (the shared
 * document is never changed). Text nodes are joined with a space, then
 * normalised (normalizeText), so words in adjacent elements are not merged;
 * an inline split such as <b>He</b>llo gains one space.
 * htmlLength: code points of the whole original HTML.
 * textRatio: textLength / htmlLength as a percentage, 2 decimals; 0 when
 * the HTML is empty. The status uses the rounded value shown in measured.
 *
 * `warn` only when the text is short AND the ratio is low (INITIAL_RENDER in
 * thresholds.ts, this tool's own heuristic): a low ratio alone is normal for
 * server-rendered apps. Never `fail`. No details: the page is one unit.
 */
export const initialRenderCheck: Check = {
  ids: ['initial_render'],

  run({ $, html }) {
    // A copy: removing elements must not change the shared document.
    const body = $('body').clone();
    body.find(EXCLUDED).remove();
    const text = normalizeText(
      body
        .find('*')
        .addBack()
        .contents()
        .filter((_index, node) => node.nodeType === TEXT_NODE)
        .map((_index, node) => $(node).text())
        .get()
        .join(' '),
    );

    const textLength = codePointLength(text);
    const htmlLength = codePointLength(html);
    const textRatio =
      htmlLength === 0
        ? 0
        : Math.round((textLength / htmlLength) * 10_000) / 100;
    const measured = { htmlLength, textLength, textRatio };

    const low =
      textLength < INITIAL_RENDER.minTextLength &&
      textRatio < INITIAL_RENDER.minTextRatioPercent;
    const characters = `${textLength} ${textLength === 1 ? 'character' : 'characters'}`;

    if (!low) {
      return [
        result(
          'initial_render',
          'pass',
          measured,
          `The initial HTML contains ${characters} of text in the body (${textRatio}% of the HTML).`,
        ),
      ];
    }
    return [
      result(
        'initial_render',
        'warn',
        measured,
        textLength === 0
          ? `The initial HTML contains no text in the body. ${TAIL}`
          : `The initial HTML contains little text in the body (${characters}, ${textRatio}% of the HTML). ${TAIL}`,
      ),
    ];
  },
};
