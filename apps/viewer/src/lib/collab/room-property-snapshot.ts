/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isTypedPropertyValue, parseV5aKey, type IfcxFile } from '@ifc-lite/ifcx';
import { validatePropertyDataType } from '@ifc-lite/export';
import { collabNotice } from './collab-notices';

/**
 * The room snapshot a recipient's model is built from. Properties with an invalid type are left out of it, while the
 * peer's original record stays in the room.
 */
export function snapshotForRecipient(snapshot: IfcxFile, onReject: (message: string) => void): IfcxFile {
  return { ...snapshot, data: snapshot.data.map(node => {
    if (!node.attributes) return node;
    const attributes = { ...node.attributes };
    for (const [key, value] of Object.entries(attributes)) {
      if (!parseV5aKey(key) || !isTypedPropertyValue(value)) continue;
      try { validatePropertyDataType(value.value, value.type); }
      catch (error) {
        delete attributes[key];
        onReject(collabNotice.roomPropertyRejected(node.path, key, error instanceof Error ? error.message : String(error)));
      }
    }
    return { ...node, attributes };
  }) };
}
