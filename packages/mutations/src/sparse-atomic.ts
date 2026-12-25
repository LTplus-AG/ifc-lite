// SPDX-License-Identifier: MPL-2.0
/* This Source Code Form is subject to the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { cooperativeOverlay } from './cooperative-overlay-access.js';
import { adoptCompoundRecords } from './compound-recording.js';
import { onlyShapelessRows } from './overlay-revisions.js';
import { countOverlayRestores, overlayRestoreCount } from './overlay-restores.js';
import { sparseOverlay } from './sparse-overlay.js';
import { withoutEntityExposure } from './entity-read-barrier.js';
import { guardMutableEntities } from './mutable-entity-guard.js';
import type { DraftPurpose } from './express-id-watermark.js';
import type { MutablePropertyView } from './mutable-property-view.js';

export function runSparseAtomic<T>(view: MutablePropertyView, edit: (draft: MutablePropertyView) => T, record: boolean, purpose: DraftPurpose = 'edit') {
  const access = cooperativeOverlay(view), revision = view.getMutationRevision();
  const nextExpressId = view.peekNextExpressId();
  const original = access.capture(), guard = guardMutableEntities(original);
  let dispose: (() => void) | undefined;
  try {
    const transaction = sparseOverlay(original);
    dispose = transaction.dispose;
    // Undo brings back the records a recorded clear removed, so their ids stay taken (#14449).
    const draft = access.draft({ ...transaction.state }, purpose, record ? nextExpressId : undefined);
    const shapes = draft.getShapeRevision(), result = edit(draft);
    if (result !== null && (typeof result === 'object' || typeof result === 'function')
      && 'then' in result && typeof result.then === 'function') {
      void Promise.resolve(result).catch(error => console.error('Discarded asynchronous overlay transaction failed', error));
      throw new TypeError('Overlay transactions must be synchronous; prepare asynchronous work before editing');
    }
    if (view.getMutationRevision() !== revision || view.peekNextExpressId() !== nextExpressId) throw new Error('The IFC overlay changed during a prepared transaction.');
    guard.validate();
    const prepared = withoutEntityExposure(() => transaction.finish(cooperativeOverlay(draft).capture(), record));
    if (record && prepared.changed && !prepared.written.length) throw new Error('A compound edit must record its mutations');
    if (view.getMutationRevision() !== revision || view.peekNextExpressId() !== nextExpressId) throw new Error('The IFC overlay changed during a prepared transaction.');
    guard.validate();
    countOverlayRestores(view, overlayRestoreCount(draft));
    // One edit that can change a shape is enough, reported by a writer or found in the rows.
    const shapeless = draft.getShapeRevision() === shapes && onlyShapelessRows(prepared.before, prepared.after, access.hasGlobalId);
    access.publish(prepared.publish(), prepared.changedIds, shapeless ? 'property' : undefined);
    // Compound edits recorded on the draft stay undoable as one step each.
    adoptCompoundRecords(draft, view);
    return { result, inverse: prepared.inverse, written: prepared.written };
  } finally {
    guard.dispose();
    dispose?.();
  }
}
