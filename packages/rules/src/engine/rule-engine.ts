/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Rule-engine orchestration (#5138 PR 3, plan §4): the ONE entry point,
 * `runRuleSet`, that turns a `RuleSetFile` plus the loaded models into a
 * `ValidationReport`. Per rule: resolve applicability (§4.1, `exactClass`
 * §4 item 1 last sentence), check cardinality (§4 item 8), dispatch to the
 * `element` (`rule-engine-requirements.ts`), `unique` / `aggregate` /
 * `compare` (`rule-engine-sets.ts`) checker, then fold into one
 * `SpecificationResult`. Async chunked (`yieldToEventLoop`), cancellable
 * (`AbortSignal` → rejects with `AbortError`; no partial report is ever
 * returned — the report object is only built after every rule finishes).
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import { exactTypeName } from '@ifc-lite/data';
import { iterateEffectiveEntityIds } from '@ifc-lite/mutations';
import {
  boundedPassRate,
  calculateSummary,
  type EntityResult,
  type IDSCardinalityResult,
  type SpecificationResult,
  type ValidationModelInfo,
  type ValidationReport,
} from '@ifc-lite/ids';

import type { IfcTypeRule } from '../filter/filter-rules.js';
import { setOpMatches } from '../filter/filter-ops.js';
import { evaluateFilterGroupsFederated } from '../filter/filter-evaluate-groups.js';
import type { EvaluatorModel, FilteredElement } from '../filter/filter-evaluate.js';
import { throwAbort } from '../filter/filter-evaluate-yield.js';

import type { InformationRule, RuleBlock, RuleSetFile, RuleSetTargets } from '../rule-set/rule-set.js';
import { checkElementForEntity, type ValidationOpts } from './rule-engine-requirements.js';
import { checkAggregate, checkUnique, type SetCheckOutcome } from './rule-engine-sets.js';
import { checkCompare } from './rule-engine-compare.js';
import { checkUnit } from './rule-engine-unit.js';
import { maybeYieldChunk, finalProgress, type RuleEngineProgress } from './rule-engine-chunk.js';
import { applicabilityCacheKey, createRunCache, didScanYield, replayApplicabilityProgress, RUN_CACHE_MIN_RULES, type CachedApplicability, type RunCache } from './run-cache.js';
import { applyUnreadRecordsToRuleResult, assertModelsReadable, collectModelUnreadRecords } from './unread-records.js';

export type { RuleEngineProgress };

export interface RunRuleSetOptions {
  ruleSet: RuleSetFile;
  /** Every currently-loaded model as the evaluator sees it (#5138 PR 7a: the
   *  caller — the viewer's `evaluatorModelsFromState` or the CLI's
   *  `loadModelForDelivery` — builds this list; the engine no longer knows
   *  about a "model tag state" shape). */
  models: ReadonlyArray<EvaluatorModel>;
  /** Every tag id that currently exists, for `modelTag` rule resolution
   *  (plan: a rule naming a since-deleted tag is UNRESOLVED, never silently
   *  broad). Omit when the caller has no tag concept (e.g. the CLI). */
  definedModelTagIds?: ReadonlySet<string>;
  signal?: AbortSignal;
  onProgress?: (progress: RuleEngineProgress) => void;
}

/** `targets` narrows the loaded-model list to the rule set's declared
 *  default targets (plan §3: never a local model id; both lists OR'd;
 *  empty/absent = every loaded model). */
export function resolveTargetModels(models: ReadonlyArray<EvaluatorModel>, targets: RuleSetTargets | undefined): EvaluatorModel[] {
  const fingerprints = targets?.modelFingerprints ?? [];
  const tagIds = targets?.modelTagIds ?? [];
  if (fingerprints.length === 0 && tagIds.length === 0) return [...models];
  const fpSet = new Set(fingerprints);
  const tagSet = new Set(tagIds);
  return models.filter((m) => {
    if (fpSet.size > 0 && m.filterIdentity !== undefined && fpSet.has(m.filterIdentity)) return true;
    if (tagSet.size > 0 && m.tagIds) for (const t of m.tagIds) if (tagSet.has(t)) return true;
    return false;
  });
}

/** Complete parsed ID domain, including deferred property atoms and IFCX stores. */
function* sourceEntityIds(store: IfcDataStore): IterableIterator<number> {
  let indexed = false;
  // @raw-entity-enumeration-ok source ID domain is passed to the effective iterator, which filters tombstones and appends creations
  for (const id of store.entityIndex.byId.keys()) {
    indexed = true;
    yield id;
  }
  for (const id of store.deferredEntityIndex?.keys() ?? []) {
    indexed = true;
    yield id;
  }
  if (!indexed) yield* store.entities.expressId;
}

function buildModelInfo(models: readonly EvaluatorModel[]): ValidationModelInfo[] {
  const out: ValidationModelInfo[] = [];
  for (const m of models) {
    if (!m.store) continue;
    // @raw-entity-enumeration-ok parsed count is used only for an unedited model; the pending-edit branch replaces it with effective enumeration
    let entityCount = m.store.entityCount || m.store.entities.count;
    if (m.mutationView?.hasPendingChanges()) {
      // The parsed count predates deletes and authored entities. The complete
      // source domain includes deferred property atoms, absent from byType.
      entityCount = 0;
      for (const _entity of iterateEffectiveEntityIds(m.store, m.mutationView, undefined, sourceEntityIds(m.store))) entityCount++;
    }
    out.push({
      modelId: m.id,
      schemaVersion: m.store.schemaVersion || 'IFC4',
      entityCount,
    });
  }
  return out;
}

/** Every `exactClass`-flagged `ifcType` rule in an applicability block (plan
 *  §2 row "Class inheritance", §4 item 1 last sentence). Scoped to the WHOLE
 *  block rather than per-`FilterGroup` — a rule authoring `exactClass` on one
 *  OR-branch and not another is not a shape the editor (PR 5) offers, so a
 *  whole-rule post-filter is the closest correct reading, not a narrowing of
 *  an actually-supported shape (documented here per the brief's "closest
 *  correct thing" instruction rather than left unhandled). */
function exactClassRulesOf(block: RuleBlock): IfcTypeRule[] {
  const out: IfcTypeRule[] = [];
  for (const group of block.groups) {
    for (const rule of group.rules) {
      if (rule.kind === 'ifcType' && rule.exactClass) out.push(rule);
    }
  }
  return out;
}

function applyExactClassFilter(
  elements: readonly FilteredElement[],
  rules: readonly IfcTypeRule[],
  modelsById: ReadonlyMap<string, EvaluatorModel>,
  opts: ValidationOpts,
): FilteredElement[] {
  if (rules.length === 0) return [...elements];
  return elements.filter((el) => {
    const model = modelsById.get(el.modelId);
    if (!model?.store) return false;
    // The filter result carries the effective class for authored and retyped
    // rows. For unchanged source rows, its EntityTable name may be grouped
    // (IfcDoorStandardCase -> IfcDoor), so ask for the exact source class.
    const view = model.mutationView;
    const edited = view?.getNewEntity(el.expressId) || view?.getEntityTypeMutation(el.expressId);
    const exact = edited ? el.ifcType : exactTypeName(model.store.entities, el.expressId);
    return rules.some((r) => setOpMatches(r.op, exact, r.values, opts));
  });
}

function checkCardinality(
  cardinality: InformationRule['cardinality'],
  count: number,
): IDSCardinalityResult | undefined {
  if (!cardinality || (cardinality.minApplicable === undefined && cardinality.maxApplicable === undefined)) {
    return undefined;
  }
  const messages: string[] = [];
  let passed = true;
  if (cardinality.minApplicable !== undefined && count < cardinality.minApplicable) {
    passed = false;
    messages.push(`expected at least ${cardinality.minApplicable}, found ${count}`);
  }
  if (cardinality.maxApplicable !== undefined && count > cardinality.maxApplicable) {
    passed = false;
    messages.push(`expected at most ${cardinality.maxApplicable}, found ${count}`);
  }
  return {
    passed,
    actualCount: count,
    minExpected: cardinality.minApplicable,
    maxExpected: cardinality.maxApplicable,
    message: messages.length > 0 ? messages.join('; ') : 'Cardinality satisfied',
  };
}

async function runElementRequirement(
  ruleId: string,
  block: RuleBlock,
  applicable: readonly FilteredElement[],
  storesById: ReadonlyMap<string, IfcDataStore>,
  opts: ValidationOpts,
  ruleIndex: number,
  signal: AbortSignal | undefined,
  onProgress: ((p: RuleEngineProgress) => void) | undefined,
  runCache?: RunCache,
): Promise<EntityResult[]> {
  const out: EntityResult[] = [];
  for (let i = 0; i < applicable.length; i++) {
    const el = applicable[i];
    const store = storesById.get(el.modelId);
    if (store) out.push(checkElementForEntity(ruleId, block, el, store, opts, runCache));
    await maybeYieldChunk(i + 1, applicable.length, ruleIndex, signal, onProgress);
  }
  finalProgress(applicable.length, ruleIndex, signal, onProgress);
  return out;
}

function finalizeSpecification(
  rule: InformationRule,
  applicableCount: number,
  cardinalityResult: IDSCardinalityResult | undefined,
  outcome: SetCheckOutcome,
  error?: string,
): SpecificationResult {
  // `severity` travels with the result (#6372) so a report consumer — the
  // CLI's exit code, the viewer's report block — never needs the rule file.
  const specification = { id: rule.id, name: rule.name, description: rule.description, severity: rule.severity ?? 'error' };
  if (error !== undefined) {
    // Existing IDS convention (`packages/ids/src/report-types.ts`'s
    // `SpecificationResult.error` doc): an unevaluable rule is `status:
    // 'fail'` with `error` set, never silently folded into `pass`.
    return {
      specification, status: 'fail', applicableCount, passedCount: 0, failedCount: 0, passRate: 0,
      entityResults: [], error,
    };
  }

  const failedEntities = outcome.entityResults.filter((e) => !e.passed).length;
  const passedEntities = outcome.entityResults.filter((e) => e.passed).length;
  const setsFail = (outcome.setResults ?? []).some((s) => !s.passed);

  // `element`/`compare`/`unit` report every applicable entity (pass and fail), so
  // their counts read straight off `entityResults`. `unique`/`aggregate`
  // only ever construct FAILING rows (plan §4.5/§4.6 — a whole federation's
  // worth of passing rows would dwarf the report for no reporting value),
  // so their `passedCount` is the complement against `applicableCount`.
  //
  // `aggregate` is the exception to "rows are complete for failures": it
  // emits no row for a member of a group that fails on its aggregate value
  // (none at all for `fn: 'count'`), so it reports the distinct failing
  // element count alongside (#5177). Reading `failedEntities` there left a
  // failing aggregate rule at `failedCount: 0` / `passRate: 100`.
  const isPerElementKind = rule.requirement.kind === 'element' || rule.requirement.kind === 'compare'
    || rule.requirement.kind === 'unit';
  const failedCount = outcome.failedElementCount ?? failedEntities;
  const passedCount = isPerElementKind ? passedEntities : Math.max(0, applicableCount - failedCount);

  const anyFail = failedCount > 0 || setsFail || cardinalityResult?.passed === false;
  // With zero applicable elements a `universe`-seeded aggregate group can
  // still fail (every assembly has 0 plates), so `setsFail` counts here too.
  const status: SpecificationResult['status'] = applicableCount === 0
    ? (cardinalityResult?.passed === false || setsFail ? 'fail' : cardinalityResult?.passed === true ? 'pass' : 'not_applicable')
    : (anyFail ? 'fail' : 'pass');
  // A failure no applicable element carries — an unmet/exceeded cardinality,
  // or an aggregate group seeded by `universe` with zero members — leaves the
  // element arithmetic at 100 (or has nothing to rate). `status` and
  // `passRate` must never disagree, so a failing spec never reads 100: the
  // same rule `@ifc-lite/ids`'s `validateSpecification` applies (#5212).
  const elementRate = applicableCount > 0 ? boundedPassRate(passedCount, applicableCount) : 100;
  const passRate = status === 'fail' && elementRate === 100 ? 0 : elementRate;

  return {
    specification, status, applicableCount, passedCount, failedCount, passRate,
    entityResults: outcome.entityResults,
    cardinalityResult,
    setResults: outcome.setResults,
    setResultsTruncated: outcome.setResultsTruncated,
  };
}

/** Run every rule in `ruleSet` against the targeted models and return one
 *  `ValidationReport`. Rejects with `AbortError` on cancellation; the report
 *  object is constructed only after the loop completes, so a caller can
 *  never observe a partial one. */
export async function runRuleSet(options: RunRuleSetOptions): Promise<ValidationReport> {
  const { ruleSet, models, definedModelTagIds, signal, onProgress } = options;
  const targetModels = resolveTargetModels(models, ruleSet.targets);
  assertModelsReadable(targetModels);
  const unreadRecords = collectModelUnreadRecords(targetModels);
  const modelsById = new Map(targetModels.map((model) => [model.id, model]));
  const storesById = new Map<string, IfcDataStore>();
  for (const m of targetModels) if (m.store) storesById.set(m.id, m.store);
  const modelInfo = buildModelInfo(targetModels);

  // A rule set that DECLARES targets (`modelFingerprints`/`modelTagIds`) but
  // resolves to zero loaded models is a MISMATCH, not an empty applicable
  // set (#5138 PR 7b review): every model tag id or fingerprint is opaque
  // and unresolved-by-construction (`Subject` §3), so this is exactly as
  // likely to mean "the caller's `filterIdentity`/tag set doesn't match
  // what the rule set was authored against" as "no targeted model happens
  // to be loaded right now" — and a silent `not_applicable` pass reads as
  // a clean report either way. Every rule is unevaluable, not vacuously
  // satisfied, so every rule reports `error`, the same convention
  // `finalizeSpecification` already uses for an exception mid-evaluation.
  const targetsDeclared = (ruleSet.targets?.modelFingerprints?.length ?? 0) > 0 || (ruleSet.targets?.modelTagIds?.length ?? 0) > 0;
  const targetsUnresolved = targetsDeclared && targetModels.length === 0;
  const hasMutationView = targetModels.some((m) => m.mutationView !== undefined);
  const canCache = !hasMutationView && !targetsUnresolved && ruleSet.rules.length > RUN_CACHE_MIN_RULES;
  const appKeys = canCache ? ruleSet.rules.map((r) => applicabilityCacheKey(r, r.caseSensitive ?? true)) : undefined;
  const appRemaining = new Map<string, number>();
  let hasRepeatedApp = false;
  if (appKeys) {
    for (const k of appKeys) {
      if (k === null) continue;
      const count = (appRemaining.get(k) ?? 0) + 1;
      appRemaining.set(k, count);
      if (count >= 2) hasRepeatedApp = true;
    }
  }
  const runCache: RunCache | undefined = hasRepeatedApp ? createRunCache() : undefined;
  const appCache = hasRepeatedApp ? new Map<string, CachedApplicability>() : undefined;

  const specificationResults: SpecificationResult[] = [];
  for (let ruleIndex = 0; ruleIndex < ruleSet.rules.length; ruleIndex++) {
    if (signal?.aborted) throwAbort(signal);
    const rule = ruleSet.rules[ruleIndex];
    const opts: ValidationOpts = { caseSensitive: rule.caseSensitive ?? true, tolerance: rule.tolerance ?? 1e-6 };

    if (targetsUnresolved) {
      specificationResults.push(applyUnreadRecordsToRuleResult(
        finalizeSpecification(rule, 0, undefined, { entityResults: [] }, 'no loaded model matches the rule set targets'),
        unreadRecords, rule, opts,
      ));
      continue;
    }

    // Tracked outside the `try` so the `catch` can report the REAL applicable
    // count when applicability itself succeeded and only the requirement
    // check threw — `0` is reserved for when applicability never resolved.
    let applicableCount = 0;

    const appKey = appKeys ? appKeys[ruleIndex] : null;
    try {
      const cachedApp = appKey !== null ? appCache?.get(appKey) : undefined;
      let applicable: readonly FilteredElement[];
      if (cachedApp !== undefined) {
        await replayApplicabilityProgress(cachedApp, ruleIndex, signal, onProgress);
        applicable = cachedApp.elements;
      } else {
        const shouldCacheApp = appKey !== null && (appRemaining.get(appKey) ?? 0) >= 2;
        const ticks: Array<readonly [number, number]> = [];
        const applicableRaw = await evaluateFilterGroupsFederated(targetModels, rule.applicability.groups, {
          limit: Number.MAX_SAFE_INTEGER,
          signal,
          definedModelTagIds,
          onProgress: shouldCacheApp || onProgress ? (done, total) => {
            if (shouldCacheApp) ticks.push([done, total]);
            onProgress?.({ ruleIndex, phase: 'applicability', done, total });
          } : undefined,
        });
        applicable = applyExactClassFilter(applicableRaw, exactClassRulesOf(rule.applicability), modelsById, opts);
        if (shouldCacheApp) appCache?.set(appKey, { elements: applicable, ticks, yielded: didScanYield(ticks) });
      }
      applicableCount = applicable.length;
      const cardinalityResult = checkCardinality(rule.cardinality, applicableCount);

      let outcome: SetCheckOutcome;
      switch (rule.requirement.kind) {
        case 'element': {
          const entityResults = await runElementRequirement(
            rule.id, rule.requirement.block, applicable, storesById, opts, ruleIndex, signal, onProgress, runCache,
          );
          outcome = { entityResults };
          break;
        }
        case 'unique':
          outcome = await checkUnique(rule.id, rule.requirement, applicable, storesById, opts, ruleIndex, signal, onProgress, runCache);
          break;
        case 'aggregate':
          outcome = await checkAggregate(rule.id, rule.requirement, applicable, storesById, targetModels, opts, ruleIndex, signal, onProgress, runCache);
          break;
        case 'compare':
          outcome = await checkCompare(rule.id, rule.requirement, applicable, storesById, opts, ruleIndex, signal, onProgress, runCache);
          break;
        case 'unit':
          outcome = await checkUnit(rule.id, rule.requirement, applicable, storesById, ruleIndex, signal, onProgress, runCache);
          break;
      }

      specificationResults.push(applyUnreadRecordsToRuleResult(
        finalizeSpecification(rule, applicableCount, cardinalityResult, outcome),
        unreadRecords, rule, opts,
      ));
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      const message = err instanceof Error ? err.message : String(err);
      specificationResults.push(applyUnreadRecordsToRuleResult(
        finalizeSpecification(rule, applicableCount, undefined, { entityResults: [] }, message),
        unreadRecords, rule, opts,
      ));
    } finally {
      if (appKey !== null && appCache) {
        const rem = (appRemaining.get(appKey) ?? 1) - 1;
        if (rem <= 0) { appRemaining.delete(appKey); appCache.delete(appKey); }
        else appRemaining.set(appKey, rem);
      }
    }
  }

  return {
    source: { kind: 'rules', ruleSet: { name: ruleSet.name, description: ruleSet.description } },
    modelInfo,
    timestamp: new Date(),
    summary: calculateSummary(specificationResults),
    specificationResults,
  };
}
