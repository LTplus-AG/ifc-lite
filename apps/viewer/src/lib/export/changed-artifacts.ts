/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What the changed models of `model-changes.ts` become as files. Loads with an export, and stays out of the startup code
 * (`scripts/check-export-georef-lazy.mjs`).
 */

import { resolve as translate } from '@/i18n/registry';
import type { TranslationKey } from '@/i18n';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { GeometryResult } from '@ifc-lite/geometry';
import type { FederatedModel } from '@/store/types';
import type { GeorefMutationData } from '@/store/slices/mutationSlice';
import type { ExportScheduleState } from '@/sdk/adapters/export-schedule-splice';
import { hasScheduleChanges, scheduleRefusal, type ScheduleRefusal } from '@/sdk/adapters/schedule-refusal';
import { pendingGeoreferencing } from '@/lib/geo/georef-in-file';
import { roomExportPathPrefix } from '@/lib/collab/room-export-paths';
import { sanitizeFilename, stripExtension } from './download.js';
import { mapStepSchema, uniqueArtifactBase } from './artifact-naming.js';
import { collectChangedModels, LEGACY_MODEL_ID, scheduleChangeCount, type ChangedModelEntry, type ChangedModelsResult, type ChangesExportState } from './model-changes.js';

export interface ExportableModel extends ChangedModelEntry {
  /** The note on georeferencing edits that the model's file does not hold, or not all of (#14804). */
  georefLeftOut: TranslationKey | null;
  georefWritten: boolean; // whether that file holds any of them
  georefEdited: boolean; // whether `changeCount` includes a georeferencing edit
  /** The note on schedule edits that this model's IFCX file does not hold (#14804). */
  scheduleLeftOut: ScheduleRefusal | null;
}

export interface ExportableModelsResult extends ChangedModelsResult { models: ExportableModel[] }

/** An IFC5 model whose pending schedule changes cannot be written by Export modified IFC (#14804). */
function ifcxLeftOutSchedule(
  state: ChangesExportState,
  scheduleTargetModelId: string | null,
): { id: string; name: string; ifcDataStore: IfcDataStore; refusal: ScheduleRefusal } | null {
  if (scheduleTargetModelId !== null || scheduleChangeCount(state) === 0) return null;
  const resolveIfc5 = (id: string) => {
    if (id === LEGACY_MODEL_ID) {
      return state.ifcDataStore?.schemaVersion === 'IFC5' ? { id, name: 'model', ifcDataStore: state.ifcDataStore } : null;
    }
    const model = state.models.get(id);
    return model?.schemaVersion === 'IFC5' && model.ifcDataStore ? { id, name: model.name, ifcDataStore: model.ifcDataStore } : null;
  };
  const src = state.scheduleSourceModelId;
  if (src !== null) {
    const owner = resolveIfc5(src);
    if (!owner || !hasScheduleChanges(state.scheduleData, state.scheduleIsEdited === true, owner.ifcDataStore, state.mutationViews.get(src))) return null;
    return { ...owner, refusal: 'notices.export.scheduleNotInIfcx' };
  }
  // An emptied schedule without an owner matches only the legacy single-model store (same rule as `resolveScheduleTarget`).
  if (!state.scheduleData?.tasks.length) {
    if (state.models.size > 0) return null;
    const legacy = resolveIfc5(LEGACY_MODEL_ID);
    return legacy && hasScheduleChanges(state.scheduleData, true, legacy.ifcDataStore, state.mutationViews.get(LEGACY_MODEL_ID))
      ? { ...legacy, refusal: 'notices.export.scheduleNotInIfcx' }
      : null;
  }
  const candidates = state.models.size > 0 ? Array.from(state.models.keys()) : state.ifcDataStore ? [LEGACY_MODEL_ID] : [];
  for (const id of candidates) {
    const owner = resolveIfc5(id);
    if (owner) return { ...owner, refusal: 'notices.export.scheduleNotInIfcx' };
  }
  return null;
}

