/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What the changed models of `model-changes.ts` become as files. Loads with an export, and stays out of the startup code
 * (`scripts/check-export-georef-lazy.mjs`).
 */

import type { TranslationKey } from '@/i18n';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { GeometryResult } from '@ifc-lite/geometry';
import type { FederatedModel } from '@/store/types';
import type { GeorefMutationData } from '@/store/slices/mutationSlice';
import type { ExportScheduleState } from '@/sdk/adapters/export-schedule-splice';
import { scheduleRefusal, type ScheduleRefusal } from '@/sdk/adapters/schedule-refusal';
import { CONVERSIONS } from '@/lib/geo/georef-changes';
import { pendingGeoreferencing } from '@/lib/geo/georef-in-file';
import { refusal, refusalFrom, shownRefusal, type Refusal } from '@/lib/refusal';
import type { ExportWarning } from './shown-warning';
import { roomExportPathPrefix } from '@/lib/collab/room-export-paths';
import { sanitizeFilename, stripExtension } from './download.js';
import { mapStepSchema, uniqueArtifactBase } from './artifact-naming.js';
import { collectChangedModels, ifcxLeftOutSchedule, LEGACY_MODEL_ID, scheduleChangeCount, type ChangedModelEntry, type ChangedModelsResult, type ChangesExportState } from './model-changes.js';

export interface ExportableModel extends ChangedModelEntry {
  /** The note on georeferencing edits that the model's file does not hold, or not all of (#14804). */
  georefLeftOut: TranslationKey | null;
  georefWritten: boolean; // whether that file holds any of them
  georefEdited: boolean; // separate georeferencing contribution to changeCount
  /** Source records counted by the view whose only edits IFCX omits. */
  omittedGeorefRecords?: number;
  /** The note on schedule edits that this model's IFCX file does not hold (#14804). */
  scheduleLeftOut: ScheduleRefusal | null;
}

export interface ExportableModelsResult extends ChangedModelsResult { models: ExportableModel[] }

// STEP operation, CRS and text records have no individual representation in IFCX.
// The exporter decides which of them supply the georeferencing it writes (#14804).
const IFCX_GEOREF_RECORDS = new Set([
  ...CONVERSIONS, 'IFCRIGIDOPERATION', 'IFCPROJECTEDCRS', 'IFCGEOGRAPHICCRS', 'IFCWELLKNOWNTEXT',
]);

/** The changed models with what their files make of the georeferencing and schedule edits. */
export function withGeorefNotes(changed: ChangedModelsResult, state: ChangesExportState): ExportableModelsResult {
  const leftOutSchedule = ifcxLeftOutSchedule(state, changed.scheduleTargetModelId);
  const models: ExportableModel[] = changed.models.map((entry) => {
    const view = state.mutationViews.get(entry.id);
    const store = entry.ifcDataStore;
    let hasRawRecordEdits = false;
    let omittedGeorefRecords = 0;
    // @raw-entity-enumeration-ok Read the source STEP class even when the entity table reports Unknown.
    const records = store?.entityIndex?.byId;
    const deferred = store?.deferredEntityIndex;
    if (entry.schemaVersion === 'IFC5' && view && (records || deferred)) {
      // Named and positional overrides share one entity count (#14804).
      for (const id of view.getAttributeOverrideEntityIds()) {
        const record = records?.get(id) ?? deferred?.get(id);
        if (!record || !IFCX_GEOREF_RECORDS.has(record.type.toUpperCase())) continue;
        const changes = view.getEffectiveChanges(id);
        if (!changes.some(change => change.kind === 'attribute')) continue;
        hasRawRecordEdits = true;
        // Keep the entity in the count if it also has another kind of edit.
        if (changes.every(change => change.kind === 'attribute')) omittedGeorefRecords++;
      }
    }
    const { edited, written, leftOut: georefLeftOut } = pendingGeoreferencing(
      entry.schemaVersion, store, state.georefMutations.get(entry.id), view, hasRawRecordEdits,
    );
    return {
      ...entry,
      georefEdited: edited,
      omittedGeorefRecords,
      georefLeftOut,
      georefWritten: written,
      scheduleLeftOut: leftOutSchedule?.id === entry.id ? leftOutSchedule.refusal : null,
    };
  });
  if (leftOutSchedule && !models.some((entry) => entry.id === leftOutSchedule.id)) {
    models.push({
      id: leftOutSchedule.id,
      name: leftOutSchedule.name,
      schemaVersion: 'IFC5',
      ifcDataStore: leftOutSchedule.ifcDataStore,
      changeCount: 0,
      isScheduleTarget: false,
      georefEdited: false,
      georefLeftOut: null,
      georefWritten: false,
      scheduleLeftOut: leftOutSchedule.refusal,
    });
  }
  return { ...changed, models };
}

