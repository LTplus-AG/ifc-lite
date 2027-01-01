/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What the Model workspace knows about an element kind (charter #6232,
 * M2.5): the IFC class of its occurrences and of its type objects, and how a
 * material layer set sits on it. Plus the live reads the inspector and the
 * transaction's defaults need: an element's kind, type and layer set, the
 * types of a class, and the model's materials.
 *
 * Every read goes through the mutation overlay, so a type, material or
 * relationship authored this session counts, and a deleted one does not.
 */

import { liveEntityConforms, readRelatedLists, fromNativeLength } from '@ifc-lite/create';
import { iterateEffectiveEntityIds, type MutablePropertyView } from '@ifc-lite/mutations';
import { effectiveMetadataRecord, getAttributeNamesForSchema, getSchemaRegistryForVersion, type IfcDataStore } from '@ifc-lite/parser';
import { effectiveListStringAttribute } from '@/lib/lists/effective-provider-entities';
import { getModelLengthUnitScale } from '@/lib/length-unit-scale';
import { layerSetLengthScale } from '../../../../../../packages/create/src/in-store/layer-set-unit.js';
import type { AuthoredElementKind, AuthoringDefaults } from '@/store/slices/authoringDefaultsSlice';

export interface AuthoredKindInfo {
  /** The occurrence class, subtypes included (`IfcWallStandardCase` is a wall). */
  readonly occurrence: string;
  readonly type: string;
  /** How a layer set runs through it: across a wall, up through a slab. Absent: no layer sets. */
  readonly layers?: 'AXIS2' | 'AXIS3';
}

/** Checked in this order; the first class an element conforms to names its kind. */
export const AUTHORED_KINDS: Readonly<Record<AuthoredElementKind, AuthoredKindInfo>> = {
  wall: { occurrence: 'IfcWall', type: 'IfcWallType', layers: 'AXIS2' },
  slab: { occurrence: 'IfcSlab', type: 'IfcSlabType', layers: 'AXIS3' },
  roof: { occurrence: 'IfcRoof', type: 'IfcRoofType', layers: 'AXIS3' },
  plate: { occurrence: 'IfcPlate', type: 'IfcPlateType', layers: 'AXIS3' },
  column: { occurrence: 'IfcColumn', type: 'IfcColumnType' },
  beam: { occurrence: 'IfcBeam', type: 'IfcBeamType' },
  member: { occurrence: 'IfcMember', type: 'IfcMemberType' },
  door: { occurrence: 'IfcDoor', type: 'IfcDoorType' },
  window: { occurrence: 'IfcWindow', type: 'IfcWindowType' },
  space: { occurrence: 'IfcSpace', type: 'IfcSpaceType' },
};

const KINDS = Object.keys(AUTHORED_KINDS) as AuthoredElementKind[];

/**
 * The kind the running command builds next, for the inspector's defaults
 * mode. The Slab and Beam commands build the class picked in their bar
 * (`slabClass`: slab, roof or plate; `beamClass`: beam or member), so their
 * defaults are that class's.
 */
export function commandKind(
  commandId: string | null | undefined,
  defaults: Pick<AuthoringDefaults, 'slabClass' | 'beamClass'>,
): AuthoredElementKind | null {
  switch (commandId) {
    case 'wall.place': return 'wall';
    case 'slab.place': return defaults.slabClass;
    case 'column.place': return 'column';
    case 'beam.place': return defaults.beamClass;
    case 'room.place': return 'space';
    case 'door.place': return 'door';
    case 'window.place': return 'window';
    default: return null;
  }
}

export interface LiveModel {
  readonly dataStore: IfcDataStore;
  readonly view: MutablePropertyView | null | undefined;
}

export interface NamedEntity {
  readonly expressId: number;
  readonly name: string;
}

export function authoredKindOf({ dataStore, view }: LiveModel, expressId: number): AuthoredElementKind | null {
  return KINDS.find((kind) => liveEntityConforms(dataStore, expressId, AUTHORED_KINDS[kind].occurrence, view)) ?? null;
}

/**
 * The live `Name`. The entity table indexes names of IfcRoot entities only,
 * so for a file's IfcMaterial (not an IfcRoot) the source record's `Name`
 * slot is read instead.
 */
export function entityName({ dataStore, view }: LiveModel, expressId: number): string {
  return effectiveListStringAttribute(dataStore, view ?? undefined, expressId, 'Name', () => {
    const indexed = dataStore.entities.getName(expressId);
    if (indexed) return indexed;
    const entity = dataStore.getEntity(expressId);
    const slot = entity ? getAttributeNamesForSchema(entity.type, dataStore.schemaVersion).indexOf('Name') : -1;
    const value = slot < 0 ? undefined : entity?.attributes[slot];
    return typeof value === 'string' ? value : '';
  });
}

