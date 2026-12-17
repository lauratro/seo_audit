import type { CheckId } from './check-id.js';
import type { CheckStatus } from './check-status.js';

/**
 * One measured value. JSON primitives only, so a result can be stored and
 * sent to the frontend as-is. Structural data only, never text from the
 * analysed page: a string is a short lowercase identifier such as "h2" or
 * "relative_url" (enforced by the engine's validation).
 */
export type MeasuredValue = string | number | boolean | null;

/**
 * One element-level detail of a result, e.g. one skipped heading level:
 * `{ position: 5, fromLevel: 2, toLevel: 4 }`. Flat, same value rules as
 * MeasuredValue.
 */
export type CheckDetail = Record<string, MeasuredValue>;

/** The outcome of one CheckId for one audit. */
export interface CheckResult {
  checkId: CheckId;
  status: CheckStatus;
  /** Exact measured values, e.g. `{ length: 78 }`. */
  measured: Record<string, MeasuredValue>;
  /** Short, factual English sentence. */
  message: string;
  /**
   * Optional per-element data, at most 50 items (MAX_DETAILS in the
   * backend). Totals stay in `measured`, so a capped list never hides how
   * many there are.
   */
  details?: CheckDetail[];
}
