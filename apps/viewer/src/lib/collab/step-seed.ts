/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * STEP IFC → collab seed-source adapter (plan §4.2).
 *
 * `@ifc-lite/collab` stays parser-independent: its `seedFromStep` consumes a
 * minimal structural `StepSeedSource`. This adapter — which lives in the
 * viewer because the viewer owns the parser — walks a parsed `IfcDataStore`
 * and yields one `StepSeedEntity` per GUID-bearing (`IfcRoot`-derived) entity,
 * keyed by its stable `IfcGloballyUniqueId`.
 *
 * Future-aligned on IFCX/IFC5: even though the *source* is legacy STEP, the
 * seed is shaped as IFCX-native data — entities carry flat `bsi::ifc::*`
 * attributes and IFCX `children` for spatial containment. A recipient then
 * reconstructs the full model (spatial tree + properties) through the very
 * same IFCX path as a native IFC5 room (`snapshotToIfcx` → `parseIfcxViewerModel`),
 * with no STEP-specific reconstruction code.
 */

import {
  extractPropertiesOnDemand,
  extractClassificationsOnDemand,
  extractMaterialsOnDemand,
  type IfcDataStore,
} from '@ifc-lite/parser';
import { PropertyValueType } from '@ifc-lite/data';
import { unroundedPropertyValue } from '@ifc-lite/export/step-records';
import type { ClassificationRef, ModelSlotRef, StepSeedEntity, StepSeedSource } from '@ifc-lite/collab';
import { LEGACY_ROOM_SLOT, roomSlotPath } from './model-slot-ref';
import { declarationForSeed } from './quantity-declaration';
import { inUnitOfFile, roomUnitsOf } from './room-units';
import { canShareProperty } from './room-property-omissions';
import { ifcClassUri } from './schema-attribute-names';

const PROPERTY_TYPE_NAMES: Record<number, string> = {
  [PropertyValueType.String]: 'IfcText',
  [PropertyValueType.Real]: 'IfcReal',
  [PropertyValueType.Integer]: 'IfcInteger',
  [PropertyValueType.Boolean]: 'IfcBoolean',
  [PropertyValueType.Logical]: 'IfcLogical',
  [PropertyValueType.Label]: 'IfcLabel',
  [PropertyValueType.Identifier]: 'IfcIdentifier',
  [PropertyValueType.Text]: 'IfcText',
  [PropertyValueType.Enum]: 'IfcLabel',
  [PropertyValueType.Reference]: 'IfcLabel',
  [PropertyValueType.List]: 'IfcText',
};

/** A spatial-tree node as exposed on `IfcDataStore.spatialHierarchy.project`. */
interface SpatialNodeLike {
  expressId: number;
  elevation?: number;
  children: SpatialNodeLike[];
  elements: number[];
}

/**
 * Walk the parsed spatial hierarchy and build, per parent GUID path, the IFCX
 * `children` map (`childPath → childPath`) covering both spatial decomposition
 * (Project→Site→Building→Storey) and element containment. The key is arbitrary
 * for IFCX composition, so we reuse the child path.
 */
function buildChildrenByPath(
  store: IfcDataStore,
  pathFor: (expressId: number) => string | null,
): Map<string, Record<string, string>> {
  const byPath = new Map<string, Record<string, string>>();
  const root = (store.spatialHierarchy?.project ?? null) as SpatialNodeLike | null;
  if (!root) return byPath;

  const walk = (node: SpatialNodeLike) => {
    const parentPath = pathFor(node.expressId);
    if (parentPath) {
      const children: Record<string, string> = {};
      for (const child of node.children) {
        const cp = pathFor(child.expressId);
        if (cp) children[cp] = cp;
      }
      for (const elementId of node.elements) {
        const ep = pathFor(elementId);
        if (ep) children[ep] = ep;
      }
      if (Object.keys(children).length > 0) byPath.set(parentPath, children);
    }
    for (const child of node.children) walk(child);
  };
  walk(root);
  return byPath;
}

const STEP_TYPE_OWN_PSETS_PREFIX = 'stepTypeOwnPsets:';
const STEP_OBJECT_TYPE_PREFIX = 'stepObjectType:';

/**
 * Every classification of one entity, own and from its type. An entity may have
 * several codes in one system (Uniclass Ss_25 and Pr_20); a code named twice is
 * one entry.
 */
function classificationsOf(store: IfcDataStore, expressId: number): ClassificationRef[] {
  const refs = new Map<string, ClassificationRef>();
  for (const { system, identification, name, location, description } of extractClassificationsOnDemand(store, expressId)) {
    const code = identification || name;
    if (!system || !code) continue;
    const key = JSON.stringify([system, code]);
    if (refs.has(key)) continue;
    refs.set(key, { system, code, ...(location ? { uri: location } : {}), ...(description ? { description } : {}) });
  }
  return [...refs.values()];
}