function named(model: LiveModel, ids: Iterable<number>): NamedEntity[] {
  return [...ids]
    .map((expressId) => ({ expressId, name: entityName(model, expressId) || `#${expressId}` }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.expressId - b.expressId);
}

function liveIdsOf(model: LiveModel, ifcClass: string): number[] {
  const { dataStore, view } = model;
  return Array.from(iterateEffectiveEntityIds(dataStore, view, [ifcClass.toUpperCase()]), (e) => e.expressId)
    .filter((id) => liveEntityConforms(dataStore, id, ifcClass, view));
}

const REGISTRY_VERSIONS = new Set(['IFC2X3', 'IFC4', 'IFC4X3']);

/**
 * Whether the model's schema has the kind's type class at all (decision D2:
 * IFC2X3 has no IfcDoorType or IfcWindowType, only the older styles, so a
 * door or window there keeps no type; an IFC5 model takes none).
 */
export function typeClassInSchema({ dataStore }: LiveModel, kind: AuthoredElementKind): boolean {
  const version = String(dataStore.schemaVersion ?? 'IFC4').toUpperCase();
  if (!REGISTRY_VERSIONS.has(version)) return false;
  const registry = getSchemaRegistryForVersion(version as Parameters<typeof getSchemaRegistryForVersion>[0]);
  const wanted = AUTHORED_KINDS[kind].type.toUpperCase();
  return Object.keys(registry.entities).some((name) => name.toUpperCase() === wanted);
}

/** The kind's type objects in the model, by name. Empty when the schema has no such class. */
export function typesOfKind(model: LiveModel, kind: AuthoredElementKind): NamedEntity[] {
  return named(model, liveIdsOf(model, AUTHORED_KINDS[kind].type));
}

export function materialsOf(model: LiveModel): NamedEntity[] {
  return named(model, liveIdsOf(model, 'IfcMaterial'));
}

function relatingOf(model: LiveModel, relType: 'IfcRelDefinesByType' | 'IfcRelAssociatesMaterial', expressId: number): number | null {
  return readRelatedLists(model.dataStore, relType, model.view).find((rel) => rel.relatedIds.includes(expressId))?.relatingId ?? null;
}

export function typeOf(model: LiveModel, expressId: number): number | null {
  return relatingOf(model, 'IfcRelDefinesByType', expressId);
}

/** The occurrences a type object types (IfcRelDefinesByType.RelatedObjects). */
export function occurrencesOf(model: LiveModel, typeId: number): number[] {
  return readRelatedLists(model.dataStore, 'IfcRelDefinesByType', model.view)
    .filter((rel) => rel.relatingId === typeId)
    .flatMap((rel) => rel.relatedIds);
}

/** Native layer metadata follows the same named/positional record used for STEP export (#7275). */
function liveAttributes({ dataStore, view }: LiveModel, id: number): unknown[] | null {
  const record = effectiveMetadataRecord(dataStore, id, view ?? undefined);
  return record?.attributes.length ? record.attributes : null;
}

function refId(value: unknown): number | null {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value;
  const match = typeof value === 'string' ? /^#(\d+)$/.exec(value) : null;
  return match ? Number(match[1]) : null;
}

function real(value: unknown): number {
  if (typeof value === 'number') return value;
  if (value && typeof value === 'object' && 'real' in value) return Number(value.real);
  return Number.NaN;
}

export interface LayerRow {
  readonly materialId: number | null;
  /** Metres. */
  readonly thickness: number;
}

export interface LiveLayerSet {
  readonly layerSetId: number;
  readonly layers: readonly LayerRow[];
  /** Where the set is associated: on the element itself, or through its type. */
  readonly via: 'element' | 'type';
}

/** The layers of an IfcMaterialLayerSet, outermost first, in metres; null when they, or their length unit, cannot be read. */
export function readLayerSet(model: LiveModel, layerSetId: number): LayerRow[] | null {
  if (!liveEntityConforms(model.dataStore, layerSetId, 'IfcMaterialLayerSet', model.view)) return null;
  const refs = liveAttributes(model, layerSetId)?.[0];
  if (!Array.isArray(refs)) return null;
  const lengthUnitScale = layerSetLengthScale(model.dataStore, model.view, layerSetId, getModelLengthUnitScale(model.dataStore));
  if (lengthUnitScale === null) return null;
  const unit = { lengthUnitScale };
  const layers: LayerRow[] = [];
  for (const ref of refs) {
    const layerId = refId(ref);
    if (layerId === null || !liveEntityConforms(model.dataStore, layerId, 'IfcMaterialLayer', model.view)) return null;
    const layer = liveAttributes(model, layerId), thickness = real(layer?.[1]), materialId = refId(layer?.[0]);
    if (!Number.isFinite(thickness) || layer?.[0] !== null && materialId === null
      || materialId !== null && !liveEntityConforms(model.dataStore, materialId, 'IfcMaterial', model.view)) return null;
    layers.push({ materialId, thickness: fromNativeLength(unit, thickness) });
  }
  return layers;
}

/** An associated IfcMaterialLayerSetUsage or IfcMaterialLayerSet, resolved to the set. */
function layerSetBehind(model: LiveModel, materialId: number | null): number | null {
  if (materialId === null) return null;
  if (liveEntityConforms(model.dataStore, materialId, 'IfcMaterialLayerSetUsage', model.view)) {
    return refId(liveAttributes(model, materialId)?.[0]);
  }
  return liveEntityConforms(model.dataStore, materialId, 'IfcMaterialLayerSet', model.view) ? materialId : null;
}

/** The element's layer set: its own association first, then its type's. */
export function layerSetOf(model: LiveModel, expressId: number): LiveLayerSet | null {
  const ownMaterial = relatingOf(model, 'IfcRelAssociatesMaterial', expressId);
  const own = layerSetBehind(model, ownMaterial);
  // Any occurrence material association overrides the type, including a plain material.
  const typeId = ownMaterial === null ? typeOf(model, expressId) : null;
  const inherited = typeId === null ? null : layerSetBehind(model, relatingOf(model, 'IfcRelAssociatesMaterial', typeId));
  const layerSetId = own ?? inherited;
  const layers = layerSetId === null ? null : readLayerSet(model, layerSetId);
  return layerSetId === null || !layers ? null : { layerSetId, layers, via: own !== null ? 'element' : 'type' };
}
