/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Run a list over the loaded federation (#5142): one `executeList` per
 * model in the list's tag scope, rows flattened, groups/summary re-derived
 * over the merged rows, execution-time column annotations merged back.
 *
 * Extracted from `ListPanel.handleExecuteList` so a document table block
 * runs a list through exactly the path the Lists panel does — same scope
 * rule, same federation merge, same unit annotations — without going
 * through the panel or its single `listResult` store slot.
 *
 * Throws what its parts throw (`scopeModelPairs` for an unresolved/empty
 * scope, `executeList` for a rejected name pattern): the caller decides
 * where the message is shown (#4317).
 */
import { IfcTypeEnumToString } from '@ifc-lite/data';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { ListDataProvider, ListDefinition, ListResult } from '@ifc-lite/lists';
import { executeList, listConditionMatcher, summariseListRows } from '@ifc-lite/lists';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { customGroupOfElement, evaluateFilterGroupsFederated, isTypeObjectClass, resolveCapturedEntityScope, type EvaluatorModel } from '@ifc-lite/rules';
import { mergeResultColumns } from './merge-result-columns.js';
import type { NamedListSetReads } from './project-unit-quantities.js';
import { scopeModelPairs, type ListModelTagState } from './model-tag-scope.js';

/** One loaded model as the list engine sees it: its provider, keyed by the store's model id. */
export interface ModelProviderPair {
  modelId: string;
  provider: ListDataProvider;
  /** Named set reads scoped to one run, with decoded records shared only for the current element. */
  setReadsForRun?: (provider: ListDataProvider) => NamedListSetReads | undefined;
  store: IfcDataStore;
  /** Only used by the single-model fallback when the canonical model list is empty. */
  mutationView?: MutablePropertyView;
}

export interface RunListOptions {
  /** Callers pass `evaluatorModelsFromState` so model identity, tags, and live
   * property edits have the same meaning as Search and Lens filters. */
  evaluatorModels?: readonly EvaluatorModel[];
  signal?: AbortSignal;
}

/**
 * The provider with one run's named reads in front. Everything else is looked
 * up on the provider at each call and runs on it: the filter can yield, a
 * method replaced meanwhile must count, and a host's method may use `this`.
 */
function withNamedSetReads(provider: ListDataProvider, reads: NamedListSetReads): ListDataProvider {
  // An empty target, because a proxy of a frozen provider may not return anything but its own methods.
  return new Proxy({} as ListDataProvider, {
    get(_target, key) {
      if (Object.hasOwn(reads, key)) return Reflect.get(reads, key);
      const member: unknown = Reflect.get(provider, key);
      return typeof member === 'function' ? member.bind(provider) : member;
    },
  });
}

/** Only a set condition goes through the named reads: every other one would pay for the proxy at each element. */
function conditionMatcher(provider: ListDataProvider, reads: NamedListSetReads | undefined): ReturnType<typeof listConditionMatcher> {
  const plain = listConditionMatcher(provider);
  if (!reads) return plain;
  const named = listConditionMatcher(withNamedSetReads(provider, reads));
  return (expressId, rule) => (rule.source === 'property' || rule.source === 'quantity' ? named : plain)(expressId, rule);
}

export async function runListFederated(
  definition: ListDefinition,
  pairs: readonly ModelProviderPair[],
  state: ListModelTagState,
  options: RunListOptions = {},
): Promise<ListResult> {
  // The list's model tag scope (#4215) decides which providers run; an
  // unresolved or empty scope throws its reason.
  const scoped = scopeModelPairs(definition, pairs, state);
  const captured = definition.capturedScope ? resolveCapturedEntityScope(definition.capturedScope, options.evaluatorModels ?? []) : undefined;
  let parts: ListResult[];
  let scanDuration: number;
  {
    const start = performance.now();
    // Every filter is a Rules group (#6190). What migration could not read has
    // no meaning to apply, and dropping it would widen or narrow the list.
    if ((definition.unreadableConditions?.length ?? 0) > 0) {
      throw new Error('This saved list has a malformed condition. Remove it in the list editor before running.');
    }
    // `executeList` remains the source-set and column engine. Its first pass
    // has no columns or presentation work: it applies the list's type/snapshot
    // scope only. Rules groups stay authoritative even when the user clears every rule.
    const candidates = new Map(scoped.map(({ modelId, provider }) => [modelId, executeList({
      ...definition, materialLayers: false, groups: [], legacyConditions: [], columns: [], grouping: undefined, sortBy: undefined,
    }, provider, modelId, captured?.get(modelId)).rows.map(({ entityId }) => entityId)] as const));
    const hasRules = definition.groups.some((group) => group.rules.length > 0);
    const needsSetReaders = hasRules || definition.columns.some(column => column.source === 'property' || column.source === 'quantity');
    const matchedByModel = new Map<string, Set<number>>();
    const canonical = new Map(options.evaluatorModels?.map((model) => [model.id, model] as const));
    const runProviders = scoped.map(pair => pair.provider);
    const setReads = scoped.map(pair => {
      const view = canonical.get(pair.modelId)?.mutationView ?? pair.mutationView;
      return needsSetReaders && view === pair.mutationView ? pair.setReadsForRun?.(pair.provider) : undefined;
    });
    const models: EvaluatorModel[] = scoped.map(({ modelId, store, mutationView }, i) => ({
      ...canonical.get(modelId), id: modelId, store,
      tagIds: state.modelTagAssignments.get(modelId),
      mutationView: canonical.get(modelId)?.mutationView ?? mutationView,
      // `listCondition` rules read through this model's own Lists provider (#6190).
      listConditions: conditionMatcher(runProviders[i], setReads[i]),
    }));
    const definedModelTagIds = new Set(state.modelTags.keys());
    if (hasRules) {
      // A list whose own `entityTypes` names a type class (e.g. IfcWallType)
      // passes those classes once as `scopedTypeClasses` so OR groups evaluate
      // in a single pass with shared per-entity caches (#15341).
      const selectedTypeClasses = definition.entityTypes.map(IfcTypeEnumToString).filter(isTypeObjectClass);
      const matched = await evaluateFilterGroupsFederated(models, definition.groups, {
        candidateExpressIdsByModel: candidates,
        definedModelTagIds,
        ...(selectedTypeClasses.length > 0 ? { scopedTypeClasses: selectedTypeClasses } : {}),
        limit: [...candidates.values()].reduce((count, ids) => count + ids.length, 0),
        signal: options.signal,
      });
      for (const { modelId, expressId } of matched) {
        let ids = matchedByModel.get(modelId);
        if (!ids) { ids = new Set(); matchedByModel.set(modelId, ids); }
        ids.add(expressId);
      }
    }
    parts = scoped.map(({ modelId }, i) => executeList({
      ...definition, groups: [], legacyConditions: [],
      expressIdsByModel: { [modelId]: (candidates.get(modelId) ?? []).filter((id) => !hasRules || matchedByModel.get(modelId)?.has(id)) },
    }, {
      // A `customGrouping` column (#8425) reads the group the rule itself would match.
      ...runProviders[i], ...setReads[i], getCustomGroup: (expressId, ref) => customGroupOfElement(models[i], expressId, ref, { definedModelTagIds }) ?? null,
    }, modelId, captured?.get(modelId)));
    // Include the Rules scan in the user-visible execution time below.
    scanDuration = performance.now() - start;
  }

  const rows = parts.flatMap((r) => r.rows);
  const executionTime = scanDuration;

  // Merge each part's execution-time quantityType/dataType/mixedDimensions
  // onto the columns BEFORE summarising so cross-part dimension conflicts
  // suppress incompatible totals (#1573, #15617).
  const columns = mergeResultColumns(parts, definition.columns);

  // Re-derive groups/summary over the merged rows so grouping works across
  // federated models (and isn't dropped on the merge).
  const { groups, summary } = summariseListRows(
    columns === definition.columns ? definition : { ...definition, columns },
    rows,
  );

  const incompleteMaterials = parts.some(part => part.incompleteMaterials);
  return { columns, rows, totalCount: rows.length, executionTime, groups, summary, ...(incompleteMaterials && { incompleteMaterials }) };
}
