/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useViewerStore } from '@/store';
import { nextFrameOrTimeout } from '@/utils/frameWait';

/** Frames a move that is already recorded gets to reach the meshes. */
const DRAIN_FRAMES = 4;
const DRAIN_FRAME_WAIT_MS = 250;

/**
 * Run `read` so that everything it reads has one storey height (#14707).
 *
 * Exploded moves meshes in place, and a clash run reads them over many yields: boxes first, triangles
 * later. If the storeys move meanwhile, `read` is aborted and starts again, inside the same run, so the
 * findings are those of an undisturbed run. Every move installs a new offsets Map, so one that is undone
 * counts too. `read` must not publish: only its last, undisturbed attempt returns.
 *
 * Placement or an edit that changed as well ends the run as it always did: its rules were resolved
 * before the edit, so it must not start over on the new state.
 */
export async function atOneStoreyHeight<T>(signal: AbortSignal, read: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const { mutationVersion, modelPlacement: { revision } } = useViewerStore.getState();
  for (;;) {
    // A mounted viewport moves the meshes a render after the offsets are recorded. Without one they stay pending.
    for (let i = 0; i < DRAIN_FRAMES && !signal.aborted && useViewerStore.getState().pendingMeshTranslations?.size; i += 1) {
      await nextFrameOrTimeout(DRAIN_FRAME_WAIT_MS);
    }
    const attempt = new AbortController();
    const abort = () => attempt.abort();
    if (signal.aborted) abort();
    signal.addEventListener('abort', abort, { once: true });
    const { appliedEntityLevelOffsets } = useViewerStore.getState();
    let again = false;
    const unsubscribe = useViewerStore.subscribe((now) => {
      if (now.appliedEntityLevelOffsets === appliedEntityLevelOffsets) return;
      again = now.mutationVersion === mutationVersion && now.modelPlacement.revision === revision;
      abort();
    });
    try {
      const out = await read(attempt.signal);
      attempt.signal.throwIfAborted();
      return out;
    } catch (err) {
      // Whatever a disturbed attempt failed with, it is not this run's answer.
      if (!again || signal.aborted) throw err;
    } finally {
      unsubscribe();
      signal.removeEventListener('abort', abort);
    }
  }
}
