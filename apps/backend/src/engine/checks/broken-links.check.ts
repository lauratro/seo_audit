import type { CheckDetail } from '@seo-audit/shared';
import type { CheerioAPI } from 'cheerio';

import { LINK_DEADLINE_MS } from '../../fetcher/service/safe-fetcher.service.js';
import { type Check, result } from '../check.js';
import type { LinkChecker, LinkOutcome } from '../link-checker.js';
import { siteHost } from '../site-host.js';
import { BROKEN_LINKS } from '../thresholds.js';

/** A unique link to check. The URL stays in memory: never in a result. */
interface Link {
  url: URL;
  /** 1-based position of its first <a href> among the page's anchors. */
  position: number;
  internal: boolean;
}

/** A link outcome, including the two reasons set by this check itself. */
type Outcome =
  | LinkOutcome
  | {
      outcome: 'unverified';
      status: null;
      reason: 'credentials_in_url' | 'time_budget';
    };

export interface BrokenLinksOptions {
  /** Milliseconds from any fixed point; injected for deterministic tests. */
  now?: () => number;
}

/**
 * broken_links.
 *
 * Extraction: every <a href> outside <template>. Its 1-based position among
 * those anchors (document order) identifies a link in the result. hrefs
 * are trimmed and resolved against the first <base href> (when it is
 * http(s)) or finalUrl; empty, fragment-only, unparseable, non-http(s) and
 * self links are skipped. The fragment is removed and duplicates merged,
 * keeping the first position; the query is kept (?page=2 is another page).
 *
 * Selection: internal links (same siteHost as finalUrl), then external
 * ones, each in document order, at most BROKEN_LINKS.maxLinks.
 *
 * Verification: the injected LinkChecker (SafeFetcher: HEAD, GET on 405,
 * 404/410 confirmed with GET), BROKEN_LINKS.concurrency at a time, each
 * with at most LINK_DEADLINE_MS and never more than the budget left. No
 * check starts with less than minRequestMs of the budget left
 * (`time_budget`). A URL with credentials is never requested
 * (`credentials_in_url`).
 *
 * Status: no eligible link → not_applicable; any broken → fail; nothing
 * verified → not_checked; some unverified → warn; else pass.
 *
 * measured: uniqueLinkCount, internalLinkCount, externalLinkCount,
 * selectedLinkCount, availableLinkCount, brokenLinkCount,
 * unverifiedLinkCount, allLinksSelected.
 * details: one `{ position, internal, outcome, status, reason }` per broken
 * link, then per unverified link, by position (at most maxLinks, within
 * MAX_DETAILS). Never a URL, host, path, query or anchor text.
 */
export function createBrokenLinksCheck(
  checker: LinkChecker,
  { now = () => performance.now() }: BrokenLinksOptions = {},
): Check {
  return {
    ids: ['broken_links'],

    async run({ $, finalUrl }) {
      const links = extractLinks($, finalUrl);
      const internal = links.filter((link) => link.internal);
      const external = links.filter((link) => !link.internal);
      const selected = [...internal, ...external].slice(
        0,
        BROKEN_LINKS.maxLinks,
      );
      const outcomes = await verify(selected, checker, now);

      const count = (outcome: Outcome['outcome']) =>
        outcomes.filter((o) => o.outcome === outcome).length;
      const availableLinkCount = count('available');
      const brokenLinkCount = count('broken');
      const unverifiedLinkCount = count('unverified');
      const selectedLinkCount = selected.length;
      const allLinksSelected = selectedLinkCount === links.length;
      const measured = {
        uniqueLinkCount: links.length,
        internalLinkCount: internal.length,
        externalLinkCount: external.length,
        selectedLinkCount,
        availableLinkCount,
        brokenLinkCount,
        unverifiedLinkCount,
        allLinksSelected,
      };

      // Broken first, then unverified, each by position. Available links
      // are not listed.
      const problems = selected
        .map((link, index) => ({ link, outcome: outcomes[index] }))
        .filter(({ outcome }) => outcome.outcome !== 'available')
        .sort(
          (a, b) =>
            rank(a.outcome) - rank(b.outcome) ||
            a.link.position - b.link.position,
        );
      const details: CheckDetail[] = problems.map(({ link, outcome }) => ({
        position: link.position,
        internal: link.internal,
        outcome: outcome.outcome,
        status: outcome.status,
        reason: outcome.reason,
      }));

      if (links.length === 0) {
        return [
          result(
            'broken_links',
            'not_applicable',
            measured,
            'The page has no http or https links to check.',
            details,
          ),
        ];
      }

      const where = allLinksSelected ? 'on the page' : 'selected for checking';
      const total = `${selectedLinkCount} ${selectedLinkCount === 1 ? 'link' : 'links'} ${where}`;
      const sample = allLinksSelected
        ? ''
        : ` The page has ${links.length} unique links; internal links were selected first, and the other ${links.length - selectedLinkCount} were not checked.`;
      const available =
        availableLinkCount === 0
          ? ''
          : ` ${availableLinkCount} ${availableLinkCount === 1 ? 'is' : 'are'} available.`;

      if (brokenLinkCount > 0) {
        const unverified =
          unverifiedLinkCount === 0
            ? ''
            : ` ${unverifiedLinkCount} ${unverifiedLinkCount === 1 ? 'link' : 'links'} could not be verified (for example a timeout, 403 or 5xx response), so ${unverifiedLinkCount === 1 ? 'it is' : 'they are'} not counted as broken.`;
        return [
          result(
            'broken_links',
            'fail',
            measured,
            `${brokenLinkCount} of ${total} ${brokenLinkCount === 1 ? 'is' : 'are'} broken (404 or 410, confirmed with GET).${unverified}${available}${sample}`,
            details,
          ),
        ];
      }
      if (availableLinkCount === 0) {
        return [
          result(
            'broken_links',
            'not_checked',
            measured,
            `None of ${total} could be verified (for example timeouts, 403 or 5xx responses), so no link is confirmed available or broken.${sample}`,
            details,
          ),
        ];
      }
      if (unverifiedLinkCount > 0) {
        return [
          result(
            'broken_links',
            'warn',
            measured,
            `${unverifiedLinkCount} of ${total} could not be verified (for example a timeout, 403 or 5xx response); none is confirmed broken. A link that could not be verified is not necessarily broken.${available}${sample}`,
            details,
          ),
        ];
      }
      return [
        result(
          'broken_links',
          'pass',
          measured,
          selectedLinkCount === 1
            ? `The only link ${where} is available.${sample}`
            : `All ${total} are available.${sample}`,
          details,
        ),
      ];
    },
  };
}