/** The changed models with what their files make of the georeferencing and schedule edits. */
export function withGeorefNotes(changed: ChangedModelsResult, state: ChangesExportState): ExportableModelsResult {
  const leftOutSchedule = ifcxLeftOutSchedule(state, changed.scheduleTargetModelId);
  const models: ExportableModel[] = changed.models.map((entry) => {
    const { edited, leftOut, written } = pendingGeoreferencing(entry.schemaVersion, entry.ifcDataStore, state.georefMutations.get(entry.id), state.mutationViews.get(entry.id));
    return {
      ...entry,
      georefEdited: edited,
      georefLeftOut: leftOut,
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
  return entry.changeCount - (entry.georefEdited && !entry.georefWritten ? 1 : 0);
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
  skippedCount?: number; elementNotes?: readonly string[]; warnings?: readonly string[]; // elementNotes: see `ifcxElementNotes` (#14869); warnings: what the exporter could not write, e.g. a value's unit (#14672)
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
  skippedCount: number; elementNotes: readonly string[]; warnings: readonly string[];
  georefLeftOut: TranslationKey | null;
  scheduleLeftOut: ScheduleRefusal | null;
}

/** `deliberate`: the model has nothing its file can hold. Otherwise its export failed. */
export interface SkippedModel { name: string; reason: string; deliberate?: true }

export interface BuildArtifactsResult {
  files: ArtifactFile[];
  skipped: SkippedModel[];
  scheduleTargetModelId: string | null;
  /** True if the pending schedule was actually spliced into a produced STEP file. */
  scheduleSpliced: boolean;
  /** Why the pending schedule was left out, for a reader; null when it was not. */
  scheduleRefused: string | null;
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
  let scheduleRefused: string | null = null;

  for (const entry of changed) {
    if (exportableChangeCount(entry) === 0) {
      const reasons = [
        entry.georefLeftOut && translate(entry.georefLeftOut),
        entry.scheduleLeftOut && translate(entry.scheduleLeftOut),
      ].filter((reason): reason is string => Boolean(reason));
      if (entry.scheduleLeftOut) scheduleRefused = translate(entry.scheduleLeftOut);
      if (reasons.length) skipped.push({ name: entry.name, reason: reasons.join(' '), deliberate: true });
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
        if (entry.scheduleLeftOut) scheduleRefused = translate(entry.scheduleLeftOut);
        const model = state.models.get(entry.id);
        const dataStore = model?.ifcDataStore ?? (entry.id === LEGACY_MODEL_ID ? state.ifcDataStore : null);
        if (!dataStore) {
          skipped.push({ name: entry.name, reason: translate('notices.export.noIfcData') });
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
          const reason = translate(dataStore ? 'notices.export.noStepSource' : 'anonymizedExport.dialog.modelDataUnavailableError');
          skipped.push({ name: entry.name, reason });
          continue;
        }
        const schema = mapStepSchema(entry.schemaVersion);
        const refusal = scheduleArg && scheduleRefusal(schema, dataStore, scheduleArg.scheduleIsEdited, view);
        if (refusal) {
          scheduleRefused = translate(refusal);
          changeCount -= scheduleChangeCount(state);
          if (changeCount === 0) { // the file would be the source file again
            const reasons = [...(entry.georefLeftOut ? [translate(entry.georefLeftOut)] : []), scheduleRefused];
            skipped.push({ name: entry.name, reason: reasons.join(' '), deliberate: true });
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
      const reason = err instanceof Error ? err.message : translate('bulkPropertyEditor.unknownError');
      // Another fault of the same model must not hide its refused schedule.
      const refusedSchedule = (entry.id === scheduleTargetModelId || entry.scheduleLeftOut) && scheduleRefused ? scheduleRefused : null;
      skipped.push({ name: entry.name, reason: refusedSchedule ? `${reason} ${refusedSchedule}` : reason });
    }
  }

  return { files, skipped, scheduleTargetModelId, scheduleSpliced, scheduleRefused };
}
