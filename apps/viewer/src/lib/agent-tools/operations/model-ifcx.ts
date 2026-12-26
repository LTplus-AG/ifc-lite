/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { resolveEnglish as t } from '@/i18n/registry';
import { useViewerStore } from '@/store';
import { modelExportFilename } from '@/lib/export/download';
import { resolveExportVisibility } from '@/store/exportVisibility';
import { hasRetainedShapeOnlyModel } from '@/store/retainedGeometry';
import { hasUnboundedStreamingModel } from '@/store/unboundedStreaming';
import { roomExportPathPrefix } from '@/lib/collab/room-export-paths';
import { buildChangesJson, activeChangesJsonMutations, changedEntityIds } from '@/components/viewer/export-changes-json';
import { listExportModels, resolveExportModel } from '@/components/viewer/export-model-selection';
import { omittedCaptureCount } from '@/lib/export/capture-export';
import { operation, viewerOperation, emptySchema } from './contract';
import { exportCheckpoint, exportMetadata } from './exports-common';
import { exportGuard } from './export-native-runtime';
import { ifcxGeorefEdits, pendingGeoreferencing } from '@/lib/geo/georef-in-file';
import { ifcxScheduleRefusalForModel } from '@/lib/export/model-changes';
import { hasScheduleChangesForModel, pendingScheduleRefusal } from '@/sdk/adapters/export-schedule-splice';
import { normalizeMutationModelId } from '@/sdk/adapters/mutation-view';
import { invalidInput, unavailable } from './refusals';
export const ifcxExportOperations = [
  viewerOperation({ id: 'exports.models', owner: 'exports', description: 'Read the exact native Export dialog model choices, including source-independent/native-metadata models and legacy IDs. Gaussian captures are omitted with an explicit count.',
    effects: ['read'], capability: 'read', implementation: 'native-store', features: ['export.files'], outputSchema: {
      type: 'object', properties: { models_json: { type: 'string' }, omitted_captures: { type: 'integer' } }, required: ['models_json', 'omitted_captures'], additionalProperties: false,
    } }, emptySchema, () => { const s = useViewerStore.getState(); return { models_json: JSON.stringify(listExportModels(s.models, s.dirtyModels, s.ifcDataStore)), omitted_captures: omittedCaptureCount(s.models) }; }),
  operation<{ include_geometry: boolean; apply_mutations: boolean; visible_only: boolean; changes_only: boolean; only_known_properties: boolean }>(exportMetadata('exports.modelIfcx', 'Produce native IFCX with the Export dialog geometry, mutation, visible-only, changes-only and known-property options. Shares its exact instanced-mesh scoped producer and room path mapping. Native empty-pset/property-collision diagnostics remain in diagnostics_json; no download.'), {
    type: 'object', properties: { include_geometry: { type: 'boolean' }, apply_mutations: { type: 'boolean' }, visible_only: { type: 'boolean' }, changes_only: { type: 'boolean' }, only_known_properties: { type: 'boolean' } }, required: ['include_geometry', 'apply_mutations', 'visible_only', 'changes_only', 'only_known_properties'], additionalProperties: false,
  }, async (i, c) => {
    // As exports.modelStep: the export services key a legacy model as '__legacy__', and a visible-only export reads the view.
    const id = normalizeMutationModelId(useViewerStore.getState(), c.model.id);
    // A changes-only file is scoped by the pending changes, not the view.
    const current = exportGuard(c, [id], i.visible_only && !i.changes_only); current();
    const state = useViewerStore.getState(), model = state.models.get(id), view = c.model.mutationView();
    if (model?.gaussianSplat) throw invalidInput('invalid-value', 'Gaussian captures are omitted by native model exporters.');
    if (model?.isUnboundedStreaming || hasUnboundedStreamingModel(state.models)) throw unavailable('Model export is unavailable in read-only unbounded streaming mode.');
    if (i.include_geometry && !i.changes_only && model && hasRetainedShapeOnlyModel(new Map([[model.id, model]]))) throw unavailable('Native retained geometry is incomplete or shape-only for IFCX export.');
    // A changes-only file must not fall back to the full model, nor publish an empty one, when nothing is pending.
    const changedIds = i.changes_only ? changedEntityIds(id, view, useViewerStore) : undefined;
    const georefEdits = state.georefMutations.get(id), georef = pendingGeoreferencing('IFC5', c.model.store, georefEdits, view);
    const scheduleRefused = (i.changes_only || i.apply_mutations)
      ? (pendingScheduleRefusal(id, 'IFC5', c.model.store, { ...state, loadedModelCount: state.models.size }, view)
        ?? ifcxScheduleRefusalForModel(id, state))
      : null;
    if (changedIds?.size === 0 && !georef.written) {
      const reasons = [georef.leftOut && t(georef.leftOut), scheduleRefused && t(scheduleRefused)].filter(Boolean);
      throw unavailable(['This model has no pending changes to export.', ...reasons].join(' '));
    }
    const visibility = resolveExportVisibility(state, id);
    const { exportModelIfcx } = await import('@/lib/export/model-ifcx-export');
    const result = await exportModelIfcx({ modelId: id, dataStore: c.model.store, mutationView: view ?? undefined,
      geometryResult: model ? model.geometryResult : state.geometryResult, idOffset: model?.idOffset ?? 0,
      maxExpressId: model ? model.maxExpressId ?? 0 : undefined, models: state.models,
      options: { includeGeometry: i.changes_only ? false : i.include_geometry, includeProperties: true,
        applyMutations: i.changes_only || i.apply_mutations, georefMutations: ifcxGeorefEdits(c.model.store, georefEdits),
        visibleOnly: i.changes_only || i.visible_only, changesOnly: i.changes_only,
        hiddenEntityIds: !i.changes_only && i.visible_only ? visibility.hiddenLocalIds : undefined,
        isolatedEntityIds: changedIds
          ?? (i.visible_only ? visibility.isolatedLocalIds ?? undefined : undefined),
        onlyKnownProperties: i.only_known_properties, author: 'ifc-lite', stripPathPrefix: roomExportPathPrefix(state, id) },
    });
    current();
    return {
      artifact: await c.artifacts.create({ data: result.content, filename: modelExportFilename(c.model.name, 'ifcx', i.changes_only ? '_changes' : '_export'), mimeType: 'application/json' }),
      diagnostics_json: JSON.stringify({ ...result.stats, schedule_refused: scheduleRefused ? t(scheduleRefused) : null }),
    };
  }),
  viewerOperation<{ target_model_id: string }>(exportMetadata('exports.changesJson', 'Produce the exact native source-independent JSON mutation delta for an explicit Export dialog model ID. Uses its active history/revert/georeference filter, including models without parsed IFC. No download and no source replacement.'), {
    type: 'object', properties: { target_model_id: { type: 'string', minLength: 1, maxLength: 200 } }, required: ['target_model_id'], additionalProperties: false,
  }, async (i, c) => {
    const current = exportCheckpoint(c, [i.target_model_id]); current();
    const state = useViewerStore.getState();
    const model = resolveExportModel(state.models, i.target_model_id, state.ifcDataStore, state.geometryResult);
    if (!model || ('gaussianSplat' in model && model.gaussianSplat)) throw invalidInput('unknown-target', 'Unknown native Export dialog model ID.');
    if (('isUnboundedStreaming' in model && model.isUnboundedStreaming) || hasUnboundedStreamingModel(state.models)) throw unavailable('Model export is unavailable in read-only unbounded streaming mode.');
    const view = state.getMutationView(i.target_model_id);
    const mutations = activeChangesJsonMutations(i.target_model_id, view?.getMutations() ?? [], useViewerStore);
    const scheduleRefused = hasScheduleChangesForModel(i.target_model_id, { ...state, loadedModelCount: state.models.size }, model.ifcDataStore, view)
      ? t('notices.export.scheduleNotInChangesJson') : null;
    const file = buildChangesJson(i.target_model_id, model.name, mutations);
    current();
    return { artifact: await c.artifacts.create({ data: file.content, filename: file.filename, mimeType: file.mime }), diagnostics_json: JSON.stringify({ mutations: mutations.length, schedule_refused: scheduleRefused }) };
  }),
];
