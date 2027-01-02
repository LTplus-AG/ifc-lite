/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The shapes Exploded has to lift, of models reopened from the browser's stored copy (#14770).
 *
 * Such a model draws its ordinary shapes from stored graphics data that cannot be moved one by one, so Exploded used to
 * lift its repeated shapes alone and tore it apart. Its shapes are read into memory first (`withStoredModelsInMemory`),
 * with the notice and the Cancel that a turn has. Until they are there the model stands as it did; from then on it is an
 * ordinary model, and `useLevelDisplayEffect` lifts it like any other.
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import { toast } from '@/components/ui/toast';
import { useViewerStore } from '@/store';
import { StoredModelChangeRefused, withStoredModelsInMemory } from './stored-model-residency';

interface Reading { readonly store: IfcDataStore; readonly controller: AbortController }
/** The reads Exploded waits for, by model id. */
const reading = new Map<string, Reading>();

/**
 * Read the shapes of the `wanted` models, and withdraw from the reads of all others: asked with none, it ends them all.
 * Safe to ask again on every change of the store; a read that is under way for the same opening goes on.
 */
export function readStoredForExploded(wanted: ReadonlySet<string>): void {
  const { models } = useViewerStore.getState();
  for (const [id, { store, controller }] of Array.from(reading)) {
    if (wanted.has(id) && models.get(id)?.ifcDataStore === store) continue;
    reading.delete(id);
    controller.abort();
  }
  for (const id of wanted) {
    const store = models.get(id)?.ifcDataStore;
    if (store && !reading.has(id)) void read(id, { store, controller: new AbortController() });
  }
}

async function read(id: string, entry: Reading): Promise<void> {
  reading.set(id, entry);
  const { signal } = entry.controller;
  try {
    // Nothing to commit: the shapes make a new model entry, and with it the effect asks for the lifts again.
    await withStoredModelsInMemory(useViewerStore, { modelIds: [id], rewrites: [id], commit() {}, guard: { signal } });
  } catch (error) {
    if (!signal.aborted) refused(error);
  } finally {
    if (reading.get(id) === entry) reading.delete(id);
  }
}

/** Without the shapes of one model the storeys would not fit together, so all go back to Stacked, and the user is told why. */
function refused(error: unknown): void {
  const reason = error instanceof StoredModelChangeRefused ? error.reason : undefined;
  const { levelDisplayMode, setLevelDisplayMode } = useViewerStore.getState();
  if (reason === 'closed' || levelDisplayMode !== 'exploded') return; // no such model, or no such wish, any more
  setLevelDisplayMode('stacked');
  const message = error instanceof Error ? error.message : String(error);
  if (reason === 'cancelled') toast.info(message);
  else toast.error(message);
}
