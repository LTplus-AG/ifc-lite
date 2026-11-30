/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { iterateEffectiveEntityIds, type StoreEditor } from '@ifc-lite/mutations';
import { splitElementsInStore, liveEntityConforms } from '@ifc-lite/create';
import { effectiveMetadataRecord, type IfcDataStore } from '@ifc-lite/parser';
import type { AuthoringOp, ModelAuthoringBatch } from './model-authoring';
import { readSplitSnapshot, sameSplitSnapshot } from './model-authoring-split-state';
import { splitCutInMetres } from './model-authoring-split-params';

type Split = Extract<AuthoringOp, { op: 'element.split' }>;

/** The generic resolver supplies model ownership. This native inventory
 * rejects malformed same-model GUID collisions before assigning effects. */
export function uniqueSplitGuid(store: IfcDataStore, editor: StoreEditor, guid: string): boolean {
  return uniqueSplitGuids(store, editor, [guid]);
}

/** The same Root inventory in one walk for a native aggregate's complete authored population. */
export function uniqueSplitGuids(store: IfcDataStore, editor: StoreEditor, guids: readonly string[]): boolean {
  const hits = new Map(guids.map(guid => [guid, 0]));
  if (hits.size !== guids.length) return false;
  const view = editor.getMutationView();
  const changed = new Set(view.getEffectiveChanges().map(change => change.entityId));
  for (const { expressId } of iterateEffectiveEntityIds(store, view)) {
    const native = changed.has(expressId) || view.getNewEntity(expressId)
      ? effectiveMetadataRecord(store, expressId, view)?.attributes[0] : store.entities.getGlobalId(expressId);
    // Only IfcRoot owns GlobalId: non-root attribute zero can be a Name.
    if (typeof native === 'string' && hits.has(native) && liveEntityConforms(store, expressId, 'IfcRoot', view)) {
      const count = hits.get(native)! + 1;
      if (count > 1) return false;
      hits.set(native, count);
    }
  }
  return [...hits.values()].every(count => count === 1);
}

export function writeNativeSplit(batch: ModelAuthoringBatch, op: Split, store: IfcDataStore, editor: StoreEditor, id: number,
  scopes: Parameters<typeof splitElementsInStore>[3] = {}): ReturnType<typeof splitElementsInStore>[number] {
  const current = readSplitSnapshot(store, editor, id, batch.units);
  if (!sameSplitSnapshot(current, op.expected)) throw new Error('The native split source differs from the expected shape or placement');
  return splitElementsInStore(store, editor, [{ expressId: id, cut: splitCutInMetres(op.cut, batch.units) }], scopes)[0];
}
