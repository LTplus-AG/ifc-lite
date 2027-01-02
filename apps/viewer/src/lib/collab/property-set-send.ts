/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Send a whole property set. The room keeps a set as its properties, so making one, removing one and undoing either are
 * the same send: the room's set becomes what the model has now. Values that agree are not written again, or a send would
 * claim them over a change someone else is making.
 */

import type { CollabSession } from '@ifc-lite/collab';
import type { Property, PropertySet } from '@ifc-lite/data';
import type { IfcDataStore } from '@ifc-lite/parser';
import { pathForEntity } from './entity-paths';
import { mirrorProperty, mirrorPropertyDelete, type CollabDocApi } from './mutation-bridge';
import { propertyValueTypeFor } from './property-type';

interface RoomMap { get(key: string): unknown; entries(): IterableIterator<[string, unknown]> }

interface RoomProperty { value?: unknown; type?: unknown; unit?: unknown }

const normalizedUnit = (unit: unknown): string | undefined =>
  typeof unit === 'string' && unit.length > 0 ? unit : undefined;

function roomSet(session: CollabSession, path: string, name: string): Map<string, RoomProperty> {
  const entity = session.doc.getMap('entities').get(path) as RoomMap | undefined;
  const set = (entity?.get('psets') as RoomMap | undefined)?.get(name) as RoomMap | undefined;
  return new Map(set?.entries() as Iterable<[string, RoomProperty]> | undefined);
}

/** Whether the room has the property as it is here: the value, unit, and the IFC type it is declared with. */
function agrees(api: CollabDocApi, there: RoomProperty, { value, type, dataType, unit }: Property): boolean {
  if (there.value !== value || typeof there.type !== 'string') return false;
  if (normalizedUnit(there.unit) !== normalizedUnit(unit)) return false;
  // Without a declared type only the kind of value is known here, and sending would replace a finer one in the room.
  return dataType === undefined ? there.type === (api.PROPERTY_TYPE_NAMES[type] ?? 'IfcLabel') || propertyValueTypeFor(there.type) === type
    : there.type.toUpperCase() === dataType.toUpperCase();
}

/** `sets`: the sets of this name the element has now, none when it was removed. False when the room does not hold that. */
export function mirrorPropertySet(
  api: CollabDocApi, session: CollabSession, store: IfcDataStore, entityId: number, name: string, sets: readonly PropertySet[],
): boolean {
  const path = pathForEntity(store, entityId);
  if (!path || !api.hasEntity(session.doc, path)) return false;
  const wanted = new Map(sets.flatMap(({ properties }) => properties.map((property) => [property.name, property] as const)));
  // An empty set has no form in the room, so it stays an edit the room does not hold. What it had before goes there too.
  const holds = sets.length === 0 || wanted.size > 0, shared = roomSet(session, path, name);
  if (!holds && shared.size === 0) return false;
  session.transact(() => {
    for (const own of wanted.values()) {
      const { name: property, value, type, dataType, unit } = own, there = shared.get(property);
      if (there && agrees(api, there, own)) continue;
      mirrorProperty(api, session, store, entityId, name, property, value, type, dataType, unit);
    }
    for (const property of shared.keys()) if (!wanted.has(property)) mirrorPropertyDelete(api, session, store, entityId, name, property);
  });
  return holds;
}