/** Record that a STEP model slot was seeded with `IfcTypeObject.HasPropertySets` (#15360). */
export function markStepTypeOwnPsetsSeeded(
  doc: { getMap<T>(name: string): { set(key: string, value: T): unknown } },
  slot: ModelSlotRef = LEGACY_ROOM_SLOT,
): void {
  doc.getMap<unknown>('meta').set(`${STEP_TYPE_OWN_PSETS_PREFIX}${slot.slotId}`, true);
}

/** True when a STEP model slot was seeded by a version that populated `IfcTypeObject.HasPropertySets`. */
export function hasStepTypeOwnPsetsSeeded(
  doc: { getMap<T>(name: string): { get(key: string): T | undefined } },
  slot: ModelSlotRef = LEGACY_ROOM_SLOT,
): boolean {
  return doc.getMap<unknown>('meta').get(`${STEP_TYPE_OWN_PSETS_PREFIX}${slot.slotId}`) === true;
}

/** Record that a STEP model slot was seeded with ordinary elements' `ObjectType` column. */
export function markStepObjectTypeSeeded(
  doc: { getMap<T>(name: string): { set(key: string, value: T): unknown } },
  slot: ModelSlotRef = LEGACY_ROOM_SLOT,
): void {
  doc.getMap<unknown>('meta').set(`${STEP_OBJECT_TYPE_PREFIX}${slot.slotId}`, true);
}

/** True when a STEP model slot was seeded by a version that populated ordinary elements' `ObjectType`. */
export function hasStepObjectTypeSeeded(
  doc: { getMap<T>(name: string): { get(key: string): T | undefined } },
  slot: ModelSlotRef = LEGACY_ROOM_SLOT,
): boolean {
  return doc.getMap<unknown>('meta').get(`${STEP_OBJECT_TYPE_PREFIX}${slot.slotId}`) === true;
}

/**
 * Seed a STEP model slot and record that type-object own property sets were included.
 * Both go out as one update: a second transaction is one more relay frame per
 * model (#4444), and a guest could see the entities without the record.
 */
export function seedStepSlot<TDoc extends {
  getMap<T>(name: string): { set(key: string, value: T): unknown };
  transact(edit: () => void, origin: unknown): unknown;
}>(
  collab: {
    SEED_ORIGIN: unknown;
    seedFromStep(doc: TDoc, source: StepSeedSource, options: { slot: ModelSlotRef }): unknown;
  },
  doc: TDoc,
  store: IfcDataStore,
  fileName: string | undefined,
  slot: ModelSlotRef,
): void {
  const source = buildStepSeedSource(store, fileName, slot);
  // The outer origin wins, and undo must keep ignoring the seed.
  doc.transact(() => {
    collab.seedFromStep(doc, source, { slot });
    markStepTypeOwnPsetsSeeded(doc, slot);
    markStepObjectTypeSeeded(doc, slot);
  }, collab.SEED_ORIGIN);
}

/**
 * Adapt a parsed STEP `IfcDataStore` into an IFCX-native collab `StepSeedSource`.
 * `slot` is the room slot the model is shared into (#4444): every path the
 * source carries — the `children` references — is qualified with it, and the
 * seeder must be handed the same slot so entity paths and references agree.
 * Omitted, the source is shaped for a single-model room (`/<guid>`).
 */