/** The unique, eligible links of the page, in document order. */
function extractLinks($: CheerioAPI, finalUrl: URL): Link[] {
  const base = baseUrl($, finalUrl);
  const self = withoutFragment(finalUrl);
  const pageHost = siteHost(finalUrl);
  const links = new Map<string, Link>();

  // Template content has no <html> ancestor: it is never rendered.
  const anchors = $('a[href]')
    .toArray()
    .filter((element) => $(element).parents('html').length > 0);
  for (const [index, element] of anchors.entries()) {
    const href = ($(element).attr('href') ?? '').trim();
    if (href === '' || href.startsWith('#') || !URL.canParse(href, base)) {
      continue;
    }
    const url = new URL(href, base);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') continue;
    url.hash = '';
    if (url.href === self || links.has(url.href)) continue;
    links.set(url.href, {
      url,
      position: index + 1,
      internal: siteHost(url) === pageHost,
    });
  }
  return [...links.values()];
}

/** The first <base href> outside <template>, when it is http(s). */
function baseUrl($: CheerioAPI, finalUrl: URL): URL {
  const element = $('base[href]')
    .toArray()
    .find((base) => $(base).parents('html').length > 0);
  const href = element === undefined ? '' : ($(element).attr('href') ?? '');
  if (href.trim() === '' || !URL.canParse(href.trim(), finalUrl)) {
    return finalUrl;
  }
  const url = new URL(href.trim(), finalUrl);
  return url.protocol === 'http:' || url.protocol === 'https:' ? url : finalUrl;
}

/**
 * Checks the links, BROKEN_LINKS.concurrency at a time: each worker takes
 * the next link. Outcomes are in the same order as the links.
 */
async function verify(
  links: readonly Link[],
  checker: LinkChecker,
  now: () => number,
): Promise<Outcome[]> {
  const outcomes: Outcome[] = [];
  const start = now();
  let next = 0;

  const worker = async (): Promise<void> => {
    while (next < links.length) {
      const index = next++;
      const { url } = links[index];
      if (url.username !== '' || url.password !== '') {
        outcomes[index] = unverified('credentials_in_url');
        continue;
      }
      const remaining = BROKEN_LINKS.totalBudgetMs - (now() - start);
      if (remaining < BROKEN_LINKS.minRequestMs) {
        outcomes[index] = unverified('time_budget');
        continue;
      }
      outcomes[index] = await checker.check(
        url,
        Math.min(LINK_DEADLINE_MS, Math.floor(remaining)),
      );
    }
  };

  const workers = Math.min(BROKEN_LINKS.concurrency, links.length);
  await Promise.all(Array.from({ length: workers }, () => worker()));
  return outcomes;
}

function unverified(reason: 'credentials_in_url' | 'time_budget'): Outcome {
  return { outcome: 'unverified', status: null, reason };
}

function rank(outcome: Outcome): number {
  return outcome.outcome === 'broken' ? 0 : 1;
}

function withoutFragment(url: URL): string {
  const copy = new URL(url);
  copy.hash = '';
  return copy.href;
}
