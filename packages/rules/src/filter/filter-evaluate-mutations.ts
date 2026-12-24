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
 */
import { isStepString } from '@ifc-lite/data';
import {
  effectiveSlotValue,
  extractPropertiesOnDemand,
  extractQuantitiesOnDemand,
  extractAllEntityAttributes,
  normalizeIfcTypeName,
  type IfcDataStore,
} from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { AttrRows } from './filter-match.js';
import {
  createdFilterRecord,
  isStringSchemaAttribute,
  namedOptionalText,
  schemaSlotNames,
} from './effective-filter-fields.js';

type PsetSets = ReturnType<typeof extractPropertiesOnDemand>;

/** The occurrence's own property sets, WITH mutations applied when a
 *  `mutationView` is present — the same call `element-field-reader.ts`'s
 *  `setsFor` makes for the Elements chart's own field column. */
export function ownPropertySetsFor(store: IfcDataStore, expressId: number, mutationView: MutablePropertyView | undefined): PsetSets {
  return mutationView ? mutationView.getForEntity(expressId) : extractPropertiesOnDemand(store, expressId);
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
 *  `mutationView` built for a server-hydrated store (no quantity extractor,
 *  `!hasQuantityBase()`) answers `getQuantitiesForEntity` from its overlay
 *  ALONE, which would otherwise make an edited quantity's siblings — or an
 *  untouched quantity set — vanish from a selector's reads; merge the base
 *  back in for that case instead of trusting the overlay as the whole set. */
export function quantitySetsFor(store: IfcDataStore, expressId: number, mutationView: MutablePropertyView | undefined): QtySets {
  if (!mutationView) return extractQuantitiesOnDemand(store, expressId);
  const overlay = mutationView.getQuantitiesForEntity(expressId);
  if (mutationView.hasQuantityBase()) return overlay;
  const base = extractQuantitiesOnDemand(store, expressId).filter((set) => !mutationView.isQuantitySetDeleted(expressId, set.name));
  return overlayFirstQtySets(overlay, base);
}

/** Decode one positional or created-record slot value to the primitive shape `extractAllEntityAttributes` returns. */
function positionalAttrRowValue(raw: unknown): string | number | boolean | undefined {
  if (isStepString(raw)) return raw.literal;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : undefined;
  if (typeof raw === 'boolean') return raw;
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (trimmed === '$' || trimmed === '*' || trimmed === '.U.' || trimmed === '.X.') return undefined;
  if (trimmed === '.T.') return true;
  if (trimmed === '.F.') return false;
  if (/^#\d+$/.test(trimmed)) return Number(trimmed.slice(1));
  if (/^\.[A-Z0-9_]+\.$/i.test(trimmed)) return trimmed.slice(1, -1).toUpperCase();
  return raw;
}

/** Decode one named attribute edit (`setAttribute`) for a filter attribute row. */
function namedAttrRowValue(
  effectiveType: string,
  attrName: string,
  value: string,
  schemaVersion: string | undefined,
): string | boolean | undefined {
  if (isStringSchemaAttribute(effectiveType, attrName, schemaVersion)) {
    return namedOptionalText(value);
  }
  const trimmed = value.trim();
  if (trimmed === '$' || trimmed === '*' || trimmed === '' || trimmed === '.U.' || trimmed === '.X.') return undefined;
  if (trimmed === '.T.') return true;
  if (trimmed === '.F.') return false;
  if (/^\.[A-Z0-9_]+\.$/i.test(trimmed)) return trimmed.slice(1, -1).toUpperCase();
  return value;
}

/** The occurrence's root attributes, applying retype, named edits and positional
 *  edits using the model's schema so filters agree with the saved STEP file (#14993). */
export function attributesFor(store: IfcDataStore, expressId: number, mutationView: MutablePropertyView | undefined): AttrRows {
  const created = createdFilterRecord(store, mutationView, expressId);
  if (created) {
    return created.names.flatMap((name, index) => {
      const value = positionalAttrRowValue(effectiveSlotValue(created, index));
      return value !== undefined ? [{ name, value }] : [];
    });
  }
  const base = extractAllEntityAttributes(store, expressId);
  if (!mutationView) return base;
  const retype = mutationView.getEntityTypeMutation?.(expressId)?.newType
    ?? mutationView.getTypeMutations?.().get(expressId)?.newType;
  const namedEdits = mutationView.getAttributeMutationsForEntity(expressId);
  const positionalEdits = mutationView.getPositionalMutationsForEntity(expressId);
  if (!retype && namedEdits.length === 0 && (!positionalEdits || positionalEdits.size === 0)) {
    return base;
  }
  const effectiveType = retype ? normalizeIfcTypeName(retype) : store.entities.getTypeName(expressId);
  const slots = schemaSlotNames(effectiveType, store.schemaVersion);
  const merged = new Map<string, AttrRows[number]>();
  for (const a of base) {
    if (retype && slots.length > 0 && !slots.includes(a.name)) continue;
    merged.set(a.name, a);
  }
  for (const { name, value } of namedEdits) {
    if (slots.length > 0 && !slots.includes(name)) continue;
    const decoded = namedAttrRowValue(effectiveType, name, value, store.schemaVersion);
    if (decoded === undefined) merged.delete(name);
    else merged.set(name, { name, value: decoded });
  }
  for (const [slot, raw] of positionalEdits ?? []) {
    const name = slots[slot];
    if (!name) continue;
    const decoded = positionalAttrRowValue(raw);
    if (decoded === undefined) merged.delete(name);
    else merged.set(name, { name, value: decoded });
  }
  return [...merged.values()];
}

/** An edited value for ONE root attribute (#4946 review, #14993), for rule kinds
 *  that read a dedicated fast-path accessor (`predefinedType`, lens attributes).
 *  `undefined` means "no edit" — the caller falls through to its base read;
 *  `''` means "explicitly cleared or set empty" so callers do not resurrect a
 *  stale base value. When `store` is supplied, created entities and positional
 *  edits (using the model's schema) are resolved too. */
export function mutatedAttributeValue(
  mutationView: MutablePropertyView | undefined,
  expressId: number,
  attrName: string,
  store?: IfcDataStore,
): string | undefined {
  if (!mutationView) return undefined;
  if (store) {
    const created = createdFilterRecord(store, mutationView, expressId);
    if (created) {
      const idx = created.names.indexOf(attrName);
      if (idx < 0) return '';
      const decoded = positionalAttrRowValue(effectiveSlotValue(created, idx));
      return typeof decoded === 'string' ? decoded : '';
    }
    const retype = mutationView.getEntityTypeMutation?.(expressId)?.newType
      ?? mutationView.getTypeMutations?.().get(expressId)?.newType;
    const namedEdits = mutationView.getAttributeMutationsForEntity(expressId);
    const positionalEdits = mutationView.getPositionalMutationsForEntity(expressId);
    if (!retype && namedEdits.length === 0 && (!positionalEdits || positionalEdits.size === 0)) {
      return undefined;
    }
    const effectiveType = retype ? normalizeIfcTypeName(retype) : store.entities.getTypeName(expressId);
    const slots = schemaSlotNames(effectiveType, store.schemaVersion);
    let touched = false;
    let current: string | undefined;
    if (retype && slots.length > 0 && !slots.includes(attrName)) {
      touched = true;
      current = '';
    }
    for (const { name, value } of namedEdits) {
      if (name !== attrName) continue;
      if (slots.length > 0 && !slots.includes(name)) continue;
      touched = true;
      const decoded = namedAttrRowValue(effectiveType, name, value, store.schemaVersion);
      current = typeof decoded === 'string' ? decoded : '';
    }
    if (positionalEdits && positionalEdits.size > 0) {
      const slot = slots.indexOf(attrName);
      if (slot >= 0 && positionalEdits.has(slot)) {
        touched = true;
        const decoded = positionalAttrRowValue(positionalEdits.get(slot));
        current = typeof decoded === 'string' ? decoded : '';
      }
    }
    return touched ? (current ?? '') : undefined;
  }
  const hit = mutationView.getAttributeMutationsForEntity(expressId).find((e) => e.name === attrName);
  if (!hit) return undefined;
  return hit.value === '$' || hit.value === '*' ? '' : hit.value;
}
