import type {
  CheckDetail,
  CheckId,
  CheckResult,
  CheckStatus,
  MeasuredValue,
} from '@seo-audit/shared';
import type { CheerioAPI } from 'cheerio';

/**
 * What the engine needs to know about a fetched page. Plain data: the engine
 * knows nothing about SafeFetcher or HTTP handling, and only runs on a page
 * that has HTML (the audit service decides that).
 */
export interface EngineInput {
  requestedUrl: URL;
  /** After redirects. */
  finalUrl: URL;
  httpStatus: number;
  /** Lowercase header names. */
  headers: Readonly<Record<string, string>>;
  html: string;
}

/** Everything a check may read. `$` is parsed once and shared: read only. */
export interface CheckContext extends EngineInput {
  $: CheerioAPI;
}

/**
 * One check module. It declares the CheckIds it measures and returns exactly
 * one result for each of them, e.g. title.check.ts → title_presence,
 * title_length, title_pixel_width. Checks are pure: no network, no DB, no
 * clock, and they never modify `$`.
 */
export interface Check {
  readonly ids: readonly CheckId[];
  run(context: CheckContext): CheckResult[] | Promise<CheckResult[]>;
}

/**
 * At most this many `details` per result: a product limit that keeps stored
 * results and the report small, not an SEO rule. A check keeps its list
 * within it and reports the full total in `measured`; a longer list fails
 * validation and the check's ids become not_checked.
 */
export const MAX_DETAILS = 50;

/** Builds one result; keeps the check files short. */
export function result(
  checkId: CheckId,
  status: CheckStatus,
  measured: Record<string, MeasuredValue>,
  message: string,
  details?: CheckDetail[],
): CheckResult {
  return details === undefined
    ? { checkId, status, measured, message }
    : { checkId, status, measured, message, details };
}
