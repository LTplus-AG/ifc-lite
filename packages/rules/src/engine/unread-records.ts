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
import { isStandaloneElementClass, unreadTypeLineage, type SpecificationResult } from '@ifc-lite/ids';
import type { EvaluatorModel } from '../filter/filter-evaluate.js';
import type { IfcTypeRule } from '../filter/filter-rules.js';
import { setOpMatches } from '../filter/filter-ops.js';
import type { InformationRule, RuleBlock } from '../rule-set/rule-set.js';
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

function typeRuleAllowsClass(
  rule: IfcTypeRule,
  exactName: string,
  chain: readonly string[],
  opts: ValidationOpts,
  respectExactClass = true,
): boolean {
  const fold = { ...opts, caseSensitive: false };
  if ((respectExactClass && rule.exactClass) || rule.op === 'notIn') {
    return setOpMatches(rule.op, exactName, rule.values, fold);
  }
  return chain.some((cls) => setOpMatches(rule.op, cls, rule.values, fold));
}

function groupsCouldMatchClass(
  groups: RuleBlock['groups'],
  exactName: string,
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
      return typeRules.some((r) => typeRuleAllowsClass(r, exactName, chain, opts, respectExactClass));
    }
    return typeRules.every((r) => typeRuleAllowsClass(r, exactName, chain, opts, respectExactClass));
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
  if (groupsCouldMatchClass(rule.applicability.groups, exactName, lineage, opts)) return true;
  if (
    rule.requirement.kind === 'aggregate' &&
    rule.requirement.groupBy?.universe &&
    groupsCouldMatchClass(rule.requirement.groupBy.universe.groups, exactName, lineage, opts, false)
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
  if (result.error !== undefined) {
    return result.notEvaluated?.length
      ? result
      : { ...result, notEvaluated: [{ expressId: null, reason: result.error }] };
  }
  if (unread.length === 0) return result;

  const byId = new Map<number | null, Set<string>>();
  for (const record of unread) {
    if (!unreadRecordAffectsRule(record, rule, opts)) continue;
    let reasons = byId.get(record.expressId);
    if (!reasons) byId.set(record.expressId, reasons = new Set());
    reasons.add(record.reason);
  }
  if (byId.size === 0) return result;

  const notEvaluated = Array.from(byId, ([expressId, reasons]) => ({
    expressId,
    reason: [...reasons].join(' '),
  }));
  const cardinality = result.cardinalityResult;
  const exceededMax = cardinality?.passed === false &&
    cardinality.maxExpected !== undefined &&
    cardinality.maxExpected !== 'unbounded' &&
    result.applicableCount > cardinality.maxExpected;
  const setsFail = (result.setResults ?? []).some((s) => !s.passed);
  const definiteFailure = rule.requirement.kind === 'aggregate'
    ? result.entityResults.some((e) => !e.passed)
      || exceededMax
      || (setsFail && rule.requirement.fn === 'count' && (rule.requirement.op === 'lt' || rule.requirement.op === 'lte'))
    : result.failedCount > 0 || setsFail || exceededMax;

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
