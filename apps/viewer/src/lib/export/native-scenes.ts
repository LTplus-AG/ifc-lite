/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { GeometryProcessor } from '@ifc-lite/geometry';
import { exportUsdzFromIfc, normalizeUsdzArchiveResources, type UsdzExportOptions } from '@ifc-lite/export';
import { unwrapIfcZipWithResources } from '@ifc-lite/parser';
import { modelAppearanceAssets } from '../appearance/model-assets.js';
import { useViewerStore } from '@/store';
import { hasRetainedGeometryModel, RETAINED_EXACT_ONLY_REASON } from '@/store/retainedGeometry';
import { hasUnboundedStreamingModel, UNBOUNDED_READ_ONLY_REASON } from '@/store/unboundedStreaming';
import { resolveStepExportSource, type StepExportModel } from '@/components/viewer/step-export-source';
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
  gate(model);
  checkpoint();
  const { bytes, shownWarnings: stepWarnings } = await resolveStepExportSource(model, getMutationView);
  checkpoint();
  const processor = new GeometryProcessor();
  try {
    await processor.init();
    checkpoint();
    await processor.ensureExtras();
    checkpoint();
    const usd = processor.exportUsd(bytes);
    if (!usd) throw new Error(t('geometryExport.shared.geometryEngineUnavailableError'));
    checkpoint();
    return { blob: new Blob([usd as BlobPart], { type: 'text/plain' }), writer: 'usd' as const, stepWarnings, warnings: [] };
  } finally {
    processor.dispose();
  }
}
export async function produceNativeUsdz(model: StepExportModel, options: UsdzExportOptions = {}, getMutationView = useViewerStore.getState().getMutationView, checkpoint = () => {}) {
  gate(model);
  checkpoint();
  const { bytes, shownWarnings: stepWarnings } = await resolveStepExportSource(model, getMutationView);
  checkpoint();
  const retainedExport = modelAppearanceAssets.exportResources(model.id);
  const mergedResources = normalizeUsdzArchiveResources({
    originalResources: retainedExport.resources,
    modelPath: retainedExport.modelPath,
  });
  const archiveWarnings: string[] = [];
  if (mergedResources.size === 0 && /\.ifczip$/i.test(model.sourceFile.name)) {
    const archive = await unwrapIfcZipWithResources(await model.sourceFile.arrayBuffer());
    if (archive.resourcesIncomplete) {
      archiveWarnings.push('Some sibling image resources in the .ifczip archive were omitted because they exceeded archive extraction limits.');
    }
    for (const [k, v] of normalizeUsdzArchiveResources(archive)) mergedResources.set(k, v);
  }
  if (options.resources) {
    for (const [k, v] of options.resources) mergedResources.set(k, v);
  }
  // Select the same writer as exportUsdzFromIfc on the unwrapped, edited STEP.
  // A mesh stage can embed zero images and still omit all property sets.
  const includeTextures = options.includeTextures !== false
    && /\bIFC(?:IMAGE|BLOB|PIXEL)TEXTURE\s*\(/i.test(new TextDecoder('latin1').decode(bytes));
  const result = await usdzEngine.exportFromIfc(bytes, {
    ...options, includeTextures, ...(mergedResources.size > 0 && { resources: mergedResources }),
  });
  checkpoint();
  return {
    writer: includeTextures ? 'mesh' as const : 'usd' as const,
    stepWarnings,
    blob: new Blob([result.bytes as BlobPart], { type: 'model/vnd.usdz+zip' }),
    warnings: translateUsdzWarnings([...archiveWarnings, ...result.warnings]),
  };
}
export async function produceNativeRhino(model: StepExportModel, settings: RhinoExportSettings, getMutationView = useViewerStore.getState().getMutationView, onProgress?: (p: RhinoExportProgress) => void, signal?: AbortSignal, checkpoint = () => {}) {
  gate(model);
  signal?.throwIfAborted();
  checkpoint();
  const { bytes, shownWarnings: stepWarnings } = await resolveStepExportSource(model, getMutationView);
  signal?.throwIfAborted();
  checkpoint();
  const visibility = settings.visibleOnly ? resolveRhinoVisibility(useViewerStore.getState(), model.id) : undefined;
  const result = await exportRhino3dmInWorker({ content: bytes, options: rhinoSceneOptions(settings, visibility), version: settings.version }, onProgress, signal);
  checkpoint();
  return { ...result, stepWarnings };
}
