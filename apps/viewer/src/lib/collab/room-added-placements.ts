/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Where elements that were added after the share stand, for someone who joined (#14992).
 *
 * The STEP file a room carries is the one that was shared, so it knows nothing
 * of a window added to a wall since. The room holds the placement records of
 * such an element. They are laid over the file here, so that the one placement
 * graph answers for both: a moved wall takes its new window along too.
 */

import type { IfcAttributeValue } from '@ifc-lite/data';
import { StoreEditor, type MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { asExpressIdRef } from '@/lib/placement-core';
import { placementGraph } from '@/lib/model-placement/placement-dependents';
import { createModelMutationView } from '@/utils/model-mutation-view';
import type { RoomSymbolicSource } from './room-symbolic-source';
import { attributeNamesForStore } from './schema-attribute-names';

/** The records a placement is made of. None of their attributes is text, so `#5` is always a reference. */
const PLACEMENT_RECORD = /^IFC(LOCALPLACEMENT|AXIS2PLACEMENT[23]D|CARTESIANPOINT|DIRECTION)$/;
/** What says that a part belongs to another element, which matters when a shared placement is split. */
const PART_RELATION = /^IFCREL(VOIDSELEMENT|FILLSELEMENT|PROJECTSELEMENT|AGGREGATES|NESTS)$/;
/** `IfcProduct.ObjectPlacement`, and both ends of the relations above, in every IFC version. */
const OBJECT_PLACEMENT = 5, RELATION_ENDS = [4, 5];
/** Only the place of an added element counts, so one class does for all. The file's schema may not have the real one. */
const STAND_IN = { type: 'IfcBuildingElementProxy', attributes: 9 };

interface AddedPlacements {
  /** The shared file with the added elements in it. Write into a snapshot of it only. */
  view: MutablePropertyView;
  graph: ReturnType<typeof placementGraph>;
  /** Room id to id in `view`, and back, of the added elements. */
  toDraft: ReadonlyMap<number, number>;
  toRoom: ReadonlyMap<number, number>;
  /** Everything that takes an added element along, by its id in `view`. */
  carrying: ReadonlySet<number>;
}

const sourceIds = new WeakMap<ReadonlyMap<number, number>, ReadonlyMap<number, number>>();

/** The id in the shared file of a room element, or none when it was added since. */
export function originalId(ids: ReadonlyMap<number, number>, id: number): number | undefined {
  let toSource = sourceIds.get(ids);
  if (!toSource) {
    toSource = new Map([...ids].map(([sourceId, roomId]) => [roomId, sourceId]));
    sourceIds.set(ids, toSource);
  }
  return toSource.get(id);
}

function layOver(store: IfcDataStore, source: RoomSymbolicSource): AddedPlacements | null {
  const { dataStore: file, added, ownerIds } = source;
  const records: { type: string; attributes: readonly IfcAttributeValue[]; slots: readonly number[]; roomId: number }[] = [];
  const known = new Map<number, number>();
  let elements = 0;
  for (const [roomId, sourceId] of added ?? []) {
    const entity = store.getEntity(roomId);
    if (!entity) continue;
    const type = entity.type.toUpperCase(), attributes = entity.attributes;
    if (sourceId !== null) {
      // A record of the file itself. Moves are in the room's placements, so what an edit made of it is left out here.
      if (file.getEntity(sourceId)?.type.toUpperCase() === type) known.set(roomId, sourceId);
    } else if (PLACEMENT_RECORD.test(type)) {
      records.push({ type: entity.type, attributes, slots: attributes.map((_, slot) => slot), roomId });
    } else if (PART_RELATION.test(type)) {
      records.push({ type: entity.type, attributes, slots: RELATION_ENDS, roomId });
    } else if (attributeNamesForStore(store, entity.type)[OBJECT_PLACEMENT] === 'ObjectPlacement'
      && asExpressIdRef(attributes[OBJECT_PLACEMENT]) !== null) {
      records.push({ type: STAND_IN.type, attributes: attributes.slice(0, STAND_IN.attributes), slots: [OBJECT_PLACEMENT], roomId });
      elements += 1;
    }
  }
  if (elements === 0) return null;

  const view = createModelMutationView(file, 'portable-placement'), editor = new StoreEditor(file, view);
  const toDraft = new Map<number, number>(), toRoom = new Map<number, number>();
  // All of them first: they refer to each other in any order.
  for (const { type, attributes, roomId } of records) {
    known.set(roomId, editor.addEntity(type, attributes.map(() => null)).expressId);
  }
  const translate = (value: IfcAttributeValue): IfcAttributeValue => {
    if (Array.isArray(value)) return value.map(translate);
    if (value !== null && typeof value === 'object' && 'real' in value) return value.real; // as the room writes a coordinate
    if (typeof value !== 'string' || !value.startsWith('#')) return value;
    const roomId = asExpressIdRef(value);
    const id = roomId === null ? undefined : known.get(roomId) ?? originalId(ownerIds, roomId);
    return id === undefined ? null : `#${id}`;
  };
  for (const { type, attributes, slots, roomId } of records) {
    const id = known.get(roomId)!;
    for (const slot of slots) editor.setPositionalAttribute(id, slot, translate(attributes[slot] ?? null));
    if (type !== STAND_IN.type) continue;
    toDraft.set(roomId, id);
    toRoom.set(id, roomId);
  }
  const graph = placementGraph(file, view), carrying = new Set<number>();
  for (const id of toRoom.keys()) for (const carrier of graph.carriers(id)) carrying.add(carrier);
  return { view, graph, toDraft, toRoom, carrying };
}

const laidOver = new WeakMap<RoomSymbolicSource, AddedPlacements | null>();

/** Null when nothing with a place of its own was added. The room model is built anew after each change, with a new
 *  `source`, so one answer holds for each. Its attributes are there once it is registered, not before. */
export function roomAddedPlacements(store: IfcDataStore, source: RoomSymbolicSource): AddedPlacements | null {
  let found = laidOver.get(source);
  if (found === undefined) laidOver.set(source, found = layOver(store, source));
  return found;
}
