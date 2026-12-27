/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Path-B runtime evaluator.
 *
 * Applies a list of `FilterRule`s to one or more `IfcDataStore`s without
 * touching DuckDB. Three optimisations make this safe on huge (4M-entity)
 * models without a Worker:
 *
 *  1. **Index prefilter (AND + op:in only).** When the rule list contains
 *     any `ifcType` or `storey` `op:'in'` rule under an AND combinator,
 *     the iteration source is derived from `entityIndex.byType` /
 *     `spatialHierarchy.byStorey` — typically 100× narrowing. Per-entity
 *     rule evaluation still re-checks every rule for correctness, so
 *     picking one prefilter (the smallest bucket) is enough; we don't
 *     need to intersect. `notIn` and `OR` skip the prefilter and fall
 *     back to the full column scan.
 *
 *  2. **Cheap-first per-entity ordering.** Rules are sorted by cost at
 *     evaluation time so column-only checks (`ifcType`, `name`, `storey`,
 *     `predefinedType`) run before `property` / `quantity` rules that
 *     trigger on-demand source-buffer parses. Combined with AND/OR
 *     short-circuit, this avoids the AGENTS.md §2 "never call
 *     extractPropertiesOnDemand in a large loop" trap — a single
 *     ifcType rule excluding 99% of entities skips 99% of the parses.
 *
 *  3. **Async chunked yielding (federated entry).** The federated entry
 *     is async and yields to the event loop every `chunkSize` rows
 *     (default 20_000, same as `buildTier1Index`). `AbortSignal` is
 *     honoured at chunk boundaries; an `onProgress(scanned, total)`
 *     callback fires once per chunk. The synchronous single-model
 *     entry remains for tests and small candidate sets.
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';

import type { Combinator, FilterRule } from './filter-rules.js';
import { isNumericArrayLike, materialiseNumericIterable, toNumericIterable } from './filter-iteration.js';
import { selectIterationSource, orderRulesByCost } from './filter-iteration-source.js';
import { buildFilterResult } from './effective-filter-fields.js';
import { throwAbort, yieldToEventLoop } from './filter-evaluate-yield.js';
import { modelPrunedUnderAnd, NO_MODEL_TAGS, type ModelScope } from './filter-evaluate-model-tag.js';
import { evalContext, evaluateOneEntity, type HostReaders } from './filter-evaluate-entity.js';

import {
  flattenPsets,
  flattenQtys,
  stringifyValue,
  matchPropertyRule,
  matchQuantityRule,
  matchAttributeRule,
  materialNamesOf,
  matchClassificationRule,
  elevationOf,
} from './filter-match.js';
import type { ListConditionMatcher } from './filter-list-condition.js';
import { assertHostRulesAnswerable, type CustomGroupingDefinition } from './filter-custom-grouping.js';

/** A single matched element. Mirrors the Rust `FilteredElement` shape. */
export interface FilteredElement {
  modelId: string;
  expressId: number;
  ifcType: string;
  name: string;
  globalId: string;
}

export interface EvaluateOptions {
  /**
   * Restrict evaluation to these expressIds (e.g. the result list from
   * Tier-1). Omit to scan every populated entity in the store, with
   * index prefilters applied where possible.
   */
  candidateExpressIds?: Iterable<number>;
  /** Cap. Default 5_000 — enough for downstream batch ops, cheap to bump. */
  limit?: number;
  /** Optional storey-name resolver. Falls back to spatial-hierarchy lookup. */
  storeyNameOf?: (expressId: number) => string;
  /** Optional predefined-type resolver. Falls back to "" when omitted. */
  predefinedTypeOf?: (expressId: number) => string;
  /** Stable identity used by persisted model rules; defaults to `modelId`. */
  modelFilterIdentity?: string;
  /** This model's tag ids (`modelTag` rules, #4215); absent = untagged. */
  modelTagIds?: ReadonlySet<string>;
  /** Every tag id that exists. A `modelTag` rule naming any other id is
   *  UNRESOLVED and matches nothing — absent means "no tags exist", so every
   *  rule naming a tag is unresolved, never silently broad. */
  definedModelTagIds?: ReadonlySet<string>;
  /** Host readers and live edits for this model; see `EvaluatorModel` and `evaluateOptionsOf`. */
  listConditions?: ListConditionMatcher; customGroupings?: readonly CustomGroupingDefinition[]; mutationView?: MutablePropertyView;
  /** Type classes explicitly named by the caller's outer class scope (e.g. a
   *  List's `entityTypes` containing `IfcWallType`), so property rules evaluate
   *  those type objects in a single pass without duplicating OR groups (#15341). */
  scopedTypeClasses?: readonly string[];
}

