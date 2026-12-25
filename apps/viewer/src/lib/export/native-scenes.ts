/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { GeometryProcessor } from '@ifc-lite/geometry';
import { exportUsdzFromIfc, type UsdzExportOptions } from '@ifc-lite/export';
import { unwrapIfcZipWithResources } from '@ifc-lite/parser';
import { modelAppearanceAssets } from '../appearance/model-assets.js';
import { useViewerStore } from '@/store';
import { hasRetainedGeometryModel, RETAINED_EXACT_ONLY_REASON } from '@/store/retainedGeometry';
import { hasUnboundedStreamingModel, UNBOUNDED_READ_ONLY_REASON } from '@/store/unboundedStreaming';
import { resolveStepExportBytes, type StepExportModel } from '@/components/viewer/step-export-source';
import { resolveRhinoVisibility, rhinoSceneOptions, type RhinoExportSettings } from '@/components/viewer/rhino-export-options';
import { exportRhino3dmInWorker, type RhinoExportProgress } from './rhino-export-client';
import { resolve as t } from '@/i18n/registry';
import { translateUsdzWarnings } from './usdz-export-messages';

/** An object so tests can stand in for the WASM-backed exporter. */
export const usdzEngine = { exportFromIfc: exportUsdzFromIfc };

function gate(model: StepExportModel) {
  const models = useViewerStore.getState().models;
  if (hasUnboundedStreamingModel(models)) throw new Error(t(UNBOUNDED_READ_ONLY_REASON));
  if (hasRetainedGeometryModel(models)) throw new Error(t(RETAINED_EXACT_ONLY_REASON));
  if (!/\.(ifc|ifczip)$/i.test(model.sourceFile.name)) throw new Error('This native exporter requires an IFC STEP source.');
}
export async function produceNativeUsd(model: StepExportModel, getMutationView = useViewerStore.getState().getMutationView, checkpoint = () => {}) {
  gate(model); checkpoint(); const bytes = await resolveStepExportBytes(model, getMutationView); checkpoint();
  const processor = new GeometryProcessor();
  try {
    await processor.init();
    checkpoint();
    await processor.ensureExtras();
    checkpoint();
    const usd = processor.exportUsd(bytes);
    if (!usd) throw new Error(t('geometryExport.shared.geometryEngineUnavailableError'));
    checkpoint();
    return new Blob([usd as BlobPart], { type: 'text/plain' });
  } finally {
    processor.dispose();
  }
}
function normalizeRetainedResources(
  retained: ReadonlyMap<string, Uint8Array>,
  modelPath?: string,
): Map<string, Uint8Array> {
  const normalized = new Map<string, Uint8Array>();
  const modelDir = modelPath ? modelPath.replace(/\\/g, '/').replace(/^\.\//, '').replace(/[^/]*$/, '') : '';
  const entries: Array<{ rawPath: string; clean: string; bytes: Uint8Array }> = [];
  // Pass 1: record raw and normalized archive paths.
  for (const [rawPath, bytes] of retained) {
    const clean = rawPath.replace(/\\/g, '/').replace(/^\.\//, '');
    entries.push({ rawPath, clean, bytes });
    normalized.set(rawPath, bytes);
    normalized.set(clean, bytes);
  }
  // Pass 2: model-relative paths always override root-level paths of the same name.
  if (modelDir) {
    for (const { clean, bytes } of entries) {
      if (clean.startsWith(modelDir)) {
        const rel = clean.slice(modelDir.length);
        if (rel) normalized.set(rel, bytes);
      }
    }
  }
  // Pass 3: lowercase basename fallback only when not already mapped.
  for (const { clean, bytes } of entries) {
    const base = clean.split('/').pop()?.toLowerCase();
    if (base && !normalized.has(base)) normalized.set(base, bytes);
  }
  return normalized;
}

export async function produceNativeUsdz(model: StepExportModel, options: UsdzExportOptions = {}, getMutationView = useViewerStore.getState().getMutationView, checkpoint = () => {}) {
  gate(model); checkpoint(); const bytes = await resolveStepExportBytes(model, getMutationView); checkpoint();
  const retainedExport = modelAppearanceAssets.exportResources(model.id);
  const mergedResources = normalizeRetainedResources(retainedExport.resources, retainedExport.modelPath);
  if (mergedResources.size === 0 && /\.ifczip$/i.test(model.sourceFile.name)) {
    const archive = await unwrapIfcZipWithResources(await model.sourceFile.arrayBuffer());
    for (const [k, v] of archive.resources) mergedResources.set(k, v);
  }
  if (options.resources) {
    for (const [k, v] of options.resources) mergedResources.set(k, v);
  }
  const result = await usdzEngine.exportFromIfc(bytes, mergedResources.size > 0 ? { ...options, resources: mergedResources } : options);
  checkpoint();
  return {
    blob: new Blob([result.bytes as BlobPart], { type: 'model/vnd.usdz+zip' }),
    warnings: translateUsdzWarnings(result.warnings),
  };
}
export async function produceNativeRhino(model: StepExportModel, settings: RhinoExportSettings, getMutationView = useViewerStore.getState().getMutationView, onProgress?: (p: RhinoExportProgress) => void, signal?: AbortSignal, checkpoint = () => {}) {
  gate(model); signal?.throwIfAborted(); checkpoint();
  const bytes = await resolveStepExportBytes(model, getMutationView); signal?.throwIfAborted(); checkpoint();
  const visibility = settings.visibleOnly ? resolveRhinoVisibility(useViewerStore.getState(), model.id) : undefined;
  const result = await exportRhino3dmInWorker({ content: bytes, options: rhinoSceneOptions(settings, visibility), version: settings.version }, onProgress, signal);
  checkpoint(); return result;
}
