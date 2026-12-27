/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `compare` requirement checking (#5138 PR 3, plan §4.7) — split out of
 * `rule-engine-sets.ts` once that file crossed the module-size budget.
 * Per-entity like `element` (reads two `Subject`s instead of matching one
 * against an operand), not a set kind — reuses `describeSubject`/`baseRow`
 * from `rule-engine-sets.ts` rather than duplicating them.
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import type { CheckKind, EntityResult, FailureReasonCode } from '@ifc-lite/ids';
import { numericOpMatches } from '../filter/filter-ops.js';
import type { FilteredElement } from '../filter/filter-evaluate.js';
import { readSubjectWholeWithCache } from '../filter/read-subject.js';
import type { RunCache } from './run-cache.js';
import type { CompareRequirement } from '../rule-set/rule-set.js';
import { OP_LABEL, type ValidationOpts } from './rule-engine-requirements.js';
import { baseRow, describeSubject } from './rule-engine-sets.js';
import { maybeYieldChunk, finalProgress, type RuleEngineProgress } from './rule-engine-chunk.js';

/** ISO-8601 date or date-time — plan §4.7. No locale formats, no
 *  `IfcCalendarDate` reconstruction (deferred, plan §10). */
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/;

function parseIsoDate(value: string): number {
  if (!ISO_DATE_RE.test(value)) return Number.NaN;
  // Date.parse rolls e.g. February 30 into March. Check the written day
  // before applying a time-zone offset, which can legitimately change it.
  const day = Date.parse(value.slice(0, 10));
  if (new Date(day).getUTCDate() !== Number(value.slice(8, 10))) return Number.NaN;
  return value.length === 10 ? day : Date.parse(value);
}

export async function checkCompare(
  requirementId: string,
  requirement: CompareRequirement,
  applicable: readonly FilteredElement[],
  storesById: ReadonlyMap<string, IfcDataStore>,
  opts: ValidationOpts,
  ruleIndex: number,
  signal: AbortSignal | undefined,
  onProgress: ((p: RuleEngineProgress) => void) | undefined,
  runCache?: RunCache,
): Promise<{ entityResults: EntityResult[] }> {
  const expected = `${describeSubject(requirement.left)} ${OP_LABEL[requirement.op]} ${describeSubject(requirement.right)}`;
  const facetType: CheckKind = 'compare';
  const entityResults: EntityResult[] = [];

  for (let i = 0; i < applicable.length; i++) {
    const el = applicable[i];
    const store = storesById.get(el.modelId);
    if (!store) { await maybeYieldChunk(i + 1, applicable.length, ruleIndex, signal, onProgress); continue; }
    const ctx = { store, expressId: el.expressId };
    const left = readSubjectWholeWithCache(requirement.left, ctx, runCache, el.ifcType);
    const right = readSubjectWholeWithCache(requirement.right, ctx, runCache, el.ifcType);
    let passed = false;
    let reason: FailureReasonCode | undefined;
    let actual: string;

    if (!left.present || !right.present) {
      reason = 'absent';
      actual = `${left.present ? String(left.values[0]) : '""'} ⟂ ${right.present ? String(right.values[0]) : '""'}`;
    } else if ((requirement.valueType ?? 'number') === 'date') {
      const lv = String(left.values[0]);
      const rv = String(right.values[0]);
      actual = `${lv} ⟂ ${rv}`;
      const leftTime = parseIsoDate(lv);
      const rightTime = parseIsoDate(rv);
      if (!Number.isFinite(leftTime) || !Number.isFinite(rightTime)) {
        reason = 'notDate';
      } else {
        passed = numericOpMatches(requirement.op, leftTime, rightTime);
        reason = passed ? undefined : 'mismatch';
      }
    } else {
      const lv = Number(left.values[0]);
      const rv = Number(right.values[0]);
      actual = `${left.values[0]} ⟂ ${right.values[0]}`;
      if (!Number.isFinite(lv) || !Number.isFinite(rv)) {
        reason = 'notNumeric';
      } else {
        passed = numericOpMatches(requirement.op, lv, rv, opts);
        reason = passed ? undefined : 'mismatch';
      }
    }

    entityResults.push(baseRow(el, passed, {
      requirement: { id: requirementId, label: expected, optionality: 'required' },
      status: passed ? 'pass' : 'fail', facetType, checkedDescription: expected,
      failureReason: passed ? undefined : reason, actualValue: actual, expectedValue: expected,
    }));
    await maybeYieldChunk(i + 1, applicable.length, ruleIndex, signal, onProgress);
  }
  finalProgress(applicable.length, ruleIndex, signal, onProgress);
  return { entityResults };
}