const DEFAULT_LIMIT = 5_000;
const DEFAULT_CHUNK_SIZE = 20_000;

// ── Sync entry (small candidate sets, tests) ─────────────────────────────────

/**
 * Evaluate `rules` against one model synchronously. Suitable for tests
 * and small candidate sets where the chunked async path's overhead
 * isn't justified. For real UI flows (huge models, cancellable runs),
 * use `evaluateFilterRulesFederated` (async).
 */
export function evaluateFilterRules(
  modelId: string,
  store: IfcDataStore,
  rules: readonly FilterRule[],
  combinator: Combinator,
  options: EvaluateOptions = {},
): FilteredElement[] {
  if (rules.length === 0) return [];
  assertHostRulesAnswerable(rules, [{ ...options, id: modelId, store }]);

  const limit = options.limit ?? DEFAULT_LIMIT;
  const orderedRules = orderRulesByCost(rules);
  const iterIds = toNumericIterable(
    selectIterationSource(store, rules, combinator, options.candidateExpressIds, modelId, options.mutationView),
  );
  const out: FilteredElement[] = [];
  const ctx = evalContext(store, modelId, {
    filterIdentity: options.modelFilterIdentity ?? modelId,
    tagIds: options.modelTagIds,
    definedModelTagIds: options.definedModelTagIds ?? NO_MODEL_TAGS,
  }, options, orderedRules, combinator, options.mutationView, options, undefined, options.scopedTypeClasses);

  for (const expressId of iterIds) {
    if (out.length >= limit) break;
    // Skip empty rows from the raw expressId column. ArrayLike sources
    // (the full-table fast-path) include zero-padded slots; bucket
    // sources (byType / byStorey) never do, so this is a no-op there.
    if (!expressId) continue;
    const fields = evaluateOneEntity(ctx, expressId, orderedRules, combinator);
    if (!fields) continue;
    out.push(buildFilterResult(modelId, expressId, fields));
  }
  return out;
}

// ── Async federated entry — production UI path ──────────────────────────────

export interface FederatedEvaluateOptions extends Omit<EvaluateOptions, 'candidateExpressIds'> {
  /**
   * Optional per-model candidate set. When supplied for a model, only
   * those expressIds are evaluated (the typical use is "narrow with
   * Tier-1 first, then verify structured rules"). Models absent from
   * the map fall back to a full scan with index prefilters applied.
   * Pass an empty iterable to skip a model entirely.
   */
  candidateExpressIdsByModel?: ReadonlyMap<string, Iterable<number>>;
  /** Rows per yield boundary. Default 20_000. */
  chunkSize?: number;
  /** Aborts the run between chunks. Throws DOMException("…", "AbortError"). */
  signal?: AbortSignal;
  /** Progress callback fired after each chunk: (scanned, total). When
   *  `total` is unknown (Tier-1 candidate iterables without `.size`),
   *  it's reported as -1. */
  onProgress?: (scanned: number, total: number) => void;
}

/**
 * Evaluate `rules` across multiple federated models, producing a single
 * sorted result list. Async chunked + cancellable + progress-reporting.
 */
/** One federated model as the evaluator sees it. `tagIds` is the model's tag
 *  set at call time — a SNAPSHOT: re-tagging while a run is in flight does not
 *  change what the run matches (the clash resolver relies on this, #4215). */
export interface EvaluatorModel {
  id: string;
  filterIdentity?: string; sourceContentHash?: string;
  tagIds?: ReadonlySet<string>;
  store: IfcDataStore | null; mutationView?: MutablePropertyView; // #4946
  /** Host reader for `listCondition` rules (#6190): `@ifc-lite/lists`' `listConditionMatcher(provider)`. */
  listConditions?: ListConditionMatcher;
  /** Grouping definitions `customGrouping` rules resolve against (#8425); absent refuses the run. */
  customGroupings?: readonly CustomGroupingDefinition[];
}

