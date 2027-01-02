/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** How the reconstruct reads a room: the snapshot its models are built from, and single entities. */

import type { CollabSession, ModelSlot } from '@ifc-lite/collab';
import { pathInRoomSlot } from './model-slot-ref';
import { snapshotForRecipient } from './room-property-snapshot';
import { keepTreeReferences, withTreeReferences, type TreeReferences } from './room-tree-records';

type RoomReadRuntime = Pick<typeof import('@ifc-lite/collab'),
  'snapshotToIfcx' | 'readableSnapshot' | 'withOlderAttributeEdits' | 'getEntity' | 'entityToJSON'>;

export function createRoomEntityReader(doc: CollabSession['doc'], collab: RoomReadRuntime, notify: (message: string) => void) {
  const references: TreeReferences = new Map();
  const rawAtSnapshot = new Map<string, Readonly<Record<string, string | undefined>>>();
  const dropped = new Set<string>();
  /** An entity as the document has it. */
  const structuredForPath = (path: string) => {
    const entity = collab.getEntity(doc, path), json = entity && collab.entityToJSON(entity);
    return json && { ...json, attributes: collab.withOlderAttributeEdits(json.attributes) };
  };
  /** An existing document entity with settled tree references while the document still holds the snapshot's values (#14789). */
  const settledEntityForPath = (path: string) => {
    const entity = structuredForPath(path), settled = references.get(path);
    if (!entity || !settled) return entity;
    const raw = rawAtSnapshot.get(path);
    const attributes = { ...entity.attributes };
    for (const [key, value] of Object.entries(settled)) {
      if (!raw || JSON.stringify(entity.attributes[key]) === raw[key]) attributes[key] = value;
    }
    return { ...entity, attributes };
  };
  return {
    settledEntityForPath,
    /** Tree relationship records of `slot` that conflict resolution dropped from the last snapshot (#14789). */
    droppedTreeRecordsForSlot: (slot: ModelSlot): readonly string[] => [...dropped].filter((path) => pathInRoomSlot(slot, path)),
    /** The same, with its place in the tree as the last snapshot has it (#14789). */
    settledForPath: (path: string) => withTreeReferences(structuredForPath(path), references.get(path)),
    /** One slot, with the records and held elements that its model goes without (#14903). */
    snapshot: (slot: ModelSlot) => {
      const raw = collab.snapshotToIfcx(doc, { slot });
      const snapshot = snapshotForRecipient(collab.readableSnapshot(raw, doc), notify);
      const before: TreeReferences = new Map(), next: TreeReferences = new Map();
      keepTreeReferences(before, raw.data);
      keepTreeReferences(next, snapshot.data);
      for (const path of [...references.keys()]) {
        if (pathInRoomSlot(slot, path) && !next.has(path)) {
          references.delete(path);
          rawAtSnapshot.delete(path);
        }
      }
      for (const path of [...dropped]) {
        if (pathInRoomSlot(slot, path)) dropped.delete(path);
      }
      for (const path of before.keys()) {
        if (!next.has(path)) dropped.add(path);
      }
      for (const [path, settled] of next) {
        references.set(path, settled);
        const current = structuredForPath(path);
        rawAtSnapshot.set(path, Object.fromEntries(Object.keys(settled).map((key) => [key, JSON.stringify(current?.attributes[key])])));
      }
      return snapshot;
    },
  };
}
