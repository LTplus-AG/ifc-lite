/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { useViewerStore } from '@/store';
import { hasUnboundedStreamingModel, UNBOUNDED_READ_ONLY_REASON } from '@/store/unboundedStreaming';
import { resolveEnglish as t } from '@/i18n/registry';
import { isFeatureEnabled } from '@/lib/features';
import { buildChangedArtifacts, collectExportableModels, exportableChangeCount, georefReviewNotes } from '@/lib/export/changed-artifacts';
import { defaultBuildArtifactsDeps } from '@/lib/export/changed-model-export';
import { zipArtifacts } from '@/lib/export/artifact-bundle';
import { englishWarning } from '@/lib/export/shown-warning';
import { viewerOperation, emptySchema } from './contract';
import { disabled, internal, stale, unavailable } from './refusals';
const artifact = { type: 'object', properties: {
  artifact_id: { type: 'string' }, filename: { type: 'string' }, mime_type: { type: 'string' }, bytes: { type: 'integer', minimum: 0 },
}, required: ['artifact_id', 'filename', 'mime_type', 'bytes'], additionalProperties: false };
export const modelExportOperations = [
  viewerOperation({ id: 'exports.changedModels', owner: 'changes',
    description: 'Produce full native IFC/IFCX files with pending edits for every changed model, using the same exporter and ZIP bundler as Export modified IFC. Retains schedule attribution, portable appearance resources, native skips and format-loss diagnostics. Returns one connection-owned file or ZIP; no browser download or remote publication. Model/federation changes during production refuse the result.',
    features: ['export.files'], effects: ['artifact'], capability: 'commands-and-edits', implementation: 'native-store', policy: { artifact: 'native-export' },
    outputSchema: { type: 'object', properties: {
      artifact, files: { type: 'array', items: { type: 'object', properties: {
        filename: { type: 'string' }, model_id: { type: 'string' }, changes: { type: 'integer' }, skipped_psets: { type: 'integer' }, warnings: { type: 'array', items: { type: 'string' } }, georeferencing_left_out: { type: 'boolean' }, elements_left_out: { type: 'array', items: { type: 'string' } },
      }, required: ['filename', 'model_id', 'changes', 'skipped_psets', 'warnings', 'georeferencing_left_out', 'elements_left_out'], additionalProperties: false } },
      skipped: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, reason: { type: 'string' } }, required: ['name', 'reason'], additionalProperties: false } },
      schedule_spliced: { type: 'boolean' }, schedule_refused: { type: ['string', 'null'] },
    }, required: ['artifact', 'files', 'skipped', 'schedule_spliced', 'schedule_refused'], additionalProperties: false },
  }, emptySchema, async (_, c) => {
    if (!isFeatureEnabled('export.files')) throw disabled('Export is switched off in this viewer.');
    const state = useViewerStore.getState(), revision = state.mutationVersion;
    if (hasUnboundedStreamingModel(state.models)) throw unavailable(t(UNBOUNDED_READ_ONLY_REASON));
    // Schedule import/clear replaces scheduleData without bumping mutationVersion.
    const schedule = [state.scheduleData, state.scheduleIsEdited, state.scheduleSourceModelId] as const;
    const models = [...state.models.entries()];
    const current = () => {
      c.checkpoint?.();
      const now = useViewerStore.getState();
      if (now.mutationVersion !== revision || now.models.size !== models.length
        || models.some(([id, model]) => now.models.get(id) !== model)
        || [now.scheduleData, now.scheduleIsEdited, now.scheduleSourceModelId].some((value, index) => value !== schedule[index])) throw stale('Model/federation changed during export; discard and retry.');
      if (!isFeatureEnabled('export.files')) throw disabled('Export was switched off.');
    };
    const changed = collectExportableModels(state).models;
    if (!changed.some(model => exportableChangeCount(model) > 0)) {
      const notes = [...new Set(changed.flatMap(model => [...georefReviewNotes(model), model.scheduleLeftOut].filter((note): note is NonNullable<typeof note> => note !== null)))];
      throw unavailable(`No models have pending exportable changes.${notes.map(note => ` ${t(note)}`).join('')}`);
    }
    const result = await buildChangedArtifacts(state, defaultBuildArtifactsDeps);
    current();
    const skipped = result.skipped.map(({ name, reason, english = reason, deliberate }) => ({ name, reason: english, deliberate }));
    if (!result.files.length && skipped.every(item => item.deliberate)) throw unavailable([...new Set(skipped.map(item => item.reason))].join(' '));
    if (!result.files.length) throw internal(`Native exporter produced no files: ${skipped.map(item => `${item.name}: ${item.reason}`).join('; ')}`);
    const first = result.files[0];
    const single = result.files.length === 1;
    const data = single ? first.content : await zipArtifacts(result.files);
    current();
    const saved = await c.artifacts.create({ filename: single ? `${first.base}.${first.ext}` : 'ifc-lite-changes.zip',
      mimeType: single ? first.mime : 'application/zip', data });
    return { artifact: saved, files: result.files.map(file => ({ filename: single ? saved.filename : `${file.base}.${file.ext}`, model_id: file.modelId, changes: file.changeCount, skipped_psets: file.skippedCount, warnings: file.warnings.map(englishWarning), georeferencing_left_out: file.georefLeftOut !== null, elements_left_out: [...file.elementNotes] })),
      skipped: skipped.map(({ name, reason }) => ({ name, reason })), schedule_spliced: result.scheduleSpliced, schedule_refused: result.scheduleRefusedEnglish };
  }),
];