export async function evaluateFilterRulesFederated(
  models: ReadonlyArray<EvaluatorModel>,
  rules: readonly FilterRule[],
  combinator: Combinator,
  options: FederatedEvaluateOptions = {},
): Promise<FilteredElement[]> {
  if (rules.length === 0) return [];
  assertHostRulesAnswerable(rules, models);

  const limit = options.limit ?? DEFAULT_LIMIT;
  const chunkSize = options.chunkSize ?? DEFAULT_CHUNK_SIZE;
  const signal = options.signal;
  const orderedRules = orderRulesByCost(rules);
  const out: FilteredElement[] = [];

  // Pre-compute per-model iteration plans + a global total so the
  // progress callback can render a single bar across the federation.
  const definedModelTagIds = options.definedModelTagIds ?? NO_MODEL_TAGS;
  interface Plan {
    modelId: string;
    scope: ModelScope;
    store: IfcDataStore; mutationView: MutablePropertyView | undefined; host: HostReaders; // #4946
    iter: ArrayLike<number> | Iterable<number>;
    total: number;
  }
  const plans: Plan[] = [];
  let grandTotal = 0;
  let totalKnown = true;
  for (const m of models) {
    if (!m.store) continue;
    const scope: ModelScope = { filterIdentity: m.filterIdentity ?? m.id, tagIds: m.tagIds, definedModelTagIds };
    // Whole-model prune, AND only: under OR a model failing its model-scoped
    // rules still contributes entities the other rules admit (#4215).
    if (combinator === 'AND' && modelPrunedUnderAnd(orderedRules, scope)) continue;
    const candidates = options.candidateExpressIdsByModel?.get(m.id);
    const source = candidates ?? selectIterationSource(m.store, rules, combinator, undefined, m.id, m.mutationView);
    const arr = materialiseNumericIterable(source);
    if (arr === null) {
      totalKnown = false;
    } else {
      grandTotal += arr.length;
    }
    plans.push({
      modelId: m.id,
      scope,
      store: m.store, mutationView: m.mutationView, host: m,
      iter: arr ?? source,
      total: arr ? arr.length : -1,
    });
  }

  let scanned = 0;
  options.onProgress?.(0, totalKnown ? grandTotal : -1);

  for (const plan of plans) {
    if (out.length >= limit) break;
    if (signal?.aborted) throwAbort(signal);

    const ctx = evalContext(plan.store, plan.modelId, plan.scope, options, orderedRules, combinator, plan.mutationView, plan.host, undefined, options.scopedTypeClasses);

    // Walk the per-model iter in chunkSize-sized strides, yielding the
    // event loop between chunks. ArrayLike fast-path uses index access;
    // the fallback path drains an iterator into chunks.
    if (Array.isArray(plan.iter) || isNumericArrayLike(plan.iter)) {
      const arr = plan.iter as ArrayLike<number>;
      for (let i = 0; i < arr.length && out.length < limit; i += chunkSize) {
        if (signal?.aborted) throwAbort(signal);
        const end = Math.min(i + chunkSize, arr.length);
        for (let j = i; j < end; j++) {
          const expressId = arr[j];
          if (!expressId) continue;
          const fields = evaluateOneEntity(ctx, expressId, orderedRules, combinator);
          if (!fields) continue;
          out.push(buildFilterResult(plan.modelId, expressId, fields));
          if (out.length >= limit) break;
        }
        scanned += end - i;
        options.onProgress?.(scanned, totalKnown ? grandTotal : -1);
        if (end < arr.length && out.length < limit) await yieldToEventLoop();
      }
    } else {
      let buffered = 0;
      for (const expressId of plan.iter as Iterable<number>) {
        if (out.length >= limit) break;
        if (!expressId) continue;
        const fields = evaluateOneEntity(ctx, expressId, orderedRules, combinator);
        if (fields) {
          out.push(buildFilterResult(plan.modelId, expressId, fields));
        }
        buffered++;
        scanned++;
        if (buffered >= chunkSize) {
          buffered = 0;
          if (signal?.aborted) throwAbort(signal);
          options.onProgress?.(scanned, totalKnown ? grandTotal : -1);
          await yieldToEventLoop();
        }
      }
      // Final progress tick for the residual.
      options.onProgress?.(scanned, totalKnown ? grandTotal : -1);
    }
  }

  return out;
}

// ── Exposed for tests ────────────────────────────────────────────────────────

export const __internal = {
  flattenPsets, flattenQtys, stringifyValue, matchPropertyRule, matchQuantityRule, matchAttributeRule,
  materialNamesOf, matchClassificationRule, elevationOf, orderRulesByCost, selectIterationSource,
};
