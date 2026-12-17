import { readFileSync } from 'node:fs';

import type { CheckId, CheckResult, CheckStatus } from '@seo-audit/shared';
import { load } from 'cheerio';

import type { CheckContext, EngineInput } from '../../src/engine/check.js';

// Helpers for engine and check tests. Never run as tests.

const FIXTURES = new URL('../fixtures/', import.meta.url);

/** Reads test/fixtures/<checkId>/<status>.html. */
export function fixture(checkId: CheckId, status: CheckStatus): string {
  return readFileSync(new URL(`${checkId}/${status}.html`, FIXTURES), 'utf8');
}

/** An engine input for a 200 page at `pageUrl` (default https://example.com/). */
export function inputFor(
  html: string,
  pageUrl = 'https://example.com/',
): EngineInput {
  const url = new URL(pageUrl);
  return {
    requestedUrl: url,
    finalUrl: url,
    httpStatus: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
    html,
  };
}

/** A check context, parsed the same way the engine parses. */
export function contextFor(html: string, pageUrl?: string): CheckContext {
  return { ...inputFor(html, pageUrl), $: load(html) };
}

/** Wraps a <head> and <body> fragment into a full document. */
export function page(head: string, body = ''): string {
  return `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;
}

/** The single result for `checkId`; fails the test if there isn't exactly one. */
export function resultFor(
  results: readonly CheckResult[],
  checkId: CheckId,
): CheckResult {
  const matches = results.filter((r) => r.checkId === checkId);
  if (matches.length !== 1) {
    throw new Error(`expected one ${checkId} result, got ${matches.length}`);
  }
  return matches[0];
}
