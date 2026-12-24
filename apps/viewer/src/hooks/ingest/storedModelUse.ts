/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { takeStoredModel } from '@/services/stored-model-lock';
import { useViewerStore } from '@/store';

/**
 * Keep the stored copies of a model's file from being cleared, from now until the model is closed (#14851). An open
 * model reads shapes from its copy later. `loading` aborts when the load has ended: before that the model may not be
 * in the store yet. False: another tab may be clearing them, so read none.
 */
export async function holdStoredModel(cacheKey: string, modelId: string, loading?: AbortSignal): Promise<boolean> {
  const locks = globalThis.navigator?.locks;
  if (!locks) return true; // Then nothing is ever cleared either.
  const release = await takeStoredModel(locks, cacheKey);
  if (!release) return false;
  const check = () => {
    if ((loading && !loading.aborted) || useViewerStore.getState().models.has(modelId)) return;
    unsubscribe();
    loading?.removeEventListener('abort', check);
    release();
  };
  const unsubscribe = useViewerStore.subscribe(check);
  loading?.addEventListener('abort', check);
  check();
  return true;
}
