/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { asSourceBytes, type IfcDataStore, type IfcSourceBytes } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { refGroupFromArg } from './reference-collector.js';
import { readEntityArgs, type EntityByteRangeIndex } from './subset-entity-reader.js';
import type { EffectiveEntityIndex } from './effective-index.js';
import { getCompleteEntityIndex } from './entity-iteration.js';

export const PRESENTATION_MAP_TYPES = ['IFCINDEXEDTRIANGLETEXTUREMAP', 'IFCINDEXEDPOLYGONALTEXTUREMAP', 'IFCTEXTUREMAP', 'IFCINDEXEDCOLOURMAP'] as const;

/** #4243/#7711: rescue by MappedTo geometry, never by a shared image, UV or colour resource.
 * Effective reference groups replace overridden targets; refsOf intentionally
 * unions original and edited refs and would resurrect a hidden map after retargeting.
 */
export function presentationMapTarget(
  source: Uint8Array | IfcSourceBytes,
  index: EntityByteRangeIndex & Pick<EffectiveEntityIndex, 'refGroupsOf'>,
  expressId: number,
): number | undefined {
  const sourceGroups = readEntityArgs({ source: asSourceBytes(source) }, index, expressId)?.args.map(refGroupFromArg);
  const groups = index.refGroupsOf?.(expressId, sourceGroups) ?? sourceGroups ?? [];
  // EXPRESS places MappedTo after inherited Maps (indexed maps), or after
  // Maps and Vertices (IfcTextureMap). Do not narrow its IfcFace target by
  // concrete type: IfcFaceSurface and IfcAdvancedFace are valid targets too.
  const type = index.get(expressId)?.type?.toUpperCase();
  const target = groups[type === 'IFCINDEXEDCOLOURMAP' ? 0 : type === 'IFCTEXTUREMAP' ? 2 : 1];
  return typeof target === 'number' ? target : undefined;
}

/** Per model, the maps of the FILE by the geometry they name. A model can hold
 *  one map per shape, and an edit asks about a few shapes: read them all once. */
const fileMaps = new WeakMap<IfcDataStore, ReadonlyMap<number, readonly number[]>>();

function fileMapsByTarget(store: IfcDataStore): ReadonlyMap<number, readonly number[]> {
  const known = fileMaps.get(store);
  if (known) return known;
  const byTarget = new Map<number, number[]>();
  const records = getCompleteEntityIndex(store);
  for (const type of PRESENTATION_MAP_TYPES) {
    // @raw-entity-enumeration-ok the file's own maps; presentationMapsOf checks each hit against the effective index and adds the session's maps
    for (const id of store.entityIndex.byType.get(type) ?? []) {
      const target = presentationMapTarget(store.source, records, id);
      if (target === undefined) continue;
      const maps = byTarget.get(target);
      if (maps) maps.push(id);
      else byTarget.set(target, [id]);
    }
  }
  fileMaps.set(store, byTarget);
  return byTarget;
}

/**
 * The live colour and texture maps of any of `geometry`, in the order a save
 * writes them: file order, then this session's in the order it made them. Of
 * two maps on one shape the mesher takes the first that it can read.
 *
 * After the first call for a model the cost follows `geometry`, not the number
 * of maps in the file or of edits to other maps.
 */
export function presentationMapsOf(
  store: IfcDataStore,
  view: MutablePropertyView | null,
  index: EffectiveEntityIndex,
  geometry: ReadonlySet<number>,
): number[] {
  // A record of another class may be a map only now.
  const candidates = new Set(view?.getTypeMutations().keys());
  const ofFile = fileMapsByTarget(store);
  for (const id of geometry) {
    for (const map of ofFile.get(id) ?? []) candidates.add(map);
    for (const { expressId } of view?.getNewEntitiesReferencing(id) ?? []) candidates.add(expressId);
    // An edit may have made a map name this shape instead of another.
    for (const map of view?.getAttributeOverrideReferenceCandidates(id) ?? []) candidates.add(map);
  }
  const types: readonly string[] = PRESENTATION_MAP_TYPES;
  const maps = [...candidates].filter((id) => {
    if (!types.includes(index.typeOf(id) ?? '')) return false;
    const target = presentationMapTarget(store.source, index, id);
    return target !== undefined && geometry.has(target);
  });
  const place = (id: number): [created: number, at: number] => index.isOverlayCreated(id)
    ? [1, view?.getNewEntityCreationOrder(id) ?? id]
    : [0, index.get(id)?.byteOffset ?? 0];
  return maps
    .map((id) => ({ id, place: place(id) }))
    .sort((a, b) => a.place[0] - b.place[0] || a.place[1] - b.place[1])
    .map(({ id }) => id);
}
