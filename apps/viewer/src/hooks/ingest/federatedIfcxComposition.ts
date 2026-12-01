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

import type { IfcDataStore } from '@ifc-lite/parser';
import { toast } from '../../components/ui/toast.js';
import { layerStackEntry } from '../../lib/layers/stack.js';
import { useViewerStore } from '../../store/index.js';
import type { LayerStackEntry } from '../../store/slices/layerStackSlice.js';
import { ifcxLoadProgress, ifcxViewerPayload, type ViewerModelPayload } from './viewerModelIngest.js';

/**
 * Extended data store type for IFCX (IFC5) files.
 * IFCX uses schemaVersion 'IFC5' and may include federated composition metadata.
 */
export interface IfcxDataStore extends IfcDataStore {
  schemaVersion: 'IFC5';
  /** Federated layer info for re-composition */
  _federatedLayers?: Array<{ id: string; name: string; enabled: boolean }>;
  /** Original buffers for re-composition when adding overlays */
  _federatedBuffers?: Array<{ buffer: ArrayBuffer; name: string }>;
  /** Composition statistics */
  _compositionStats?: { layersUsed: number; inheritanceResolutions: number; crossLayerReferences: number };
  /** Layer info for display */
  _layerInfo?: Array<{ id: string; name: string; meshCount: number }>;
}

export interface ComposedIfcxPayload extends ViewerModelPayload {
  /** The layers behind the composition, weakest first (the Layers panel's order). */
  layerStack: LayerStackEntry[];
}

/** Parse `layers` (weakest first, the base layer at 0) as one composed model. */
export async function composeIfcxViewerModel(
  layers: Array<{ buffer: ArrayBuffer; name: string }>,
  onProgress?: (progress: { phase: string; percent: number }) => void,
): Promise<ComposedIfcxPayload> {
  // Dynamic: keeps the IFCX parser and its imported-geometry kernel out of the eager chunks.
  const { parseFederatedIfcx } = await import('@ifc-lite/ifcx');
  const result = await parseFederatedIfcx(layers, { onProgress: ifcxLoadProgress(onProgress) });
  // A stack may hold only overlays (a single overlay dropped on the Layers
  // panel); it still composes, so empty geometry is not an error here.
  const payload = ifcxViewerPayload(result, layers[0].buffer, { allowEmptyGeometry: true });
  // getLayers() is strongest-first.
  const composed = result.layerStack.getLayers();
  Object.assign(payload.dataStore, {
    _federatedLayers: composed.map(({ id, name, enabled }) => ({ id, name, enabled })),
    // Retained for re-composition when an overlay is added later.
    _federatedBuffers: layers.map((b) => ({ buffer: b.buffer.slice(0), name: b.name })),
    _compositionStats: result.compositionStats,
  } satisfies Partial<IfcxDataStore>);
  return { ...payload, layerStack: [...composed].reverse().map((layer) => layerStackEntry(layer)) };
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
        toast.info(`Composed ${count} layers - inspect, diff, publish, and merge them in the Layers panel.`);
      }
    } catch {
      /* private-mode storage failures must never break loading */
    }
  }
}
