/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useRef } from 'react';
import type { Renderer } from '@ifc-lite/renderer';
import { Scene } from '../../../../packages/renderer/src/scene.js';
import { useViewerStore } from '@/store';
import { usePlacementMutationDrain } from '@/components/viewer/usePlacementMutationDrain';
import { useLevelDisplayEffect } from '@/hooks/useLevelDisplayEffect';

/**
 * What the viewport mounts to lift the storeys: the offsets, drained into a real scene that moves the meshes in place.
 * With `ready` false the moves are recorded but stay pending, as in a viewport that is not initialized.
 */
export function StoreyLift({ onRenderer, ready = true }: { onRenderer?: (renderer: Renderer) => void; ready?: boolean } = {}): null {
  useLevelDisplayEffect();
  const pending = useViewerStore((s) => s.pendingMeshTranslations);
  const clearPending = useViewerStore((s) => s.clearPendingMeshTranslations);
  const rendererRef = useRef<Renderer | null>(null);
  if (!rendererRef.current) {
    const scene = new Scene();
    for (const model of useViewerStore.getState().models.values()) {
      for (const mesh of model.geometryResult?.meshes ?? []) scene.addMeshData(mesh);
    }
    rendererRef.current = {
      getScene: () => scene, getGPUDevice: () => ({}), getPipeline: () => ({}), clearCaches() {}, requestRender() {},
    } as unknown as Renderer;
    onRenderer?.(rendererRef.current);
  }
  usePlacementMutationDrain({ rendererRef, isInitialized: ready, gpuRecoveryEpoch: 0, kind: 'translations', pending, clearPending });
  return null;
}
