/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** How the reconstruct reads a room: the snapshot its models are built from, and single entities. */

import type { CollabSession, ModelSlot } from '@ifc-lite/collab';
import { snapshotForRecipient } from './room-property-snapshot';
import { keepTreeReferences, withTreeReferences, type TreeReferences } from './room-tree-records';

type RoomReadRuntime = Pick<typeof import('@ifc-lite/collab'),
  'snapshotToIfcx' | 'readableSnapshot' | 'withOlderAttributeEdits' | 'getEntity' | 'entityToJSON'>;

export function createRoomEntityReader(doc: CollabSession['doc'], collab: RoomReadRuntime, notify: (message: string) => void) {
  const references: TreeReferences = new Map();
  /** An entity as the document has it. */
  const structuredForPath = (path: string) => {
    const entity = collab.getEntity(doc, path), json = entity && collab.entityToJSON(entity);
    return json && { ...json, attributes: collab.withOlderAttributeEdits(json.attributes) };
  };
  return {
    structuredForPath,
    /** The same, with its place in the tree as the last snapshot has it (#14789). */
    settledForPath: (path: string) => withTreeReferences(structuredForPath(path), references.get(path)),
    /** One slot, with the records and held elements that its model goes without (#14903). */
    snapshot: (slot: ModelSlot) => {
      const snapshot = snapshotForRecipient(collab.readableSnapshot(collab.snapshotToIfcx(doc, { slot }), doc), notify);
      keepTreeReferences(references, snapshot.data);
      return snapshot;
    },
  };
}
