// Every threshold the checks use, with its source. Checked 14 Dec 2026: the
// Google pages were read directly; the vendor figures were confirmed through
// search results, because those sites refuse automated page fetches.
//
// Official Google guidance sets NO length or width limits:
// - Titles: "there's no limit on how long a <title> element can be"; title
//   links are "truncated ... as needed, typically to fit the device width";
//   "avoid unnecessarily long or verbose text".
//   https://developers.google.com/search/docs/appearance/title-link
// - Meta descriptions: "There's no limit on how long a meta description can
//   be"; snippets are truncated "typically to fit the device width", and are
//   "primarily created from the page content itself".
//   https://developers.google.com/search/docs/appearance/snippet
// - Headings: "Number and order of headings" is listed under things not to
//   focus on: "There's also no magical, ideal amount of headings".
//   https://developers.google.com/search/docs/fundamentals/seo-starter-guide
//
// The numbers below are therefore INDUSTRY RECOMMENDATIONS (SEO tool vendors,
// based on observed truncation), not Google rules. Outside the range a check
// returns `warn`, never `fail`.
//
// Exceptions: INITIAL_RENDER is this tool's own heuristic, not a vendor
// figure or a Google rule; BROKEN_LINKS holds execution limits, not SEO
// thresholds.

/**
 * title_length, in Unicode code points.
 * Screaming Frog, "Page Titles" (Learn SEO): minimum 30 characters, maximum
 * 60 characters; Google "typically displays between 50 and 60 characters".
 * https://www.screamingfrog.co.uk/learn-seo/page-title/
 * The SEO Spider uses the same limits ("Below 30 Characters", "Over 60
 * Characters" filters).
 */
export const TITLE_LENGTH = { min: 30, max: 60 } as const;

/**
 * title_pixel_width: estimated width (see title-pixel-width.ts).
 * Screaming Frog, "Page Titles" (Learn SEO): a desktop "pixel cut off point
 * of around 580 pixels", maximum 580 pixels.
 * https://www.screamingfrog.co.uk/learn-seo/page-title/
 * Other vendors use 561–600 px; Google changes the limit without notice.
 * Font: Arial 20 px, the assumption SEO tools use for desktop titles.
 */
export const TITLE_PIXEL_WIDTH = { maxPx: 580, fontSizePx: 20 } as const;

/**
 * meta_description_length, in Unicode code points.
 * Minimum 70: Screaming Frog SEO Spider "Below 70 Characters" filter.
 * https://www.screamingfrog.co.uk/guides/meta-description/
 * Maximum 160: Rank Math recommends "between 50-160 characters".
 * https://rankmath.com/kb/ideal-meta-description-length/
 * (Screaming Frog flags "Over 155 Characters"; 160 is the more lenient end.
 * The same 50–160 range is often attributed to Moz; its page could not be
 * checked, so it is not cited here.)
 */
export const META_DESCRIPTION_LENGTH = { min: 70, max: 160 } as const;

/**
 * initial_render: THIS TOOL'S OWN HEURISTIC, not a Google rule, a vendor
 * figure or a ranking factor. Google publishes no minimum amount of text and
 * no text-to-HTML ratio. `warn` only when BOTH hold (never `fail`):
 * - minTextLength 150 code points of body text: about 25 English words, two
 *   sentences. More than a loading message or a few navigation links; less
 *   than the main content of almost any real page.
 * - minTextRatioPercent 5 (text length / HTML length, as a percentage): a
 *   small hand-written page with a heading and a sentence is well above it;
 *   the HTML of an app shell is mostly script, link and meta tags, so its
 *   ratio is near 0.
 * A low ratio alone never warns: server-rendered apps add large inline
 * scripts and hydration data to pages with plenty of text.
 */
export const INITIAL_RENDER = {
  minTextLength: 150,
  minTextRatioPercent: 5,
} as const;

/**
 * broken_links: execution limits, not SEO thresholds (implementation plan,
 * task 2.4; docs/adr/0002-safe-fetcher.md). At most maxLinks unique links,
 * internal first; concurrency requests at a time; each link check has at
 * most LINK_DEADLINE_MS (5 s, SafeFetcher) and never more than the budget
 * left. No request starts once less than minRequestMs of the totalBudgetMs
 * remains: those links are unverified (`time_budget`). Bounds the check at
 * about 15 s in a synchronous audit.
 */
export const BROKEN_LINKS = {
  maxLinks: 50,
  concurrency: 5,
  totalBudgetMs: 15_000,
  minRequestMs: 1_000,
} as const;
