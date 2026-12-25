/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What there is to draw of one model of a room, and whether it is what was drawn last (#14699). */

import type { CollabSession, ModelSlotRef } from '@ifc-lite/collab';
import type { CollabGeomApi } from './geometry-sync';
import { pathInRoomSlot } from './model-slot-ref';

type RoomDoc = CollabSession['doc'];

/**
 * The geometry of one slot: geometry is walked by entity path, and the paths of every other slot are not this
 * model's. An element that is no longer in the model is left out, since its blob holds the number it has for someone
 * else, which is another element's here.
 */
export function slotGeometry(api: CollabGeomApi, slot: ModelSlotRef, pathToId: ReadonlyMap<string, number> | undefined): CollabGeomApi {
  return {
    ...api,
    iterEntities: function* (doc) {
      for (const entry of api.iterEntities(doc)) {
        if (pathInRoomSlot(slot, entry[0]) && (!pathToId || pathToId.has(entry[0]))) yield entry;
      }
    },
  };
}

/**
 * By path, the entity's id and its blobs. Compared with what the last hydrate drew, it tells whether this model's
 * geometry changed, whatever the records and references of the room add up to: geometry is content-addressed, so a
 * shape can change back, and a second copy of a file adds no record at all.
 */
export function shapesIn(api: CollabGeomApi, doc: RoomDoc, pathToId: ReadonlyMap<string, number> | undefined): Map<string, string> {
  const shapes = new Map<string, string>();
  for (const [path] of api.iterEntities(doc)) {
    const blobs = (api.getGeometryRef(doc, path)?.geomIds ?? []).flatMap((geomId) => api.getGeometry(doc, geomId)?.get('blobHash') ?? []);
    if (blobs.length > 0) shapes.set(path, `${pathToId?.get(path) ?? ''}:${blobs.join()}`);
  }
  return shapes;
}

export function sameShapes(a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string> | undefined): boolean {
  if (a.size !== b?.size) return false;
  for (const [path, shape] of a) if (b.get(path) !== shape) return false;
  return true;
}

/** Drop decoded meshes that none of `drawn` shows any more. Files share meshes, so call it once all of them are drawn. */
export function dropReplacedMeshes(cache: Map<string, unknown>, drawn: readonly ReadonlyMap<string, string>[]): void {
  const shown = new Set(drawn.flatMap((shapes) => [...shapes.values()].flatMap((shape) => shape.slice(shape.indexOf(':') + 1).split(','))));
  for (const blob of cache.keys()) if (!shown.has(blob)) cache.delete(blob);
}

/** The room's geometry records and the references to them, in number: once they change, a failed download is worth another try. */
export function geometryCount(api: CollabGeomApi, doc: RoomDoc): string {
  let refs = 0;
  for (const [path] of api.iterEntities(doc)) refs += api.getGeometryRef(doc, path)?.geomIds.length ?? 0;
  return `${doc.getMap('geometry').size}:${refs}`;
}
