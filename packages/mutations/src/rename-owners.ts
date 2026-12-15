/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Rename sets or rename/move members on several owners as one undo operation. */
import { recordCompoundMutation } from './compound-recording.js';
import type { MutablePropertyView } from './mutable-property-view.js';
import type { PropertyOverlayContext } from './property-overlay-ops.js';
import { renamePropertyOverlay } from './rename-property.js';
import { generateMutationId, type PropertyPath } from './types.js';

export function renamePropertyOnOwners(
  view: MutablePropertyView, entityIds: Iterable<number>, from: PropertyPath, to: PropertyPath,
  contextOf: (draft: MutablePropertyView) => PropertyOverlayContext,
): void {
  for (const path of [from, to]) {
    if (!path.psetName.trim() || (path.propName !== undefined && !path.propName.trim())) {
      throw new Error('Property set and property names must not be blank');
    }
  }
  const ids = new Set(entityIds);
  if (!ids.size) throw new Error('Select at least one property owner');
  // One id across owners lets a replay pair each owner's records and repeat them as one step.
  const operation = generateMutationId();
  recordCompoundMutation(view, draft => {
    const ctx = contextOf(draft);
    for (const id of ids) {
      if (draft.isDeleted(id)) throw new Error(`Property owner #${id} is deleted`);
      renamePropertyOverlay(ctx, id, from, to, operation);
    }
  });
}
