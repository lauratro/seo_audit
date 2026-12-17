import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  CHECK_IDS,
  CHECK_STATUSES,
  type CheckId,
  type CheckResult,
} from '@seo-audit/shared';
import { load } from 'cheerio';
import { z } from 'zod';

import {
  type Check,
  type CheckContext,
  type EngineInput,
  MAX_DETAILS,
} from '../check.js';

/** Injection token for the list of checks the engine runs. */
export const ENGINE_CHECKS = Symbol('ENGINE_CHECKS');

// Strings in results are identifiers such as "h2" or "relative_url": no
// spaces, no capitals, no URLs. A safety net for the rule that no text from
// the analysed page is stored; each check is still responsible for emitting
// structural data only.
const IDENTIFIER = /^[a-z0-9_-]{1,40}$/;

// JSON primitives only; z.number() rejects NaN and Infinity.
const structuralValue = z.union([
  z.number(),
  z.boolean(),
  z.null(),
  z.string().regex(IDENTIFIER),
]);
const structuralRecord = z.record(z.string(), structuralValue);

// The shape every result must have. A check's output is validated like
// external data: a bug in one check must not produce a malformed result.
const checkResultSchema = z.strictObject({
  checkId: z.enum(CHECK_IDS),
  status: z.enum(CHECK_STATUSES),
  measured: structuralRecord,
  // Trimmed first, so a whitespace-only message is rejected as empty.
  message: z.string().trim().min(1),
  details: z.array(structuralRecord).max(MAX_DETAILS).optional(),
});
const checkResultsSchema = z.array(checkResultSchema);

/**
 * Why a check's ids were recorded as not_checked. These fixed texts are the
 * only diagnostics logged: never the error message, the check's output or
 * page content.
 */
const FAILURE_LOGS = {
  threw: 'Check threw an error',
  invalid: 'Check returned invalid results',
  validationFailed: 'Check results could not be validated',
} as const;

/**
 * Runs every check on one page and returns their results in catalogue order
 * (CHECK_IDS). The HTML is parsed once and shared by all checks. A check
 * that throws, rejects or returns invalid results does not stop the others:
 * each of its CheckIds is recorded as `not_checked`.
 */
@Injectable()
export class EngineService {
  private readonly logger = new Logger(EngineService.name);

  constructor(
    @Inject(ENGINE_CHECKS) private readonly checks: readonly Check[],
  ) {
    const seen = new Set<CheckId>();
    for (const id of checks.flatMap((check) => check.ids)) {
      if (seen.has(id)) {
        throw new Error(`Two checks declare the CheckId ${id}.`);
      }
      seen.add(id);
    }
  }

  async run(input: EngineInput): Promise<CheckResult[]> {
    const context: CheckContext = { ...input, $: load(input.html) };

    const results: CheckResult[] = [];
    for (const check of this.checks) {
      results.push(...(await this.runCheck(check, context)));
    }
    return results.sort(
      (a, b) => CHECK_IDS.indexOf(a.checkId) - CHECK_IDS.indexOf(b.checkId),
    );
  }

  private async runCheck(
    check: Check,
    context: CheckContext,
  ): Promise<CheckResult[]> {
    let output: unknown;
    try {
      output = await check.run(context);
    } catch {
      return this.notCheckedAfter('threw', check);
    }

    // Validation is inside the isolation boundary too: safeParse reports
    // invalid data as a result, but can still throw (e.g. a getter on the
    // output that throws).
    try {
      const parsed = checkResultsSchema.safeParse(output);
      if (parsed.success && coversExactly(parsed.data, check.ids)) {
        return parsed.data;
      }
      return this.notCheckedAfter('invalid', check);
    } catch {
      return this.notCheckedAfter('validationFailed', check);
    }
  }

  /** Logs the fixed reason and the CheckIds, and marks them not_checked. */
  private notCheckedAfter(
    reason: keyof typeof FAILURE_LOGS,
    check: Check,
  ): CheckResult[] {
    this.logger.error(
      `${FAILURE_LOGS[reason]}, recorded as not_checked: ${check.ids.join(', ')}`,
    );
    return check.ids.map(notChecked);
  }
}

/** True if there is exactly one result per declared id, and no other. */
function coversExactly(
  results: readonly CheckResult[],
  ids: readonly CheckId[],
): boolean {
  const returned = new Set(results.map((r) => r.checkId));
  return (
    results.length === ids.length &&
    returned.size === ids.length &&
    ids.every((id) => returned.has(id))
  );
}

function notChecked(checkId: CheckId): CheckResult {
  return {
    checkId,
    status: 'not_checked',
    measured: {},
    message: 'This check could not run.',
  };
}
