import type { CheckDetail } from '@seo-audit/shared';

import { type Check, MAX_DETAILS, result } from '../check.js';

type Issue =
  | 'empty_script'
  | 'invalid_json'
  | 'invalid_root'
  | 'invalid_node'
  | 'empty_object'
  | 'empty_array'
  | 'missing_context'
  | 'missing_type';

/**
 * fail: JSON syntax (JSON-LD 1.1 §9: valid JSON text) and JSON-LD structure
 * (§9 top level, §9.4 @graph values). warn: SEO heuristics; a node without
 * @context or @type is still valid JSON-LD.
 */
const SEVERITY: Readonly<Record<Issue, 'fail' | 'warn'>> = {
  empty_script: 'fail',
  invalid_json: 'fail',
  invalid_root: 'fail',
  invalid_node: 'fail',
  empty_object: 'warn',
  empty_array: 'warn',
  missing_context: 'warn',
  missing_type: 'warn',
};

const DESCRIPTIONS: Readonly<Record<Issue, string>> = {
  empty_script: 'the script is empty',
  invalid_json:
    'the content is not valid JSON, so search engines cannot read it',
  invalid_root: 'the top level is not an object or an array of objects',
  invalid_node: 'an item of the top-level array or of @graph is not an object',
  empty_object: 'an object has no properties',
  empty_array: 'an array or @graph has no items',
  missing_context:
    'a top-level item has no @context, so search engines may not map its properties to a vocabulary such as schema.org',
  missing_type:
    'a top-level item has no @type, so search engines may not be able to tell what it describes',
};

type JsonObject = Record<string, unknown>;

/** A top-level node waiting to be inspected, with its inherited context. */
interface Pending {
  value: unknown;
  inheritedContext: boolean;
}

/**
 * structured_data_presence, structured_data_validity.
 *
 * JSON-LD only: every <script type="application/ld+json"> in <head> or
 * <body> (type trimmed, case-insensitive, parameters ignored), except inside
 * <template>. Presence counts every script, empty or broken. Validity
 * parses each script on its own (JSON-LD 1.1 §7.3: a standalone document,
 * so no context is shared between scripts) and checks only basic syntax
 * and structure: no remote context, no schema.org or rich result rules.
 * Scripts are read with .text(); the shared document is never changed.
 *
 * Top-level nodes are the root object, each root array item and each
 * @graph item, at any depth, walked with a queue (no recursion). Only they
 * are checked for @context and @type; nested values never are.
 * - Context: the node's own @context, else the one inherited from an
 *   enclosing @graph object; an explicit `@context: null` resets it. Items
 *   of a root array inherit nothing.
 * - Type: a non-empty string, or a non-empty array of non-empty strings.
 *   A node reference (an @id and no other property) needs none.
 * - An object with @graph is a pure wrapper when it has no other property
 *   than @context; otherwise its own properties make it a node as well.
 *
 * Absence of JSON-LD is `info`: structured data is optional (Google Search
 * Central, "Intro to structured data"), and Microdata, RDFa and JSON-LD
 * added by JavaScript are not seen.
 *
 * measured: presence `{ count }`; validity `{ scriptCount,
 * validScriptCount, warningScriptCount, invalidScriptCount, issueCount }`.
 * Each script counts once, by its most severe issue. issueCount counts
 * distinct script/issue pairs (an issue found in several nodes of one
 * script counts once), even beyond MAX_DETAILS.
 * details (validity): `{ position, issue }`, position = 1-based script
 * number; at most MAX_DETAILS. Never JSON-LD content, values or the
 * parser's error message.
 */