export const collectExportableModels = (state: ChangesExportState): ExportableModelsResult => withGeorefNotes(collectChangedModels(state), state);

/** The pending changes of one model that its exported file holds: the badge number, summed over the models. */
export function exportableChangeCount(entry: ExportableModel): number {
  return entry.changeCount - (entry.omittedGeorefRecords ?? 0) - (entry.georefEdited && !entry.georefWritten ? 1 : 0);
}

// ────────────────────────────────────────────────────────────────────────────
// Artifact builder
//
// Turns the changed-model set into per-model export artifacts (one `.ifc` per
// STEP model, one `.ifcx` per IFC5 model). Kept pure by taking the heavy
// exporters as injected `deps` (wired in `changed-model-export.ts`), so this
// module never loads the browser renderer or the store barrel.
// ────────────────────────────────────────────────────────────────────────────

/** A produced export payload for one model, before final naming. */
export interface ChangesExportArtifact {
  content: string | Uint8Array;
  ext: 'ifc' | 'ifczip' | 'ifcx';
  mime: string;
  /** Edits the format could not represent and left out, e.g. an empty pset in IFCX (#5201). */
  skippedCount?: number; elementNotes?: readonly string[]; warnings?: readonly ExportWarning[]; // elementNotes: see `ifcxElementNotes` (#14869); warnings: what the exporter could not write, e.g. a value's unit (#14672)
  /** Whether the exporter actually spliced a schedule into this file. */
  scheduleWritten?: boolean;
}

/** STEP export request handed to the injected `exportStep` dep. */
export interface StepExportInvocation {
  schema: 'IFC2X3' | 'IFC4' | 'IFC4X3';
  georefMutations?: GeorefMutationData;
  /** Real schedule state ONLY for the schedule-target model; null otherwise. */
  scheduleState: ExportScheduleState | null;
  description: string;
}

/** IFC5 export request handed to the injected `exportIfcx` dep. */
export interface IfcxExportInvocation {
  geometryResult: GeometryResult | null;
  idOffset: number;
  /**
   * This model's `FederatedModel.maxExpressId`, so `exportIfcx` can scope
   * `withInstancedMeshes` to `{ idOffset, maxExpressId }` rather than every
   * loaded model's instanced occurrences (#2865/#2878 follow-up — GPU
   * instancing stopped being primary-only on 2026-08-06, #2255). `undefined`
   * only for the legacy single-model slot, which is provably the sole model
   * loaded — nothing else to wrongly include.
   */
  maxExpressId?: number; models: ReadonlyMap<string, FederatedModel>; georefMutations?: GeorefMutationData; // models: resolves the renderer index
  /** Room slot prefix a recipient's room model must drop from its node paths (#4444). */
  stripPathPrefix?: string;
}

export interface BuildArtifactsDeps {
  /** Hydrate a model's exportable data store (native models may resolve null). */
  resolveStepDataStore: (modelId: string) => Promise<IfcDataStore | null>;
  exportStep: (
    modelId: string,
    dataStore: IfcDataStore,
    view: MutablePropertyView | undefined,
    invocation: StepExportInvocation,
  ) => Promise<ChangesExportArtifact>;
  exportIfcx: (
    modelId: string,
    dataStore: IfcDataStore,
    view: MutablePropertyView | undefined,
    invocation: IfcxExportInvocation,
  ) => Promise<ChangesExportArtifact>;
}

