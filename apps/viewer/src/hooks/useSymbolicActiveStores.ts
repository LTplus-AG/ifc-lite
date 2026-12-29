/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { getLegacyMutationView } from '@/sdk/adapters/model-compat';
import { useLoadWindowHold } from './loadWindow.js';
import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { MeshData } from '@ifc-lite/geometry';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { InstancePointMap } from '@ifc-lite/renderer/core';
import { displayedTranslation, placementFor } from '@/lib/model-placement/state';
import { overlayAlignmentMap, overlaySourceCoordinateInfo } from '@/lib/model-placement/render-point-transform';
import { ZERO_ROTATION, type ModelRotation } from '@/lib/model-placement/rotation';
import type { Translation } from '@/lib/model-placement/translation';
import { useViewerStore } from '@/store';

export interface SymbolicActiveStore {
  meshes?: readonly MeshData[];
  alignmentMap?: InstancePointMap;
  /** Pre-alignment vertical midpoint for loose/unstoreyed overlays on an aligned model (#15099). */
  fallbackY?: number;
  rotation?: ModelRotation;
  translation: Translation;
  store: IfcDataStore;
  modelId: string;
  idOffset: number;
  mutationView?: MutablePropertyView;
}

/** Read the federation-aware active store set and RTC publication dependencies. */
export function useSymbolicActiveStores(visibleOnly = false): SymbolicActiveStore[] {
  const { models, ifcDataStore, placement, geometryResult, loading, mutationVersion, mutationViews } = useViewerStore(
    useShallow((state) => ({
      models: state.models,
      ifcDataStore: state.ifcDataStore,
      placement: state.modelPlacement,
      geometryResult: state.geometryResult,
      loading: state.loading,
      // Some live hierarchy maps are patched in place when authored entities
      // are added. Their object identity stays stable; mutationVersion is the
      // store signal that must re-run consumers such as symbolic bucket lookup.
      mutationVersion: state.mutationVersion,
      mutationViews: state.mutationViews,
    })),
  );

  // A loading model's IfcGrid / annotation overlays wait for its load to settle
  // (loadWindow.ts): their parse key walks the model's spatial lookups, which
  // inside the load window ran in the drain and finalize that end the load. The
  // cache key stays a content digest (#6421, #9621), so it cannot be made
  // constant-time soundly. A model that had settled keeps its overlays.
  const loadHold = useLoadWindowHold();

  // `loading` is provenance state for the legacy primary path: true means
  // wait for an exact frame; false without one means standalone parsing.
  return useMemo(() => {
    const out: SymbolicActiveStore[] = [];
    if (models.size > 0) {
      for (const [modelId, model] of models) {
        if (!model.ifcDataStore || (visibleOnly && !model.visible) || loadHold.isHeld(modelId)) continue;
        const alignmentMap = overlayAlignmentMap(model);
        const sourceBounds = alignmentMap ? overlaySourceCoordinateInfo(model)?.shiftedBounds : undefined;
        const modelFallbackY = sourceBounds && Number.isFinite(sourceBounds.min.y) && Number.isFinite(sourceBounds.max.y)
          ? (sourceBounds.min.y + sourceBounds.max.y) * 0.5
          : undefined;
        out.push({
          meshes: model.geometryResult?.meshes,
          store: model.ifcDataStore,
          modelId,
          idOffset: model.idOffset ?? 0,
          mutationView: mutationViews.get(modelId),
          alignmentMap,
          ...(modelFallbackY !== undefined ? { fallbackY: modelFallbackY } : {}),
          rotation: placementFor(placement, modelId).rotation,
          translation: displayedTranslation(placement, modelId),
        });
      }
    } else if (ifcDataStore && !loadHold.isHeld('legacy')) {
      out.push({
        meshes: geometryResult?.meshes,
        store: ifcDataStore,
        modelId: 'legacy',
        idOffset: 0,
        mutationView: getLegacyMutationView(mutationViews),
        rotation: ZERO_ROTATION,
        translation: [0, 0, 0],
      });
    }
    return out;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- edits patch the store's hierarchy maps in place and a finished load settles its RTC frame: both must hand consumers a new array
  }, [models, ifcDataStore, placement, geometryResult, loading, loadHold, mutationVersion, mutationViews, visibleOnly]);
}
