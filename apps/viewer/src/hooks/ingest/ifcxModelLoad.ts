/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The `loadFile` branch for IFCX. IFCX files must be parsed client-side
 * (the server only supports IFC4 STEP). Moved out of `useIfcLoader.ts`
 * (module-size budget).
 */

import { convergeGeometryOntoRtcAnchor } from '@ifc-lite/geometry/rtc-rebase';
import type { LocalLoadFrame } from './localLoadFrame.js';
import { useViewerStore } from '@/store';
import { captureModelLoaded, snapshotFromGeometry } from '../../utils/loadTelemetry.js';
import { classifyLoadError } from '../../lib/load-errors.js';
import { formatLoadError } from '../../lib/load-error-message.js';
import { LOAD_COMPLETE } from '../modelLoadCanceller.js';
import type { ModelLoadOptions } from '../modelLoadOptions.js';
import { sourceArrayBuffer } from './sourceBuffers.js';
import { parseIfcxViewerModel } from './viewerModelIngest.js';
import { composeIfcxViewerModel, publishIfcxLayerStack } from './federatedIfcxComposition.js';
import type { LoadBranchContext } from './modelFinalize.js';
import { fileOpeningText, loadPhase } from '@/lib/file-opening-text';

export interface IfcxModelLoadOptions extends LoadBranchContext {
  buffer: ArrayBuffer | SharedArrayBuffer;
  frame: LocalLoadFrame;
  /** A composed stack whose base is this file (#12217). */
  overlays: ModelLoadOptions['ifcxOverlays'];
  holdLayerStack: ModelLoadOptions['holdLayerStack'];
  /** `mine=…, current=…` for the stale-session log lines. */
  describeSession(): string;
}

export async function loadIfcxModel(opts: IfcxModelLoadOptions): Promise<void> {
  const {
    buffer, file, overlays, holdLayerStack, modelId, targetKind, fileSizeMB, totalStartTime, wasHidden, trace, isStale, isCurrent,
    showLoadError, settleLoadUi, setProgress, updateModel, setGeometryResult, setIfcDataStore, finalize, describeSession,
  } = opts;
  setProgress({ ...loadPhase('ifcx'), percent: 10 });
  try {
    const source = sourceArrayBuffer(buffer, 'source.arrayBuffer');
    // A parse a newer load replaced runs on to its end; its progress must not overwrite the newer load's (#14229).
    const onProgress: typeof setProgress = (progress) => { if (isCurrent()) setProgress(progress); };
    const composed = overlays ? await composeIfcxViewerModel([{ buffer: source, name: file.name }, ...overlays], onProgress, isCurrent) : null;
    const result = composed ?? await parseIfcxViewerModel(source, onProgress, { isCurrent });
    // A removed primary has released its waiters. An add has no row
    // until finalize, so its removal check uses the load token instead.
    if (isStale() || opts.frame.removed()) {
      console.warn(`[useIfc] IFCX finalize ABORTED: stale session (${describeSession()}) — result discarded`);
      return;
    }
    // An earlier load may already own the frame, even before it registers.
    // IFCX can still move here. STEP instances cannot move after meshing.
    if (opts.frame.rtcOffset) convergeGeometryOntoRtcAnchor([result.geometryResult], opts.frame.rtcOffset);
    opts.frame.announceFrame(result.geometryResult.coordinateInfo.wasmRtcOffset);
    if (targetKind === 'primary') {
      setGeometryResult(result.geometryResult);
      setIfcDataStore(result.dataStore);
    }
    await finalize(result.dataStore, result.geometryResult, result.schemaVersion, { loadPath: 'wasm' });
    if (composed && useViewerStore.getState().models.get(modelId)?.ifcDataStore === result.dataStore) { // whenever the model registered
      const publish = () => publishIfcxLayerStack(composed, modelId);
      if (holdLayerStack) holdLayerStack(publish); else publish();
    }
    if (isStale()) return;
    captureModelLoaded({ format: 'ifcx', file_size_mb: Math.round(fileSizeMB * 100) / 100, load_target: targetKind, load_path: 'wasm', total_elapsed_ms: Math.round(performance.now() - totalStartTime), was_hidden: wasHidden() }, snapshotFromGeometry(fileSizeMB, result.geometryResult), trace);
    settleLoadUi(LOAD_COMPLETE);
    return;
  } catch (err: unknown) {
    // Same guard on the error path (#stale-guard sweep): a superseded
    // load's OWN parse failure must not clobber the newer load's model
    // record with an `error` state it never had.
    if (isStale()) {
      console.warn(`[useIfc] IFCX parse failed on an already-stale session (${describeSession()}) — error discarded:`, err);
      return;
    }
    if (err instanceof Error && err.message === 'overlay-only-ifcx') {
      console.warn(`[useIfc] IFCX file "${file.name}" has no geometry - this appears to be an overlay file that adds properties to a base model.`);
      console.warn('[useIfc] To use this file, open its base IFCX file, then add this one to it.');
      showLoadError(fileOpeningText('ifcx.overlayOnly', { name: file.name }), 'ifcx_overlay_only');
      updateModel(modelId, { loadState: 'error', loadError: 'overlay-only-ifcx' });
      settleLoadUi();
      return;
    }
    console.error('[useIfc] IFCX parsing failed:', err);
    const message = err instanceof Error ? err.message : String(err);
    updateModel(modelId, { loadState: 'error', loadError: message });
    const invalid = classifyLoadError(err) === 'invalid_input', reason = invalid ? formatLoadError(err) : message;
    const shown = overlays ? fileOpeningText('ifcx.federatedFailed', { reason }) : invalid ? reason : fileOpeningText('error.parsing', { format: 'IFCX', reason });
    showLoadError(shown, overlays ? 'ifcx_federated_load_failed' : 'ifcx_parse_failed');
    settleLoadUi();
    return;
  }
}
