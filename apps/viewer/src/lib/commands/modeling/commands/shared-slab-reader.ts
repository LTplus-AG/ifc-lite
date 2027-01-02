/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { StoreEditor } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';

/**
 * The editor that the outline of a slab is read through. A model rebuilt from a shared room has no STEP bytes, so there
 * it also finds the records that everyone in the room was given (#14903).
 *
 * Only for that read. The attribute reader of the whole viewer stays without them: with them, tools that move, split or
 * resize an element would also start on the file's elements in a joined model, which nothing has checked.
 */
export function slabReader(store: IfcDataStore, editor: StoreEditor): StoreEditor {
  const records = store.sharedFile?.records;
  if (!records) return editor;
  const view = editor.getMutationView();
  const shared = (expressId: number) => {
    const record = view.isDeleted(expressId) ? undefined : records.get(expressId);
    return record ? { expressId, type: record.type, attributes: record.attributes } : null;
  };
  const reader: StoreEditor = Object.create(editor);
  reader.getNewEntity = (expressId) => editor.getNewEntity(expressId) ?? shared(expressId);
  reader.readNewEntity = (expressId) => editor.readNewEntity(expressId) ?? shared(expressId);
  reader.getEntityType = (expressId) => editor.getEntityType(expressId) ?? shared(expressId)?.type;
  return reader;
}
