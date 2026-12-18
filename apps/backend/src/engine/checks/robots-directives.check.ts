import type { CheckDetail } from '@seo-audit/shared';

import { type Check, MAX_DETAILS, result } from '../check.js';

/**
 * Crawlers with their own rules: the meta tag name and the X-Robots-Tag
 * prefix, with the name used in messages. Add a crawler here (e.g.
 * bingbot: 'Bingbot') and parsing and evaluation apply to it unchanged.
 */
const CRAWLER_NAMES = { googlebot: 'Googlebot' } as const;
type Crawler = keyof typeof CRAWLER_NAMES;
const CRAWLERS = Object.keys(CRAWLER_NAMES) as Crawler[];

type Scope = 'generic' | Crawler;
type Source = 'meta' | 'header';

const DIRECTIVES = [
  'index',
  'follow',
  'all',
  'noindex',
  'nofollow',
  'none',
] as const;
type Directive = (typeof DIRECTIVES)[number];
type Effect = 'index' | 'follow' | 'noindex' | 'nofollow';
type Restriction = 'noindex' | 'nofollow';

/** What each directive means: `all` and `none` are shorthands. */
const EFFECTS: Readonly<Record<Directive, readonly Effect[]>> = {
  index: ['index'],
  follow: ['follow'],
  all: ['index', 'follow'],
  noindex: ['noindex'],
  nofollow: ['nofollow'],
  none: ['noindex', 'nofollow'],
};

/** Rules whose value contains a colon: never read as a crawler prefix. */
const VALUE_RULES = new Set([
  'max-snippet',
  'max-image-preview',
  'max-video-preview',
  'unavailable_after',
]);

interface Declaration {
  directive: Directive;
  scope: Scope;
  source: Source;
}

/**
 * robots_directives.
 *
 * Reads <meta name="robots"> (generic) and <meta name="<crawler>"> anywhere
 * in the document (Google respects them in <body> too), ignoring those
 * inside <template>, and every X-Robots-Tag header. SafeFetcher joins
 * repeated X-Robots-Tag lines with "\n"; within a line, a "<crawler>:"
 * prefix applies to every directive after it (Google's example
 * "otherbot: noindex, nofollow"). Directives for unsupported crawlers are
 * ignored, never treated as generic. Everything is case-insensitive.
 *
 * Only index, follow, all, noindex, nofollow and none are evaluated; other
 * rules (nosnippet, max-snippet, ...) are ignored. A crawler's effective
 * rules are the generic ones plus its own; restrictions win ("the sum of
 * the negative rules", Google Search Central, "Robots meta tag,
 * data-nosnippet, and X-Robots-Tag specifications"). Contradictory rules
 * (index with noindex, follow with nofollow) are flagged: our audit rule.
 * Restrictions may be intentional: `warn`, never `fail`.
 *
 * measured: noindex, nofollow (effective for at least one supported
 * crawler), contradictory, declarationCount (distinct declarations).
 * details: one `{ directive, scope, source }` per distinct declaration,
 * meta tags first, in document order; at most MAX_DETAILS. The directive
 * is kept as written (`none` stays `none`). Never the raw content or value.
 */
