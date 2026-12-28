/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The `elements` chart dataset from the loaded federation (#3944).
 *
 * One row per element instance across every loaded model, through the
 * package's typed-array fast path (`elementsDataset`), with the dashboard
 * scope applied as an include-set per model: everything, what is visible
 * right now (the same answer the lists "visible only" filter gives), or the
 * basket. Rows carry renderer ids through the store's federation rule
 * (`toGlobalIdFromModels`), so a bucket's ids go straight to selection and
 * visibility.
 */
import { elementFieldColumnId, elementsDataset, type ChartDataset, type ChartScope, type ElementFieldBinding, type ElementsDatasetModel } from '@ifc-lite/charts';
import { useViewerStore, type ViewerState } from '@/store';
import { getVisibleBasketEntityRefsFromStore, visibilityFingerprint } from '@/store/basketVisibleSet';
import { ownsCurrentIsolation } from '@/lib/visibility/ownership';
import { toGlobalIdFromModels } from '@/store/globalId';
import { stringToEntityRef, type EntityRef } from '@/store/types';
import { createElementFieldReader, type ResolvedElementFieldValue } from '@/lib/charts/element-field-reader';
import { resolveFieldCell, resolveFieldColumnUnit } from '@/lib/charts/element-field-units';
import { effectiveStoreyResolver, type ProjectUnits } from '@ifc-lite/parser';
import type { ColumnDefinition } from '@ifc-lite/lists';
import { entityProjectUnits, type EntityUnits } from '@/lib/units/entity-project-units';
import { resolveListColumnUnits } from '@/lib/units/list-column-units';
import { effectiveChartEntities } from './effective-elements';
import { effectiveSpatialContext } from '@/lib/effective-storey';
import { effectiveAttribute } from '@/lib/document/effective-binding-fields';

type ModelsState = Pick<ViewerState, 'models' | 'activeModelId' | 'pinboardEntities' | 'mutationViews' | 'mutationVersion' | 'unitDisplayOverrides'>;

function isFieldList(value: readonly ElementFieldBinding[] | ModelsState): value is readonly ElementFieldBinding[] {
  return Array.isArray(value);
}

/** A bucket click in Isolate focus writes `isolatedEntities` itself; counting that would collapse the chart to the bucket it just isolated (#6473). */
const chartOwnsIsolation = (live: ViewerState): boolean => ownsCurrentIsolation(live, live.chartVisibilityOwned);

/**
 * What a scope's rows depend on besides the models and their edits: the
 * visible set's fingerprint (the key its own cache uses), the basket, or
 * nothing for `all`. Equal keys, equal include sets.
 */
export function chartScopeKey(scope: ChartScope, state: Pick<ViewerState, 'pinboardEntities'>): string | object | null {
  if (scope.kind === 'basket') return state.pinboardEntities;
  if (scope.kind !== 'visible') return null;
  const live = useViewerStore.getState();
  return visibilityFingerprint(chartOwnsIsolation(live) && live.isolatedEntities !== null ? { ...live, isolatedEntities: null } : live);
}

/** Per-model include sets for a scope, or `null` for "every element". */
function includeSets(scope: ChartScope, state: ModelsState): Map<string, Set<number>> | null {
  let refs: EntityRef[];
  if (scope.kind === 'visible') refs = getVisibleBasketEntityRefsFromStore(chartOwnsIsolation(useViewerStore.getState()));
  else if (scope.kind === 'basket') refs = [...state.pinboardEntities].map(stringToEntityRef);
  else return null; // 'all' — no include set; a per-chart source filter (#4946) narrows rows separately
  const sets = new Map<string, Set<number>>();
  for (const ref of refs) {
    // Single-model rows are keyed 'legacy'/'default' by their producers while
    // `models` keys the same model by its id; fold them onto the active model.
    const modelId = state.models.has(ref.modelId) ? ref.modelId : (state.activeModelId ?? ref.modelId);
    let set = sets.get(modelId);
    if (!set) {
      set = new Set();
      sets.set(modelId, set);
    }
    set.add(ref.expressId);
  }
  return sets;
}

export function buildElementsDataset(scope: ChartScope, state?: ModelsState): ChartDataset;
export function buildElementsDataset(scope: ChartScope, fields: readonly ElementFieldBinding[], state?: ModelsState): ChartDataset;
export function buildElementsDataset(
  scope: ChartScope,
  fieldsOrState: readonly ElementFieldBinding[] | ModelsState = [],
  explicitState?: ModelsState,
): ChartDataset {
  const fields = isFieldList(fieldsOrState) ? fieldsOrState : [];
  const state = (isFieldList(fieldsOrState) ? explicitState : fieldsOrState) ?? useViewerStore.getState();
  const includes = includeSets(scope, state);
  // One target unit per numeric field for the whole federation, through the
  // same resolver the Lists table sums with; each cell is converted from the
  // unit it is actually in (see `element-field-units`).
  const unitColumns: ColumnDefinition[] = fields.map((field, index) => ({
    id: String(index),
    // Only `dataType` drives the resolver; source and names are descriptive.
    source: field.kind === 'type' ? 'attribute' : field.kind,
    propertyName: field.kind === 'attribute' ? field.attributeName
      : field.kind === 'property' ? field.propertyName
        : field.kind === 'quantity' ? field.quantityName
          : field.kind === 'spatial' ? field.level
            : field.kind === 'type' ? 'Type' : field.kind,
    ...(field.kind === 'property' ? { psetName: field.psetName } : field.kind === 'quantity' ? { psetName: field.qsetName } : {}),
    ...(field.dataType ? { dataType: field.dataType } : {}),
  }));
  const modelUnits = new Map<string, ProjectUnits>();
  const entityUnits = new Map<string, EntityUnits<ProjectUnits>>();
  for (const model of state.models.values()) {
    const store = model.ifcDataStore;
    if (!store?.source?.length || !store.entityIndex) continue;
    const units = entityProjectUnits(store, state.mutationViews.get(model.id));
    entityUnits.set(model.id, units);
    modelUnits.set(model.id, units.file);
  }
  const resolver = resolveListColumnUnits(unitColumns, modelUnits, state.unitDisplayOverrides);
  const resolvedFields = fields.map((field, index) => {
    const unit = resolveFieldColumnUnit(field, index, modelUnits, resolver);
    return { ...field, ...(unit ? { unit } : {}) };
  });
  const fieldIndex = new Map(resolvedFields.map((field, index) => [elementFieldColumnId(field), index]));
  const rowKeys = [...fieldIndex.keys()];
  // elementsDataset reads each deduplicated field in order for every row.
  const lastField = rowKeys.at(-1);
  const rowFields = [...fieldIndex.values()].map(index => resolvedFields[index]);
  const propertySets = rowFields.flatMap(field => field.kind === 'property' ? [field.psetName] : []);
  const repeatsPropertySet = new Set(propertySets).size < propertySets.length;
  const models: ElementsDatasetModel[] = [];
  for (const model of state.models.values()) {
    const store = model.ifcDataStore;
    if (!store) continue;
    const include = includes?.get(model.id) ?? (includes ? new Set<number>() : undefined);
    // The store's federation id rule, not offset arithmetic of our own.
    const modelId = model.id;
    const reader = resolvedFields.length > 0 ? createElementFieldReader(store, state.mutationViews.get(modelId), resolvedFields) : undefined;
    const mutationView = state.mutationViews.get(modelId);
    const convert = (expressId: number, cell: ResolvedElementFieldValue, field: ElementFieldBinding, index = fieldIndex.get(elementFieldColumnId(field)) ?? -1) =>
      index < 0 ? cell : resolveFieldCell(cell, { field, index, columnUnit: resolvedFields[index].unit, modelId,
        projectUnits: entityUnits.get(modelId)?.of(expressId), fileUnits: modelUnits.get(modelId), resolver });
    let liveRow: { id: number; cells: Map<string, ReturnType<typeof convert>> } | undefined;
    const bindingModel = { id: modelId, name: model.name ?? modelId, store, view: mutationView };
    // Build parent maps on the first included row of this synchronous scan.
    let resolveStorey: ReturnType<typeof effectiveStoreyResolver> | undefined;
    models.push({
      store: mutationView?.hasChanges()
        ? { entities: effectiveChartEntities(store, mutationView), spatialHierarchy: store.spatialHierarchy }
        : store,
      toGlobalId: (expressId) => toGlobalIdFromModels(state.models, modelId, expressId),
      name: model.name ?? modelId,
      ...(mutationView?.hasPendingChanges() ? {
        storeyName: (expressId: number) => {
          resolveStorey ??= effectiveStoreyResolver(store, effectiveSpatialContext(store, mutationView));
          const storeyId = resolveStorey(expressId);
          return storeyId ? effectiveAttribute(bindingModel, storeyId, 'Name') : '';
        },
      } : {}),
      include,
      valueRevision: `${model.sourceFingerprint ?? model.sourceContentHash ?? model.loadedAt}:${state.mutationVersion}:${JSON.stringify(state.unitDisplayOverrides)}`,
      ...(reader ? {
        readField: (expressId, field) => {
          const key = elementFieldColumnId(field);
          if (mutationView && repeatsPropertySet) {
            // One element's cells, read together. The scan is synchronous, so no edit falls between them.
            if (liveRow?.id !== expressId) {
              const cells = reader.readRow(expressId, rowFields, (cell, rowField) => convert(expressId, cell, rowField));
              liveRow = { id: expressId, cells: new Map(rowKeys.map((rowKey, i) => [rowKey, cells[i]])) };
            }
            const cell = liveRow.cells.get(key);
            if (cell !== undefined) return cell;
          }
          const index = fieldIndex.get(key) ?? -1;
          const cell = !mutationView && fieldIndex.size > 1
            ? reader.readRowField(expressId, field, key === lastField)
            : reader.readResolved(expressId, field);
          return convert(expressId, cell, field, index);
        },
      } : {}),
    });
  }
  const dataset = elementsDataset(models, resolvedFields);
  // The scope is part of the identity of the rows: the same models with a
  // different include set are a different dataset.
  return { ...dataset, fingerprint: `${scope.kind}:${dataset.fingerprint}` };
}
