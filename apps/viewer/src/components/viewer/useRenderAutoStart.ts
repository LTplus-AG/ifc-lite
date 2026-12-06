/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useEffect, useReducer, useState, useSyncExternalStore } from 'react';
import { useViewerStore } from '@/store';
import { holdPhotoreal, photorealActive, photorealRequested, requestPhotorealStart, subscribePhotoreal } from '@/lib/photoreal/photoreal-state';

/**
 * Render traces while its panel is shown (#12386).
 *
 * Showing the panel starts it once. Nothing to trace yet (a model still
 * loading, everything hidden) is not a refusal: the start waits quietly and
 * tries again when models, geometry or visibility change. A start that ran
 * or failed for another reason is not repeated, so Stop stays stopped while
 * the panel is open. Leaving the panel, however it closes or moves, stops
 * rendering.
 *
 * Returns `settle`: the panel's own Render/Stop button calls it, so a manual
 * choice always ends the automatic start, even when that choice never
 * reached rendering (a Stop while a manual start was still loading).
 */
export function useRenderAutoStart(available: boolean): () => void {
  const models = useViewerStore((state) => state.models);
  // Instanced-only models carry their geometry here too, with no meshes.
  const geometry = useViewerStore((state) => state.geometryResult);
  const hidden = useViewerStore((state) => state.hiddenEntities);
  const isolated = useViewerStore((state) => state.isolatedEntities);
  // One mutable record per mounted panel: whether its start is settled, the
  // scene it last tried, and a token that retires replies from earlier tries.
  const [start] = useState(() => ({ done: false, scene: null as readonly unknown[] | null, token: 0 }));
  const [retry, bump] = useReducer((n: number) => n + 1, 0);
  const active = useSyncExternalStore(subscribePhotoreal, photorealActive, photorealActive);

  // First: the hold clears the ribbon's "opening" mark before the start below reads it.
  useEffect(() => {
    const release = holdPhotoreal();
    return () => {
      // StrictMode remounts in place with this record.
      start.token++;
      start.done = false;
      start.scene = null;
      release();
    };
  }, [start]);

  useEffect(() => {
    // Rendering while shown, whoever started it, settles this panel's start:
    // after a Stop, a visibility change must not start it again.
    if (active) start.done = true;
    if (start.done || !available || models.size === 0 || photorealRequested()) return;
    const scene = [models, geometry, hidden, isolated] as const;
    if (start.scene?.every((value, i) => value === scene[i])) return;
    start.scene = scene;
    const token = ++start.token;
    void requestPhotorealStart({ quietWhenEmpty: true }).then((outcome) => {
      if (token !== start.token) return;
      if (outcome === 'empty') bump();
      else start.done = true;
    });
  }, [start, active, available, models, geometry, hidden, isolated, retry]);
  return () => { start.done = true; };
}