export function buildStepSeedSource(
  store: IfcDataStore,
  fileName?: string,
  slot: ModelSlotRef = LEGACY_ROOM_SLOT,
): StepSeedSource {
  const guidPathFor = (expressId: number): string | null => {
    const guid = store.entities.getGlobalId(expressId);
    return guid ? roomSlotPath(slot, guid) : null;
  };
  const childrenByPath = buildChildrenByPath(store, guidPathFor);
  const storeyElevations = store.spatialHierarchy?.storeyElevations, units = roomUnitsOf(store);

  function* iterate(): Generator<StepSeedEntity> {
    let skippedNames = 0;
    // @raw-entity-enumeration-ok owner-seed passes the mutation-materialized, reparsed share snapshot, whose source index is complete.
    for (const [expressId, ref] of store.entityIndex.byId.entries()) {
      // Resolve EVERYTHING root-attribute-shaped from the columnar entity
      // TABLE, never `extractEntityAttributesOnDemand`: the on-demand helper
      // re-parses the source buffer per call, and this loop visits every
      // entity in the model — on large STEP files that froze the browser
      // before the room was seeded (AGENTS.md: never call it in loops). The
      // table also carries GlobalId for geometric products the compact index
      // can't attribute-extract, so keying by the table is *more* complete.
      // (`Tag` has no table column; seed attributes are best-effort and it is
      // dropped rather than paying a per-entity re-parse.)
      const guid = store.entities.getGlobalId(expressId);
      // Only IfcRoot-derived entities carry a GUID — the CRDT key.
      if (!guid) continue;

      // Proper-cased class from the entity table; fall back to the raw
      // (UPPERCASE) STEP type for resource-level entities ('Unknown').
      const tableName = store.entities.getTypeName(expressId);
      const ifcClass = tableName && tableName !== 'Unknown' ? tableName : ref.type;

      // IFCX-native flat attributes.
      const attributes: Record<string, unknown> = {
        'bsi::ifc::class': { code: ifcClass, uri: ifcClassUri(ifcClass) },
      };
      const name = store.entities.getName(expressId);
      const description = store.entities.getDescription(expressId);
      const objectType = store.entities.getObjectType(expressId);
      const tag = store.entities.getTag?.(expressId);
      if (name) attributes['bsi::ifc::prop::Name'] = name;
      if (description) attributes['bsi::ifc::prop::Description'] = description;
      if (objectType) attributes['bsi::ifc::prop::ObjectType'] = objectType;
      if (tag) attributes['bsi::ifc::prop::Tag'] = tag;

      // Storey elevation drives the hierarchy builder's storey ordering.
      if (ifcClass === 'IfcBuildingStorey') {
        const elevation = storeyElevations?.get(expressId);
        if (typeof elevation === 'number') {
          attributes['bsi::ifc::prop::Elevation'] = elevation;
        }
      }

      // Structured carriers preserve exact set names and distinguish them
      // from IFCX display groups derived from ordinary root attributes.
      // IFC names are file-controlled. Null-prototype dictionaries preserve
      // legal names such as "__proto__" as ordinary data.
      const psets: NonNullable<StepSeedEntity['psets']> = Object.create(null);
      for (const pset of extractPropertiesOnDemand(store, expressId)) {
        if (pset.predefined) continue;
        for (const prop of pset.properties) {
          if (prop.value === null || prop.value === undefined) continue;
          if (!canShareProperty(pset.name, prop.name)) { skippedNames++; continue; }
          const values = psets[pset.name] ?? (psets[pset.name] = Object.create(null));
          const exact = unroundedPropertyValue(store, null, expressId, pset.name, prop);
          const value = Array.isArray(exact) ? JSON.stringify(exact) : exact;
          values[prop.name] = {
            type: prop.dataType ?? PROPERTY_TYPE_NAMES[prop.type] ?? 'IfcLabel',
            value,
            ...(prop.unit !== undefined ? { unit: prop.unit } : {}),
          };
        }
      }
      const quantities: NonNullable<StepSeedEntity['quantities']> = Object.create(null);
      const quantityTypes: NonNullable<StepSeedEntity['quantityTypes']> = Object.create(null);
      for (const qset of store.getQuantities?.(expressId) ?? store.quantities?.getForEntity?.(expressId) ?? []) {
        for (const quantity of qset.quantities) {
          const value = inUnitOfFile(quantity, units);
          // One that cannot be given in the file's unit is sent as it is, and what is known of its unit is said beside it.
          const values = quantities[qset.name] ?? (quantities[qset.name] = Object.create(null));
          values[quantity.name] = value ?? quantity.value;
          const types = quantityTypes[qset.name] ?? (quantityTypes[qset.name] = Object.create(null));
          types[quantity.name] = declarationForSeed(qset.name, quantity, value !== null);
        }
      }

      // The recipient's source-dependent cards can't run on a reconstructed
      // store: it shows classifications and materials as property groups.
      const classifications = classificationsOf(store, expressId);
      const material = extractMaterialsOnDemand(store, expressId);
      if (material?.name) attributes['bsi::ifc::material::Name'] = material.name;
      if (material?.layers && material.layers.length > 0) {
        const layerSummary = material.layers
          .map((l) => `${l.materialName ?? l.name ?? ''}${l.thickness ? ` (${l.thickness})` : ''}`)
          .filter((s) => s.trim().length > 0)
          .join(', ');
        if (layerSummary) attributes['bsi::ifc::material::Layers'] = layerSummary;
      }

      yield {
        guid,
        ifcClass,
        attributes,
        psets: Object.keys(psets).length ? psets : undefined,
        quantities: Object.keys(quantities).length ? quantities : undefined,
        quantityTypes,
        classifications: classifications.length ? classifications : undefined,
        children: childrenByPath.get(roomSlotPath(slot, guid)),
      };
    }
    if (skippedNames) console.warn('[collab] Skipped properties with "::" in a set or member name:', skippedNames);
  }

  return {
    // A fresh iterator each time it's consumed (re-iterable).
    entities: { [Symbol.iterator]: iterate },
    header: { schema: store.schemaVersion, fileName },
  };
}
