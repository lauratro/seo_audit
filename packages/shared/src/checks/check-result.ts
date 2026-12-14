import type { CheckId } from './check-id.js';
import type { CheckStatus } from './check-status.js';

/**
 * One measured value. JSON primitives only, so a result can be stored and
 * sent to the frontend as-is.
 */
export type MeasuredValue = string | number | boolean | null;

/** The outcome of one CheckId for one audit. */
export interface CheckResult {
  checkId: CheckId;
  status: CheckStatus;
  /** Exact measured values, e.g. `{ length: 78 }`. */
  measured: Record<string, MeasuredValue>;
  /** Short, factual English sentence. */
  message: string;
}