/** A produced file (base name is deduped so `base.ext` is unique in the set). */
export interface ArtifactFile {
  base: string;
  ext: 'ifc' | 'ifczip' | 'ifcx';
  mime: string;
  content: string | Uint8Array;
  modelId: string;
  changeCount: number;
  /** See {@link ChangesExportArtifact}. */
  skippedCount: number; elementNotes: readonly string[]; warnings: readonly ExportWarning[];
  georefLeftOut: TranslationKey | null;
  scheduleLeftOut: ScheduleRefusal | null;
}

/** `deliberate`: the model has nothing its file can hold. Otherwise its export failed. */
export interface SkippedModel {
  name: string;
  reason: string;
  /** The same reason for scripts and agents, where the user reads another text (#14777). */
  english?: string;
  deliberate?: true;
}

export interface BuildArtifactsResult {
  files: ArtifactFile[];
  skipped: SkippedModel[];
  scheduleTargetModelId: string | null;
  /** True if the pending schedule was actually spliced into a produced STEP file. */
  scheduleSpliced: boolean;
  /** Why the pending schedule was left out, for a reader; null when it was not. */
  scheduleRefused: string | null;
  /** The same for scripts and agents, which read English (#14777). */
  scheduleRefusedEnglish: string | null;
}

/**
 * Build every changed model's export artifact. Sequential (one `await` per
 * model) so peak memory stays bounded and a single failure can't discard its
 * siblings — each model is individually try/caught into `skipped`. The pending
 * schedule's real state reaches only the resolved target model; every other
 * model gets `null`, which makes double-injection structurally impossible.
 */
