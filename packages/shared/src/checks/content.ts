/** Checks on the page's content as delivered in the initial HTML. */
export const CONTENT_CHECK_IDS = [
  // Heuristic: amount and share of body text in the initial HTML response,
  // to spot pages that may depend on JavaScript. Not proof of what a browser
  // renders (no JavaScript runs, no CSS is evaluated).
  'initial_render',
] as const;

export type ContentCheckId = (typeof CONTENT_CHECK_IDS)[number];
