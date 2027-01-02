/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Unread STEP record handling for `@ifc-lite/rules`.
 *
 * Mirrors `@ifc-lite/ids`: unreadable models fail closed via
 * `assertParsedEntities`, while partially read models mark only potentially
 * affected passing/uncertain rules as `notEvaluated` and never mask definite
 * failures.
 */

import {
  assertParsedEntities,
  getInheritanceChainAcrossSchemas,
  getUnreadRecords,
  type UnreadRecord,
} from '@ifc-lite/parser';
import { IfcTypeEnumFromString, IfcTypeEnumToString } from '@ifc-lite/data';
import { isStandaloneElementClass, unreadTypeLineage, type SpecificationResult } from '@ifc-lite/ids';
import type { EvaluatorModel } from '../filter/filter-evaluate.js';
import type { IfcTypeRule } from '../filter/filter-rules.js';
import { numericOpMatches, setOpMatches } from '../filter/filter-ops.js';
import type { AggregateRequirement, InformationRule, RuleBlock } from '../rule-set/rule-set.js';
import type { ValidationOpts } from './rule-engine-requirements.js';

/** Refuse any targeted model whose source cannot be reliably read. */
export function assertModelsReadable(models: readonly EvaluatorModel[]): void {
  for (const model of models) {
    if (model.store) assertParsedEntities(model.store, 'check');
  }
}

/** Collect structured unread records across all targeted models. */
export function collectModelUnreadRecords(models: readonly EvaluatorModel[]): UnreadRecord[] {
  const out: UnreadRecord[] = [];
  for (const model of models) {
    if (!model.store) continue;
    const unread = getUnreadRecords(model.store);
    if (unread.length > 0) out.push(...unread);
  }
  return out;
}

/** Mirrors `EntityTable.getTypeName`: grouped enum name when known, else declared class. */
function groupedTypeName(upper: string, exactName: string): string {
  const enumName = IfcTypeEnumToString(IfcTypeEnumFromString(upper));
  return enumName !== 'Unknown' ? enumName : exactName;
}

function typeRuleAllowsClass(
  rule: IfcTypeRule,
  exactName: string,
  groupedName: string,
  chain: readonly string[],
  opts: ValidationOpts,
  respectExactClass = true,
): boolean {
  const fold = { ...opts, caseSensitive: false };
  if (rule.op === 'notIn') {
    // `filter-evaluate-entity.ts` evaluates non-exact `ifcType` against the
    // grouped class (`EntityTable.getTypeName`), with `exactClass` applied as a
    // post-filter (and ignored inside `groupBy.universe`).
    if (!setOpMatches('notIn', groupedName, rule.values, fold)) return false;
    if (respectExactClass && rule.exactClass) {
      return setOpMatches('notIn', exactName, rule.values, opts);
    }
    return true;
  }
  if (respectExactClass && rule.exactClass) {
    return setOpMatches('in', exactName, rule.values, fold);
  }
  return setOpMatches('in', groupedName, rule.values, fold)
    || chain.some((cls) => setOpMatches('in', cls, rule.values, fold));
}

function groupsCouldMatchClass(
  groups: RuleBlock['groups'],
  exactName: string,
  groupedName: string,
  chain: readonly string[],
  opts: ValidationOpts,
  respectExactClass = true,
): boolean {
  if (groups.length === 0) return true;
  return groups.some((group) => {
    if (group.rules.length === 0) return true;
    const typeRules = group.rules.filter((r): r is IfcTypeRule => r.kind === 'ifcType');
    if (typeRules.length === 0) return true;
    if (group.combinator === 'OR') {
      if (typeRules.length < group.rules.length) return true;
      return typeRules.some((r) => typeRuleAllowsClass(r, exactName, groupedName, chain, opts, respectExactClass));
    }
    return typeRules.every((r) => typeRuleAllowsClass(r, exactName, groupedName, chain, opts, respectExactClass));
  });
}

function blockUsesParent(block: RuleBlock | undefined): boolean {
  return block?.groups.some((g) => g.rules.some((r) => r.kind === 'parent')) ?? false;
}

function ruleUsesParent(rule: InformationRule): boolean {
  if (blockUsesParent(rule.applicability)) return true;
  const req = rule.requirement;
  if (req.kind === 'element') return blockUsesParent(req.block);
  if (req.kind === 'unique') return req.subject.kind === 'parent';
  if (req.kind === 'aggregate') {
    return req.subject?.kind === 'parent'
      || req.groupBy?.subject.kind === 'parent'
      || blockUsesParent(req.groupBy?.universe);
  }
  if (req.kind === 'compare') return req.left.kind === 'parent' || req.right.kind === 'parent';
  return false;
}

function unreadRecordBound(record: UnreadRecord): number {
  if (record.unbounded) return Infinity;
  if (typeof record.count === 'number' && Number.isFinite(record.count) && record.count >= 0) return record.count;
  if (record.entityType === null && record.expressId === null) return Infinity;
  return 1;
}