export async function buildChangedArtifacts(
  state: ChangesExportState,
  deps: BuildArtifactsDeps,
): Promise<BuildArtifactsResult> {
  const { models: changed, scheduleTargetModelId } = collectExportableModels(state);

  const realScheduleState: ExportScheduleState = {
    scheduleData: state.scheduleData ?? null,
    scheduleIsEdited: state.scheduleIsEdited === true,
    scheduleSourceModelId: state.scheduleSourceModelId ?? null,
  };

  const files: ArtifactFile[] = [];
  const skipped: SkippedModel[] = [];
  const usedNames = new Set<string>();
  let scheduleSpliced = false;
  // The shown text is made once: the notice of the export finds it in the reason, also when the language changed since.
  const say = (why: Refusal) => ({ shown: shownRefusal(why), english: why.reason });
  let scheduleRefused: ReturnType<typeof say> | null = null;
  const skip = (name: string, reasons: readonly ReturnType<typeof say>[], deliberate?: true) => {
    const reason = reasons.map((each) => each.shown).join(' '), english = reasons.map((each) => each.english).join(' ');
    skipped.push({ name, reason, ...(english !== reason && { english }), ...(deliberate && { deliberate }) });
  };

  for (const entry of changed) {
    if (exportableChangeCount(entry) === 0) {
      const scheduleNote = entry.scheduleLeftOut ? say(refusal(entry.scheduleLeftOut)) : null;
      if (scheduleNote) scheduleRefused = scheduleNote;
      const notes = [entry.georefLeftOut ? say(refusal(entry.georefLeftOut)) : null, scheduleNote]
        .filter((note): note is NonNullable<typeof note> => note !== null);
      if (notes.length) skip(entry.name, notes, true);
      continue;
    }
    const view = state.mutationViews.get(entry.id);
    // Rewrite the source id to the resolved target so the STEP splice gate
    // (`scheduleSourceModelId === modelId`) matches deterministically — even
    // when the original attribution was null (unattributed) or pointed at a
    // now-removed model. `resolveScheduleTarget` guarantees the target is
    // splice-capable, so this never routes the schedule to an IFC5/native file.
    const scheduleArg = entry.id === scheduleTargetModelId
      ? { ...realScheduleState, scheduleSourceModelId: entry.id }
      : null;

    let changeCount = exportableChangeCount(entry);
    try {
      let artifact: ChangesExportArtifact;

      if (entry.schemaVersion === 'IFC5') {
        if (entry.scheduleLeftOut) scheduleRefused = say(refusal(entry.scheduleLeftOut));
        const model = state.models.get(entry.id);
        const dataStore = model?.ifcDataStore ?? (entry.id === LEGACY_MODEL_ID ? state.ifcDataStore : null);
        if (!dataStore) {
          const noData = say(refusal('notices.export.noIfcData'));
          skip(entry.name, entry.scheduleLeftOut && scheduleRefused ? [noData, scheduleRefused] : [noData]);
          continue;
        }
        const geometryResult = model?.geometryResult ?? (entry.id === LEGACY_MODEL_ID ? state.geometryResult : null);
        artifact = await deps.exportIfcx(entry.id, dataStore, view, {
          geometryResult,
          idOffset: model?.idOffset ?? 0,
          maxExpressId: model?.maxExpressId, models: state.models, georefMutations: state.georefMutations.get(entry.id),
          stripPathPrefix: roomExportPathPrefix(state, entry.id),
        });
      } else {
        const dataStore = await deps.resolveStepDataStore(entry.id);
        // No store means no bytes at all; a tabular store's bytes are not STEP. Neither can take a splice.
        if (!dataStore || dataStore.sourceKind === 'tabular') {
          skip(entry.name, [say(refusal(dataStore ? 'notices.export.noStepSource' : 'anonymizedExport.dialog.modelDataUnavailableError'))]);
          continue;
        }
        const schema = mapStepSchema(entry.schemaVersion);
        const scheduleNote = scheduleArg && scheduleRefusal(schema, dataStore, scheduleArg.scheduleIsEdited, view);
        if (scheduleNote) {
          scheduleRefused = say(refusal(scheduleNote));
          changeCount -= scheduleChangeCount(state);
          if (changeCount === 0) { // the file would be the source file again
            skip(entry.name, [...(entry.georefLeftOut ? [say(refusal(entry.georefLeftOut))] : []), scheduleRefused], true);
            continue;
          }
        }
        artifact = await deps.exportStep(entry.id, dataStore, view, {
          schema,
          georefMutations: state.georefMutations.get(entry.id),
          scheduleState: scheduleArg,
          description: `Exported from IFClite with ${changeCount} modifications`,
        });
        if (artifact.scheduleWritten) scheduleSpliced = true;
      }

      const base = uniqueArtifactBase(
        sanitizeFilename(stripExtension(entry.name), { fallback: 'export' }),
        artifact.ext,
        usedNames,
      );
      files.push({
        base,
        ext: artifact.ext,
        mime: artifact.mime,
        content: artifact.content,
        modelId: entry.id,
        changeCount,
        skippedCount: artifact.skippedCount ?? 0, elementNotes: artifact.elementNotes ?? [], warnings: artifact.warnings ?? [],
        georefLeftOut: entry.georefLeftOut,
        scheduleLeftOut: entry.scheduleLeftOut,
      });
    } catch (err) {
      const why = say(err instanceof Error && err.name === 'AllLayersDisabledError'
        ? refusal('notices.export.allLayersDisabled')
        : (err instanceof Error ? refusalFrom(err) : refusal('bulkPropertyEditor.unknownError')));
      // Another fault of the same model must not hide its refused schedule.
      const withSchedule = entry.id === scheduleTargetModelId || Boolean(entry.scheduleLeftOut);
      skip(entry.name, withSchedule && scheduleRefused ? [why, scheduleRefused] : [why]);
    }
  }

  return {
    files, skipped, scheduleTargetModelId, scheduleSpliced,
    scheduleRefused: scheduleRefused && scheduleRefused.shown,
    scheduleRefusedEnglish: scheduleRefused && scheduleRefused.english,
  };
}
