/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Compose federated IFCX layers into ONE viewer model. `loadFile`'s IFCX
 * branch calls this for a composed source (`ModelLoadOptions.ifcxOverlays`)
 * and registers the result through the same `finalizeModel` as every other
 * file, so the composition gets a registry id range like any model (#12217).
 * This module parses and publishes the Layers panel's stack; it never adds a
 * model itself.
 */

import { resolve as translate } from '@/i18n/registry';
import type { ParametricScene } from '@ifc-lite/ifcx';
import type { IfcDataStore } from '@ifc-lite/parser';
import { toast } from '../../components/ui/toast.js';
import { layerStackEntry } from '../../lib/layers/stack.js';
import { loadedSources } from '../../lib/param-draft/loaded-source.js';
import { useViewerStore } from '../../store/index.js';
import type { LayerStackEntry } from '../../store/slices/layerStackSlice.js';
import { withIfcxParamEvaluation } from './ifcxParamEvaluation.js';
import { ifcxLoadProgress, ifcxViewerPayload, type ViewerModelPayload } from './viewerModelIngest.js';

/** The data store of an IFCX (IFC5) model; a composition also keeps its layers' bytes. */
export interface IfcxDataStore extends IfcDataStore {
  schemaVersion: 'IFC5';
  productPaths?: ReadonlyMap<string, number>;
  /** The parametric occurrences of the file, for the parameter panel. */
  parametric?: ParametricScene;
  /** Original buffers for re-composition when adding overlays */
  _federatedBuffers?: Array<{ buffer: ArrayBuffer; name: string }>;
}

export interface ComposedIfcxPayload extends ViewerModelPayload {
  /** The layers behind the composition, weakest first (the Layers panel's order). */
  layerStack: LayerStackEntry[];
}

/** Parse `layers` (weakest first, the base layer at 0) as one composed model. */
export async function composeIfcxViewerModel(
  layers: Array<{ buffer: ArrayBuffer; name: string }>,
  onProgress?: (progress: { phase: string; percent: number }) => void,
  isCurrent?: () => boolean,
): Promise<ComposedIfcxPayload> {
  // Own the input before the first await. The caller can replace or reuse
  // its list during progress. buildIfcxDataStore retains the composed buffers.
  const inputs = layers.map(({ buffer, name }) => ({ buffer: buffer.slice(0), name }));
  // Dynamic: keeps the IFCX parser and its imported-geometry kernel out of the eager chunks.
  const { parseFederatedIfcx } = await import('@ifc-lite/ifcx');
  const result = await withIfcxParamEvaluation(
    (param) => parseFederatedIfcx(inputs, { ...param, useMeshOrigins: true, onProgress: ifcxLoadProgress(onProgress) }),
    { isCurrent },
  );
  // A stack may hold only overlays (a single overlay dropped on the Layers
  // panel); it still composes, so empty geometry is not an error here.
  const payload = ifcxViewerPayload(result, inputs[0].buffer, { allowEmptyGeometry: true });
  // getLayers() is strongest-first.
  const composed = result.layerStack.getLayers();
  const layerStack = [...composed].reverse().map((layer) => layerStackEntry(layer));
  loadedSources.set(payload.dataStore, { kind: 'stack', files: layerStack.map(entry => entry.file) });
  return { ...payload, layerStack };
}

/**
 * Publish the Layers panel's stack for the composed model `modelId` (#1717).
 * The parser retains each parsed IfcxFile, so entries reference them without
 * re-parsing.
 */
export function publishIfcxLayerStack(composed: ComposedIfcxPayload, modelId: string): void {
  const state = useViewerStore.getState();
  state.setLayerStack(composed.layerStack, composed.pathToId ?? null, modelId);
  // First composed stack this browser has seen: open the Layers panel
  // once so the feature introduces itself (#1717 exposure). Never
  // repeats — after that the rail icon, badge, and menus carry it.
  const count = composed.layerStack.length;
  if (count >= 2 && typeof window !== 'undefined') {
    const INTRO_KEY = 'ifc-lite:layers:intro-shown';
    try {
      if (!window.localStorage.getItem(INTRO_KEY)) {
        window.localStorage.setItem(INTRO_KEY, '1');
        state.openWorkspacePanel('layers', 'programmatic');
        toast.info(translate('notices.load.layersComposed', { count }));
      }
    } catch {
      /* swallow-ok: private-mode storage failures must never break loading */
    }
  }
}
