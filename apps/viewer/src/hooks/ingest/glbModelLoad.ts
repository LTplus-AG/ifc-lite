/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The `loadFile` branch for a plain GLB: parse directly to MeshData (no data
 * model, geometry only). A site-context GLB takes `siteContextLoad.ts` first.
 */

import { useViewerStore } from '@/store';
import { captureModelLoaded, snapshotFromGeometry } from '../../utils/loadTelemetry.js';
import type { modelAppearanceAssets } from '../../lib/appearance/model-assets.js';
import { LOAD_COMPLETE } from '../modelLoadCanceller.js';
import { sourceArrayBuffer } from './sourceBuffers.js';
import { prepareGlbViewerModel } from './glbTextureValidation.js';
import type { LoadBranchContext } from './modelFinalize.js';
import { fileOpeningText, loadPhase } from '@/lib/file-opening-text';

export interface GlbModelLoadOptions extends LoadBranchContext {
  buffer: ArrayBuffer | SharedArrayBuffer;
  /** The load's appearance assets, begun before the format was known. */
  appearanceLoad: ReturnType<typeof modelAppearanceAssets.begin> | undefined;
}

export async function loadGlbModel(opts: GlbModelLoadOptions): Promise<void> {
  const {
    buffer, appearanceLoad, modelId, targetKind, fileSizeMB, totalStartTime, wasHidden, trace, isStale,
    showLoadError, settleLoadUi, setProgress, updateModel, setGeometryResult, setIfcDataStore, finalize,
  } = opts;
  setProgress({ ...loadPhase('glb'), percent: 10 });

  try {
    const result = await prepareGlbViewerModel(sourceArrayBuffer(buffer, 'source.arrayBuffer'), appearanceLoad!.decode, () => isStale());
    if (!result) return;
    if (targetKind === 'primary') {
      setGeometryResult(result.geometryResult);
      setIfcDataStore(null);
    }
    // Primary keeps the historical null data store (GLB has no entities);
    // a federated add needs the minimal store so finalizeModel can offset
    // ids + register the model (matches the old addModel GLB path).
    await finalize(
      targetKind === 'federated' ? result.dataStore : null,
      result.geometryResult, result.schemaVersion, { loadPath: 'wasm' },
    );

    if (isStale()) return;
    appearanceLoad?.finish(useViewerStore.getState().models.has(modelId));
    captureModelLoaded({ format: 'glb', file_size_mb: Math.round(fileSizeMB * 100) / 100, load_target: targetKind, load_path: 'wasm', total_elapsed_ms: Math.round(performance.now() - totalStartTime), was_hidden: wasHidden() }, snapshotFromGeometry(fileSizeMB, result.geometryResult), trace);
    settleLoadUi(LOAD_COMPLETE);
    return;
  } catch (err: unknown) {
    if (isStale()) return;
    console.error('[useIfc] GLB parsing failed:', err);
    const message = err instanceof Error ? err.message : String(err);
    updateModel(modelId, { loadState: 'error', loadError: message });
    showLoadError(fileOpeningText('error.parsing', { format: 'GLB', reason: message }), 'glb_parse_failed');
    settleLoadUi();
    return;
  }
}
