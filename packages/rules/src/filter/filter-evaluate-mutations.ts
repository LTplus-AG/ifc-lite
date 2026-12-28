/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Live-edit overlay for `filter-evaluate.ts`'s property/quantity/attribute
 * readers (#4946 review finding on PR #4984): split out of the evaluator
 * itself so it stays inside its module-size budget.
 *
 * `evaluatorModelsFromState` (`lib/model-tags/evaluator-models.ts`) is the
 * ONE place a model's live `MutablePropertyView` reaches the evaluator; this
 * is the ONE place that overlay gets applied to what a rule reads, so a
 * selector run right after an edit matches the edited value, not the file —
 * on the occurrence AND on its defining TYPE object (`typePropertySetsFor`).
 * A `type=` rule's own type-Name lookup and DELETE-suppression on a
 * TYPE-inherited property (`mergeInheritedPropertySets` has no delete
 * concept) remain base-store-only; both are follow-up scope.
 */
import {
  extractPropertiesOnDemand, extractQuantitiesOnDemand, extractAllEntityAttributes,
  extractTypeEntityOwnProperties, extractTypeEntityOwnQuantities, getInheritanceChainAcrossSchemas, normalizeIfcTypeName, type IfcDataStore,
} from '@ifc-lite/parser';
import type { PropertyValueType, QuantitySet } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { AttrRows } from './filter-match.js';
import { createdFilterRecord } from './effective-filter-fields.js';
import { rootTextEdits, resolvedRetypeSlots, singleAttributeEdit } from './filter-root-edits.js';

type PsetSets = ReturnType<typeof extractPropertiesOnDemand>;

const MAX_TYPE_OBJECT_CLASS_CACHE = 2_048;
const typeObjectClassCache = new Map<string, boolean>();

/** True when `ifcType` inherits from `IfcTypeObject` (e.g. `IfcWallType`, `IfcDoorStyle`). */
export function isTypeObjectClass(ifcType: string): boolean {
  if (!ifcType) return false;
  let cached = typeObjectClassCache.get(ifcType);
  if (cached === undefined) {
    cached = getInheritanceChainAcrossSchemas(normalizeIfcTypeName(ifcType)).includes('IfcTypeObject');
    if (typeObjectClassCache.size < MAX_TYPE_OBJECT_CLASS_CACHE) typeObjectClassCache.set(ifcType, cached);
  }
  return cached;
}

/** The occurrence's own property sets, WITH mutations applied when a
 *  `mutationView` is present — the same call `element-field-reader.ts`'s
 *  `setsFor` makes for the Elements chart's own field column. With
 *  `options.asked`, the view leaves out the sets whose name it refuses. */
export function ownPropertySetsFor(store: IfcDataStore, expressId: number, mutationView: MutablePropertyView | undefined, options: { asked?: (setName: string) => boolean } | undefined): PsetSets;
/** All sets. Stays the last form, as in `extractPropertiesOnDemand`. */
export function ownPropertySetsFor(store: IfcDataStore, expressId: number, mutationView: MutablePropertyView | undefined): PsetSets;
export function ownPropertySetsFor(store: IfcDataStore, expressId: number, mutationView: MutablePropertyView | undefined, options?: { asked?: (setName: string) => boolean }): PsetSets {
  if (!mutationView) return extractPropertiesOnDemand(store, expressId);
  return options ? mutationView.getForEntity(expressId, undefined, options) : mutationView.getForEntity(expressId);
}

/** A type object's own property sets (`HasPropertySets` + `IfcRelDefinesByProperties`),
 *  with live edits applied when `mutationView` has pending changes — identical
 *  with and without an untouched view (#15341). */
export function ownTypeObjectPropertySetsFor(
  store: IfcDataStore,
  expressId: number,
  mutationView: MutablePropertyView | undefined,
): PsetSets {
  if (mutationView?.isDeleted(expressId)) return [];
  if (!mutationView?.hasPendingChanges()) {
    return store.source && store.source.length > 0 && store.sourceKind !== 'tabular'
      ? extractTypeEntityOwnProperties(store, expressId)
      : store.properties?.getForEntity?.(expressId) ?? [];
  }
  return mutationView.getForEntity(expressId, (baseId) => extractTypeEntityOwnProperties(store, baseId, mutationView).map((set) => {
    const out = {
      ...set,
      globalId: set.globalId ?? '',
      properties: set.properties.map((prop) => {
        const entry = { ...prop, type: prop.type as PropertyValueType };
        if ('expressId' in prop) Object.defineProperty(entry, 'expressId', { value: prop.expressId });
        return entry;
      }),
    };
    if ('expressId' in set) Object.defineProperty(out, 'expressId', { value: set.expressId });
    return out;
  }));
}

/** `typeBasePsets` (the defining TYPE object's own property sets, as
 *  `getInheritedTypePsets` in filter-evaluate.ts already resolves them —
 *  the type-specific on-demand path, not `ownPropertySetsFor`, since a
 *  type object walks a different relation than an occurrence) topped up
 *  with the mutation view's edit of that TYPE, when it has one — an
 *  edited pset replaces its base counterpart by name, an untouched one
 *  passes through. Same overlay `element-field-reader.ts`'s `typeSetsFor`
 *  applies for the Elements chart's own field column (#4946 review). */
export function typePropertySetsFor(typeBasePsets: PsetSets, typeId: number, mutationView: MutablePropertyView | undefined): PsetSets {
  if (!mutationView?.hasChanges(typeId)) return typeBasePsets;
  const overlay = mutationView.getForEntity(typeId);
  const overlayNames = new Set(overlay.map((set) => set.name));
  const visibleBase = typeBasePsets.filter((set) => !mutationView.isPropertySetDeleted(typeId, set.name));
  return [...overlay, ...visibleBase.filter((set) => !overlayNames.has(set.name))];
}

type QtySets = ReturnType<typeof extractQuantitiesOnDemand>;

/** Overlay sets first, each topped up with any base quantity of the same set
 *  name it does not itself name; untouched base sets pass through as-is —
 *  same merge `element-field-families.ts`'s `qsetsFor` uses for the same
 *  reason: editing one quantity must not hide its siblings or an unrelated
 *  quantity set (issue #2487). */
function overlayFirstQtySets(overlay: QtySets, base: QtySets): QtySets {
  const byName = new Map(overlay.map((set) => [set.name, set]));
  const merged = overlay.map((set) => {
    const named = new Set(set.quantities.map((q) => q.name));
    const inherited: QtySets[number]['quantities'] = [];
    for (const baseSet of base) {
      if (baseSet.name !== set.name) continue;
      for (const q of baseSet.quantities) if (!named.has(q.name)) { named.add(q.name); inherited.push(q); }
    }
    return inherited.length > 0 ? { ...set, quantities: [...set.quantities, ...inherited] } : set;
  });
  return [...merged, ...base.filter((set) => !byName.has(set.name))];
}

/** The occurrence's quantity sets, WITH mutations applied when present. A
 *  `mutationView` without a quantity extractor (`!hasQuantityBase()`, e.g. a
 *  standalone view or a streamed store) answers `getQuantitiesForEntity` from
 *  its overlay ALONE, which would otherwise make an edited quantity's siblings
 *  — or an untouched quantity set — vanish from a selector's reads; merge the
 *  base back in for that case instead of trusting the overlay as the whole set. */
export function quantitySetsFor(store: IfcDataStore, expressId: number, mutationView: MutablePropertyView | undefined): QtySets {
  if (!mutationView) return extractQuantitiesOnDemand(store, expressId);
  const overlay = mutationView.getQuantitiesForEntity(expressId);
  if (mutationView.hasQuantityBase()) return overlay;
  const base = extractQuantitiesOnDemand(store, expressId).filter((set) => !mutationView.isQuantitySetDeleted(expressId, set.name));
  return overlayFirstQtySets(overlay, base);
}

/** A type object's own quantity sets (`HasPropertySets` + `IfcRelDefinesByProperties`),
 *  with live edits applied when `mutationView` has pending changes — identical
 *  with and without an untouched view (#15341). */
export function ownTypeObjectQuantitySetsFor(
  store: IfcDataStore,
  expressId: number,
  mutationView: MutablePropertyView | undefined,
): QtySets {
  if (mutationView?.isDeleted(expressId)) return [];
  const baseOf = (baseId: number): QtySets => {
    if (!store.source?.length || store.sourceKind === 'tabular') {
      return store.quantities?.getForEntity?.(baseId) ?? [];
    }
    if (!mutationView?.hasPendingChanges()) {
      return extractTypeEntityOwnQuantities(store, baseId);
    }
    return extractTypeEntityOwnQuantities(store, baseId, mutationView, { strict: false });
  };
  if (!mutationView?.hasPendingChanges()) return baseOf(expressId);
  return mutationView.getQuantitiesForEntity(expressId, (baseId) => baseOf(baseId) as QuantitySet[]);
}

// Reopened IFCX has entity columns but no STEP records. Read the same Name as
// the dedicated rule, including explicit empty text and resolved edge labels.
function sourceAttributeRows(store: IfcDataStore, expressId: number): AttrRows {
  if (store.sourceKind !== 'tabular' || store.schemaVersion !== 'IFC5') {
    return extractAllEntityAttributes(store, expressId);
  }
  const rows: AttrRows[number][] = [];
  const name = store.entities.getNameOrUndefined(expressId);
  if (name !== undefined) rows.push({ name: 'Name', value: name });
  // The Description column also returns '' for a missing value.
  const description = store.entities.getDescription(expressId);
  if (description !== '') rows.push({ name: 'Description', value: description });
  return rows;
}

// Keep non-text fields on their existing reader. Apply the same root text
// overrides as the dedicated Name and GlobalId predicates, including clears.
export function attributesFor(store: IfcDataStore, expressId: number, mutationView: MutablePropertyView | undefined): AttrRows {
  if (!mutationView) return sourceAttributeRows(store, expressId);
  const created = createdFilterRecord(store, mutationView, expressId);
  const edits = mutationView.getAttributeMutationsForEntity(expressId);
  const base = created ? [] : sourceAttributeRows(store, expressId);
  const text = rootTextEdits(store, mutationView, expressId, created?.names, edits, base);
  if (created) {
    return created.names.flatMap<AttrRows[number]>((name, index) => {
      if (text?.has(name)) {
        const value = text.get(name);
        return value === undefined ? [] : [{ name, value }];
      }
      const value = created.attributes[index];
      return (typeof value === 'string' && value !== '$') || typeof value === 'number' || typeof value === 'boolean'
        ? [{ name, value }] : [];
    });
  }
  const retypeSlots = resolvedRetypeSlots(store, mutationView, expressId);
  if (!edits.length && !text?.size && !retypeSlots) return base;
  const merged = new Map<string, AttrRows[number]>();
  for (const a of base) {
    if (!retypeSlots?.dropBase || retypeSlots.target?.includes(a.name)) merged.set(a.name, a);
  }
  for (const e of edits) {
    if (!retypeSlots || retypeSlots.target?.includes(e.name)) merged.set(e.name, e);
  }
  for (const [name, value] of text ?? []) {
    if (value === undefined) merged.delete(name);
    else merged.set(name, { name, value });
  }
  return [...merged.values()];
}

/** An edited value for ONE root attribute (#4946 review), for the two rule
 *  kinds that read a dedicated fast-path column instead of `attributesFor`'s
 *  full merge: `name` (`ctx.table.getNameOrUndefined`) and `predefinedType`
 *  (`resolveEntityPredefinedType`). `undefined` means "no edit" — the caller
 *  falls through to its base read, same as an unedited `attributesFor` row. */
export function mutatedAttributeValue(mutationView: MutablePropertyView | undefined, expressId: number, attrName: string): string | undefined {
  return mutationView && singleAttributeEdit(mutationView, expressId, attrName);
}