export const robotsDirectivesCheck: Check = {
  ids: ['robots_directives'],

  run({ $, headers }) {
    const found: Declaration[] = [];

    for (const element of $('meta[name]').toArray()) {
      // Template content has no <html> ancestor: it is never rendered.
      if ($(element).parents('html').length === 0) continue;
      const scope = scopeOf(($(element).attr('name') ?? '').trim());
      if (scope === null) continue;
      for (const token of ($(element).attr('content') ?? '').split(',')) {
        const directive = asDirective(token);
        if (directive !== null) {
          found.push({ directive, scope, source: 'meta' });
        }
      }
    }

    for (const [name, value] of Object.entries(headers)) {
      if (name.toLowerCase() !== 'x-robots-tag') continue;
      for (const line of value.split('\n')) {
        found.push(...parseHeaderLine(line));
      }
    }

    // The same directive, scope and source counts once.
    const declarations = found.filter(
      (d, index) =>
        found.findIndex(
          (other) =>
            other.directive === d.directive &&
            other.scope === d.scope &&
            other.source === d.source,
        ) === index,
    );

    const generic = effectsOf(declarations, ['generic']);
    const perCrawler = CRAWLERS.map((crawler) => ({
      crawler,
      effects: effectsOf(declarations, ['generic', crawler]),
    }));

    const genericRestrictions = restrictionsIn(generic);
    const restricted = new Set<Restriction>(genericRestrictions);
    for (const { effects } of perCrawler) {
      for (const r of restrictionsIn(effects)) restricted.add(r);
    }
    const contradictory = [generic, ...perCrawler.map((c) => c.effects)].some(
      (effects) =>
        (effects.has('index') && effects.has('noindex')) ||
        (effects.has('follow') && effects.has('nofollow')),
    );

    const measured = {
      noindex: restricted.has('noindex'),
      nofollow: restricted.has('nofollow'),
      contradictory,
      declarationCount: declarations.length,
    };
    const details: CheckDetail[] = declarations
      .slice(0, MAX_DETAILS)
      .map(({ directive, scope, source }) => ({ directive, scope, source }));

    if (restricted.size === 0) {
      return [
        result(
          'robots_directives',
          'pass',
          measured,
          declarations.length === 0
            ? 'The page declares no robots directives, so search engines may index it and follow its links.'
            : 'The robots directives allow search engines to index the page and follow its links.',
          details,
        ),
      ];
    }

    // Generic restrictions first; then, per crawler, only what it adds.
    const sentences: string[] = [];
    if (genericRestrictions.length > 0) {
      sentences.push(
        `Search engines are asked ${describe(genericRestrictions)}.`,
      );
    }
    for (const { crawler, effects } of perCrawler) {
      const added = restrictionsIn(effects).filter(
        (r) => !genericRestrictions.includes(r),
      );
      if (added.length > 0) {
        const additionally =
          genericRestrictions.length > 0 ? 'additionally ' : '';
        sentences.push(
          `${CRAWLER_NAMES[crawler]} is ${additionally}asked ${describe(added)}.`,
        );
      }
    }
    if (contradictory) {
      sentences.push(
        'The page also declares contradictory directives; the more restrictive one applies.',
      );
    }
    sentences.push('This may be intentional.');

    return [
      result(
        'robots_directives',
        'warn',
        measured,
        sentences.join(' '),
        details,
      ),
    ];
  },
};

/** The scope of a meta tag name or header prefix; null if unsupported. */
function scopeOf(name: string): Scope | null {
  const lower = name.toLowerCase();
  if (lower === 'robots') return 'generic';
  return CRAWLERS.find((crawler) => crawler === lower) ?? null;
}

/** A supported directive, or null for anything else. */
function asDirective(token: string): Directive | null {
  const lower = token.trim().toLowerCase();
  return DIRECTIVES.find((directive) => directive === lower) ?? null;
}

/**
 * The supported declarations of one X-Robots-Tag line. A "<name>:" prefix
 * (other than a rule with a value, e.g. "max-snippet:20") starts that
 * crawler's scope for the rest of the line; an unsupported crawler's
 * directives are dropped.
 */
function parseHeaderLine(line: string): Declaration[] {
  const declarations: Declaration[] = [];
  let scope: Scope | null = 'generic';
  for (const raw of line.split(',')) {
    let token = raw.trim().toLowerCase();
    const prefix = /^([a-z0-9_.-]+)\s*:\s*(.*)$/.exec(token);
    if (prefix !== null && !VALUE_RULES.has(prefix[1])) {
      // "robots:" or "generic:" are not crawlers: unsupported too.
      scope = CRAWLERS.find((crawler) => crawler === prefix[1]) ?? null;
      token = prefix[2];
    }
    const directive = asDirective(token);
    if (scope !== null && directive !== null) {
      declarations.push({ directive, scope, source: 'header' });
    }
  }
  return declarations;
}

/** The effects of every declaration in the given scopes. */
function effectsOf(
  declarations: readonly Declaration[],
  scopes: readonly Scope[],
): Set<Effect> {
  const effects = new Set<Effect>();
  for (const { directive, scope } of declarations) {
    if (scopes.includes(scope)) {
      for (const effect of EFFECTS[directive]) effects.add(effect);
    }
  }
  return effects;
}

/** The restrictions among the effects, noindex first. */
function restrictionsIn(effects: ReadonlySet<Effect>): Restriction[] {
  return (['noindex', 'nofollow'] as const).filter((r) => effects.has(r));
}

function describe(restrictions: readonly Restriction[]): string {
  if (restrictions.length === 2) {
    return 'not to index the page or follow its links (noindex, nofollow)';
  }
  return restrictions[0] === 'noindex'
    ? 'not to index the page (noindex)'
    : "not to follow the page's links (nofollow)";
}