/** True when adding `0 <= k <= maxAdditional` matching elements could turn a failed `count` aggregate into a pass. */
function countAggregateCanRecover(
  currentCount: number,
  req: AggregateRequirement,
  maxAdditional: number,
  opts: ValidationOpts,
): boolean {
  if (maxAdditional <= 0) return false;
  const target = req.value;
  switch (req.op) {
    case 'lt':
    case 'lte':
      // Adding entities only increases count; an already-violated upper bound can never recover.
      return false;
    case 'gt':
    case 'gte':
      return !Number.isFinite(maxAdditional) || numericOpMatches(req.op, currentCount + maxAdditional, target, opts);
    case 'eq': {
      // If count already exceeds target (and failed eq), adding more entities moves further away.
      if (currentCount > target) return false;
      if (!Number.isFinite(maxAdditional)) {
        const nearest = Math.max(currentCount + 1, Math.round(target));
        return numericOpMatches('eq', nearest, target, opts)
          || numericOpMatches('eq', Math.max(currentCount + 1, Math.floor(target)), target, opts)
          || numericOpMatches('eq', Math.max(currentCount + 1, Math.ceil(target)), target, opts);
      }
      const hi = currentCount + maxAdditional;
      for (const candidate of [Math.floor(target), Math.round(target), Math.ceil(target), hi]) {
        if (candidate >= currentCount && candidate <= hi && numericOpMatches('eq', candidate, target, opts)) {
          return true;
        }
      }
      return false;
    }
    case 'ne':
      return !Number.isFinite(maxAdditional) || numericOpMatches('ne', currentCount + maxAdditional, target, opts);
  }
}

/** True when `record` could change the verdict of `rule`. */
export function unreadRecordAffectsRule(
  record: UnreadRecord,
  rule: InformationRule,
  opts: ValidationOpts,
): boolean {
  if (!record.entityType || !isStandaloneElementClass(record.entityType)) return true;
  if (ruleUsesParent(rule)) return true;
  const upper = record.entityType.toUpperCase();
  const chain = getInheritanceChainAcrossSchemas(upper);
  const lineage = [...unreadTypeLineage(upper)];
  if (lineage.length === 0) return true;
  const exactName = chain[0] ?? upper;
  const groupedName = groupedTypeName(upper, exactName);
  if (groupsCouldMatchClass(rule.applicability.groups, exactName, groupedName, lineage, opts)) return true;
  if (
    rule.requirement.kind === 'aggregate' &&
    rule.requirement.groupBy?.universe &&
    groupsCouldMatchClass(rule.requirement.groupBy.universe.groups, exactName, groupedName, lineage, opts, false)
  ) {
    return true;
  }
  return false;
}

/** Apply affecting unread records to a finalized rule result. */
export function applyUnreadRecordsToRuleResult(
  result: SpecificationResult,
  unread: readonly UnreadRecord[],
  rule: InformationRule,
  opts: ValidationOpts,
): SpecificationResult {
  // Clean files must remain 100% identical to `main`, even when `result.error` is set.
  if (unread.length === 0) return result;

  const byId = new Map<number | null, Set<string>>();
  const usesParent = ruleUsesParent(rule);
  let maxAdditional = 0;
  for (const record of unread) {
    if (!unreadRecordAffectsRule(record, rule, opts)) continue;
    let reasons = byId.get(record.expressId);
    if (!reasons) byId.set(record.expressId, reasons = new Set());
    reasons.add(record.reason);
    maxAdditional += (!record.entityType || !isStandaloneElementClass(record.entityType) || usesParent)
      ? Infinity
      : unreadRecordBound(record);
  }
  if (byId.size === 0) return result;

  const notEvaluated = Array.from(byId, ([expressId, reasons]) => ({
    expressId,
    reason: [...reasons].join(' '),
  }));
  if (result.error !== undefined) {
    return result.notEvaluated?.length ? result : { ...result, notEvaluated };
  }

  const cardinality = result.cardinalityResult;
  const exceededMax = cardinality?.passed === false &&
    cardinality.maxExpected !== undefined &&
    cardinality.maxExpected !== 'unbounded' &&
    result.applicableCount > cardinality.maxExpected;
  const missedMin = cardinality?.passed === false &&
    cardinality.minExpected !== undefined &&
    result.applicableCount < cardinality.minExpected;
  const definiteCardinality = exceededMax || (
    missedMin && result.applicableCount + maxAdditional < (cardinality.minExpected ?? 0)
  );
  const failedSets = (result.setResults ?? []).filter((s) => !s.passed);
  const definiteAggregateSetFailure = rule.requirement.kind === 'aggregate' && failedSets.some((s) => {
    if (s.failureReason === 'mismatch') return true;
    if (rule.requirement.kind !== 'aggregate' || rule.requirement.fn !== 'count') return false;
    return !countAggregateCanRecover(s.members.length, rule.requirement, maxAdditional, opts);
  });
  const definiteFailure = rule.requirement.kind === 'aggregate'
    ? result.entityResults.some((e) => !e.passed) || definiteCardinality || definiteAggregateSetFailure
    : result.failedCount > 0 || failedSets.length > 0 || definiteCardinality;

  if (definiteFailure) return { ...result, notEvaluated };
  return {
    ...result,
    status: 'fail',
    passRate: result.passRate === 100 ? 0 : result.passRate,
    cardinalityResult: undefined,
    notEvaluated,
    error: `Specification could not be checked. ${notEvaluated[0].reason}`,
  };
}
