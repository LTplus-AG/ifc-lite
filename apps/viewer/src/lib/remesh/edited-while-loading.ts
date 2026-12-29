/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Elements edited while their model still streams in (#14913).
 *
 * The first file can be edited as soon as it is parsed, and that may be before
 * its geometry is complete. The mesher reads the file as it was opened, so a
 * batch that arrives after a move or a turn shows its part of the element in
 * the old place, next to what the edit drew. These elements are meshed again
 * from the edited file when the load ends.
 */

import type { ViewerState } from '@/store';

type Models = Pick<ViewerState, 'models'>;

/** Model-local ids per model, for the one load that `loadedAt` names: a closed file may come back under its id. */
const edited = new Map<string, { loadedAt: number; ids: Set<number> }>();

export function noteEditWhileLoading({ models }: Models, modelId: string, expressIds: Iterable<number>): void {
  const model = models?.get(modelId);
  if (model?.loadState !== 'streaming-geometry') return;
  let entry = edited.get(modelId);
  if (!entry || entry.loadedAt !== model.loadedAt) edited.set(modelId, entry = { loadedAt: model.loadedAt, ids: new Set() });
  for (const id of expressIds) entry.ids.add(id);
}

/** What was edited during the load of `modelId`, once. */
export function takeEditsWhileLoading({ models }: Models, modelId: string): number[] {
  const entry = edited.get(modelId);
  edited.delete(modelId);
  return entry && entry.loadedAt === models.get(modelId)?.loadedAt ? [...entry.ids] : [];
}
