/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which STEP classes can name a placement record, so an ownership check before
 * a move reads those records and not the whole file (#15459).
 *
 * The schemas answer it: only a class with an attribute that accepts an
 * `IfcLocalPlacement` can hold one. A class the schema tables do not know always
 * counts as a possible holder, so vendor records stay protected. The holders of
 * any other record are looked up in the whole file.
 */

import {
  getSchemaRegistryForVersion,
  type IfcDataStore,
  type SchemaRegistry,
  type SchemaVersionWithRegistry,
} from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { effectiveReferencers, hasOtherSourceReferencer, prefetchSourceReferencers, sourceReferencers } from '@ifc-lite/export';

type Referencers = (id: number) => readonly number[];
/** Receives the uppercase STEP class of a source record. */
type ClassFilter = (sourceClass: string) => boolean;
type RegistryEntity = SchemaRegistry['entities'][string];

const SCHEMA_VERSIONS: readonly SchemaVersionWithRegistry[] = ['IFC4X3', 'IFC4', 'IFC2X3'];
const entitiesByUpperName = new WeakMap<SchemaRegistry, ReadonlyMap<string, RegistryEntity>>();

function registryEntity(registry: SchemaRegistry, upperName: string): RegistryEntity | undefined {
  let index = entitiesByUpperName.get(registry);
  if (!index) {
    index = new Map(Object.values(registry.entities).map((entity) => [entity.name.toUpperCase(), entity]));
    entitiesByUpperName.set(registry, index);
  }
  return index.get(upperName);
}

/** Whether an attribute declared as `typeName` accepts one of `accepted` (a class and its supertypes). */
function slotAccepts(registry: SchemaRegistry, typeName: string, accepted: ReadonlySet<string>, seen: Set<string>): boolean {
  // Nested lists and aggregate types spell their member inside the name: `IfcCartesianPoint[]`, `SET [1:?] OF IfcX`.
  for (const name of typeName.match(/Ifc\w+/g) ?? []) {
    if (accepted.has(name)) return true;
    if (seen.has(name)) continue;
    seen.add(name);
    const members = registry.selects[name] ?? (registry.types[name] === undefined ? [] : [registry.types[name]]);
    if (members.some((member) => slotAccepts(registry, member, accepted, seen))) return true;
  }
  return false;
}

/** Whether `holder` can name `target` in `version`, or `undefined` when that schema lacks either class. */
function canHoldIn(version: SchemaVersionWithRegistry, holder: string, target: string): boolean | undefined {
  const registry = getSchemaRegistryForVersion(version);
  const targetEntity = registryEntity(registry, target);
  const holderEntity = registryEntity(registry, holder);
  if (!targetEntity?.inheritanceChain || !holderEntity?.allAttributes) return undefined;
  const accepted = new Set(targetEntity.inheritanceChain);
  const seen = new Set<string>();
  return holderEntity.allAttributes.some((attribute) => slotAccepts(registry, attribute.type, accepted, seen));
}

/** The records a placement edit writes. One scan answers for all of them, so a compressed source is inflated once. */
const PLACEMENT_CHAIN: readonly string[] = [
  'IFCLOCALPLACEMENT', 'IFCAXIS2PLACEMENT3D', 'IFCAXIS2PLACEMENT2D', 'IFCCARTESIANPOINT', 'IFCDIRECTION',
];

/** The relations that say which parts belong to an element. They come along in the placement scan. */
const OWNERSHIP_RELATIONS: ReadonlySet<string> = new Set([
  'IFCRELVOIDSELEMENT', 'IFCRELFILLSELEMENT', 'IFCRELPROJECTSELEMENT', 'IFCRELCONNECTSPORTTOELEMENT',
  'IFCRELADHERESTOELEMENT', 'IFCRELCOVERSBLDGELEMENTS', 'IFCRELCOVERSSPACES', 'IFCRELAGGREGATES', 'IFCRELNESTS',
  'IFCRELCONTAINEDINSPATIALSTRUCTURE',
]);

/** Files often use a class or a slot of another schema than they declare, so any version may say yes. */
function mayHold(holder: string, target: string): boolean {
  const answers = SCHEMA_VERSIONS.map((version) => canHoldIn(version, holder, target));
  return answers.includes(true) || !answers.includes(false);
}

/** One function for the life of the module: `sourceReferencers` caches its scan by the function itself. */
const placementScan: ClassFilter = (holder) => (
  OWNERSHIP_RELATIONS.has(holder) || PLACEMENT_CHAIN.some((target) => mayHold(holder, target)));

/**
 * The targets the placement scan answers for. Every slot that accepts a grid or linear placement
 * is an `IfcObjectPlacement` slot, so the classes that can hold a local placement cover both.
 */
const PLACEMENT_TARGETS: ReadonlySet<string> = new Set([...PLACEMENT_CHAIN, 'IFCGRIDPLACEMENT', 'IFCLINEARPLACEMENT']);

/** Any other record (a profile, a property, an element) keeps the complete reader, which also finds holders no schema allows. */
const scanFor = (targetClass: string): ClassFilter | undefined => (
  PLACEMENT_TARGETS.has(targetClass.toUpperCase()) ? placementScan : undefined);

/** The scan for the holders of `id`, by its class in the immutable source. */
function scanOf(store: IfcDataStore, id: number): ClassFilter | undefined {
  // @raw-entity-enumeration-ok point lookup of the target's own class in the immutable source
  const type = (store.entityIndex.byId.get(id) ?? store.deferredEntityIndex?.get(id))?.type;
  return type ? scanFor(type) : undefined;
}

/** Ask `readerFor` once per scan. An id without a source record keeps the complete reader. */
function byTargetClass(store: IfcDataStore, readerFor: (filter: ClassFilter | undefined) => Referencers): Referencers {
  const readers = new Map<ClassFilter | undefined, Referencers>();
  return (id) => {
    const filter = scanOf(store, id);
    let reader = readers.get(filter);
    if (!reader) readers.set(filter, reader = readerFor(filter));
    return reader(id);
  };
}

/** `sourceReferencers`, reading for a placement record only the classes that can name one. */
export function sourceHolders(store: IfcDataStore): Referencers {
  return byTargetClass(store, (filter) => sourceReferencers(store, filter));
}

/** `effectiveReferencers`, reading for a placement record only the source classes that can name one. */
export function effectiveHolders(store: IfcDataStore, view: MutablePropertyView): Referencers {
  return byTargetClass(store, (filter) => effectiveReferencers(store, view, filter));
}

/** Whether the source names `targetId` in any record but `knownHolderId`. */
export function hasOtherSourceHolder(store: IfcDataStore, targetId: number, knownHolderId: number): boolean {
  return hasOtherSourceReferencer(store, targetId, knownHolderId, scanOf(store, targetId));
}

/** A session that changed a class may have turned another relation into an ownership one, so it reads every class. */
const ownershipScan = (view: MutablePropertyView | null): ClassFilter | undefined => (
  !view || view.getTypeMutations?.().size === 0 ? placementScan : undefined);

/** The holders of placement records for a walk of the placement graph; without a view, those in the source. */
export function placementHolders(store: IfcDataStore, view: MutablePropertyView | null): Referencers {
  if (!view) return sourceHolders(store);
  // @raw-entity-enumeration-ok presence check: a partial store without an index only has created records
  return ownershipScan(view) && store.entityIndex?.byId ? effectiveHolders(store, view) : effectiveReferencers(store, view);
}

/** Read the holders of placement records and the relations of elements together where one pass answers them all (#15459). */
export function prefetchHolders(
  store: IfcDataStore, view: MutablePropertyView | null, ids: Iterable<readonly [id: number | null, knownHolderId?: number]>,
): void {
  if (!store.source?.isResident) return;
  const targets = new Map<number, { sourceClass?: ClassFilter; knownHolderId?: number }>();
  for (const [id, knownHolderId] of ids) {
    if (id === null || targets.has(id) || view?.hasNewEntity(id)) continue;
    targets.set(id, { sourceClass: scanOf(store, id) ?? ownershipScan(view), knownHolderId });
  }
  prefetchSourceReferencers(store, targets);
}

/** The relations that say which parts belong to an element, among other holders. */
export function ownershipRelations(store: IfcDataStore, view: MutablePropertyView): Referencers {
  return effectiveReferencers(store, view, ownershipScan(view));
}