export const structuredDataCheck: Check = {
  ids: ['structured_data_presence', 'structured_data_validity'],

  run({ $ }) {
    const scripts = $('script[type]')
      .toArray()
      .filter(
        (element) =>
          isJsonLdType($(element).attr('type') ?? '') &&
          // Template content has no <html> ancestor: it is never rendered.
          $(element).parents('html').length > 0,
      );
    const count = scripts.length;

    const presence =
      count > 0
        ? result(
            'structured_data_presence',
            'pass',
            { count },
            count === 1
              ? 'The page has 1 JSON-LD structured data block.'
              : `The page has ${count} JSON-LD structured data blocks.`,
          )
        : result(
            'structured_data_presence',
            'info',
            { count },
            'The page has no JSON-LD structured data. Structured data is optional; it can make the page eligible for rich results. Microdata, RDFa and JSON-LD added by JavaScript are not checked.',
          );

    // Every issue is collected; only the first MAX_DETAILS are listed.
    const found: { position: number; issue: Issue }[] = [];
    let validScriptCount = 0;
    let warningScriptCount = 0;
    let invalidScriptCount = 0;
    for (const [index, script] of scripts.entries()) {
      const issues = inspectScript($(script).text());
      if (issues.some((i) => SEVERITY[i] === 'fail')) invalidScriptCount += 1;
      else if (issues.length > 0) warningScriptCount += 1;
      else validScriptCount += 1;
      for (const issue of issues) found.push({ position: index + 1, issue });
    }

    const measured = {
      scriptCount: count,
      validScriptCount,
      warningScriptCount,
      invalidScriptCount,
      issueCount: found.length,
    };
    const details: CheckDetail[] = found.slice(0, MAX_DETAILS);

    if (count === 0) {
      return [
        presence,
        result(
          'structured_data_validity',
          'not_applicable',
          measured,
          'There is no JSON-LD structured data to validate.',
          details,
        ),
      ];
    }

    if (found.length === 0) {
      return [
        presence,
        result(
          'structured_data_validity',
          'pass',
          measured,
          count === 1
            ? 'The JSON-LD block is valid JSON with a basic structure.'
            : `All ${count} JSON-LD blocks are valid JSON with a basic structure.`,
          details,
        ),
      ];
    }

    const status = invalidScriptCount > 0 ? 'fail' : 'warn';
    // The most severe issue, taken from the full list, not the listed one.
    const worst =
      found.find(({ issue }) => SEVERITY[issue] === status) ?? found[0];
    const description = DESCRIPTIONS[worst.issue];
    const message =
      found.length === 1
        ? `The JSON-LD structured data has one issue, in block ${worst.position}: ${description}.`
        : `The JSON-LD structured data has ${found.length} issues; the most severe, in block ${worst.position}: ${description}.`;

    return [
      presence,
      result('structured_data_validity', status, measured, message, details),
    ];
  },
};

function isJsonLdType(type: string): boolean {
  return type.split(';')[0].trim().toLowerCase() === 'application/ld+json';
}

/** The distinct issues of one script, in the order found. */
function inspectScript(text: string): Issue[] {
  const content = text.trim(); // also removes a byte order mark
  if (content === '') return ['empty_script'];

  let data: unknown;
  try {
    data = JSON.parse(content);
  } catch {
    return ['invalid_json']; // the parser's message is never kept
  }

  const issues = new Set<Issue>();
  const queue: Pending[] = [];
  if (Array.isArray(data)) {
    if (data.length === 0) issues.add('empty_array');
    // Items of a root array share no context.
    for (const value of data) queue.push({ value, inheritedContext: false });
  } else if (isObject(data)) {
    queue.push({ value: data, inheritedContext: false });
  } else {
    return ['invalid_root'];
  }

  // A queue instead of recursion: deeply nested @graph cannot overflow.
  for (let next = 0; next < queue.length; next++) {
    const { value, inheritedContext } = queue[next];
    if (!isObject(value)) {
      issues.add('invalid_node');
      continue;
    }
    const keys = Object.keys(value);
    if (keys.length === 0) {
      issues.add('empty_object');
      continue;
    }

    // An explicit "@context": null resets the inherited context.
    const hasContext = Object.hasOwn(value, '@context')
      ? value['@context'] !== null
      : inheritedContext;
    const ownKeys = keys.filter((k) => k !== '@context' && k !== '@graph');

    if (Object.hasOwn(value, '@graph')) {
      const graph = value['@graph'];
      const nodes = Array.isArray(graph) ? graph : [graph];
      if (nodes.length === 0) issues.add('empty_array');
      for (const node of nodes) {
        queue.push({ value: node, inheritedContext: hasContext });
      }
      // A pure wrapper describes nothing itself.
      if (ownKeys.length === 0) continue;
    }

    if (!hasContext) issues.add('missing_context');
    const isReference =
      Object.hasOwn(value, '@id') && ownKeys.every((k) => k === '@id');
    if (!isReference && !hasType(value['@type'])) issues.add('missing_type');
  }
  return [...issues];
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A non-empty string, or a non-empty array of non-empty strings. */
function hasType(type: unknown): boolean {
  const isName = (t: unknown) => typeof t === 'string' && t.trim() !== '';
  return (
    isName(type) ||
    (Array.isArray(type) && type.length > 0 && type.every(isName))
  );
}
