/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Single source of truth for "which loaded models have pending changes, and
 * how many". Both the toolbar Export modified IFC… badge and its multi-model export
 * loop read from here, so the count the user sees and the set of files they get
 * can never disagree (issue #1534: the badge + export used to look at only the
 * first federated model).
 *
 * `collectChangedModels` is pure over a store-shaped snapshot so it stays unit
 * testable. Its per-model `changeCount` tracks the store's
 * `getModifiedEntityCount` contribution (property/quantity/attribute edits ->
 * distinct modified entities, +1 for georef edits, generated / edited schedule
 * tasks attributed to a single resolved target model), so
 * `sum(changeCount) === getModifiedEntityCount(state)` for the common states
 * (locked by a unit test). Georef edits deliberately diverge: they count even
 * beside property edits, and not when they change nothing in the file (#14719).
 */

import { resolve as translate } from '@/i18n/registry';
import type { TranslationKey } from '@/i18n';
import type { IfcDataStore, ScheduleExtraction } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { GeometryResult } from '@ifc-lite/geometry';
import type { FederatedModel, SchemaVersion } from '@/store/types';
import type { GeorefMutationData } from '@/store/slices/mutationSlice';
import type { ExportScheduleState } from '@/sdk/adapters/export-schedule-splice';
import { hasScheduleChanges } from '@/sdk/adapters/export-schedule-inject';
import { scheduleRefusal } from '@/sdk/adapters/schedule-refusal';
import { pendingGeoreferencing } from '@/lib/geo/georef-changes';
// Import from the pure helpers module (not the slice) so this stays free of the
// slice's runtime graph — keeps the module and its tests hermetic.
import { countGeneratedTasks } from '@/store/slices/schedule-edit-helpers';
import { sanitizeFilename, stripExtension } from './download.js';
import { mapStepSchema, uniqueArtifactBase } from './artifact-naming.js';
import type { ChangesExportArtifact, IfcxExportInvocation, StepExportInvocation } from './model-changes-artifact.js';
import { roomExportPathPrefix, type RoomExportPathState } from '@/lib/collab/room-export-paths';

export type { ChangesExportArtifact, IfcxExportInvocation, StepExportInvocation } from './model-changes-artifact.js';

/** Synthetic id for the legacy single-model store (no federation map). */
export const LEGACY_MODEL_ID = '__legacy__';

/**
 * The subset of the viewer store `collectChangedModels` /
 * `buildChangedArtifacts` read. Declared structurally (not as the full
 * `ViewerState`) so tests can build a minimal snapshot, and so the real store
 * — whose Maps are mutable — is assignable via `ReadonlyMap`. The room fields
 * (`collabRoomId`, `collabRoomModels`) tell the IFCX route which models are a
 * recipient's room models, whose node paths carry the room slot (#4444).
 */
export interface ChangesExportState extends RoomExportPathState {
  /** Federated models keyed by id. Empty in legacy single-model mode. */
  models: ReadonlyMap<string, FederatedModel>;
  /** Legacy single-model data store (used only when `models` is empty). */
  ifcDataStore: IfcDataStore | null;
  /** Legacy single-model geometry (IFC5 legacy export needs it). */
  geometryResult: GeometryResult | null;
  /** Per-model overlay of pending edits. A model only has a view once edited. */
  mutationViews: ReadonlyMap<string, MutablePropertyView>;
  /** Per-model georeferencing edits. */
  georefMutations: ReadonlyMap<string, GeorefMutationData>;
  /** In-memory schedule (generated tasks / edits) pending export. */
  scheduleData: ScheduleExtraction | null;
  /** True when the parsed schedule has been edited since load. */
  scheduleIsEdited: boolean;
  /** Model the schedule is attributed to (null for untouched / unattributed). */
  scheduleSourceModelId: string | null;
}

/** One loaded model with pending, exportable changes. */
export interface ChangedModelEntry {
  /** Federated model id, or {@link LEGACY_MODEL_ID}. */
  id: string;
  /** Raw model name (may carry a file extension); sanitize at the file layer. */
  name: string;
  schemaVersion: SchemaVersion;
  /** null for native-metadata models — export layer decides exportability. */
  ifcDataStore: IfcDataStore | null;
  /** Distinct modified entities + this model's schedule contribution. */
  changeCount: number;
  /** True only for the one model the global schedule is attributed to. */
  isScheduleTarget: boolean;
  /** The note on georeferencing edits that the model's file does not hold, or not all of (#14804). */
  georefLeftOut: TranslationKey | null;
  georefWritten: boolean; // whether that file holds any of them
}

export interface ChangedModelsResult {
  /** Only models whose `changeCount > 0`, in model insertion order. */
  models: ChangedModelEntry[];
  /** The single model the pending schedule is spliced into (null = none). */
  scheduleTargetModelId: string | null;
}

interface ResolvedModel {
  name: string;
  schemaVersion: SchemaVersion;
  ifcDataStore: IfcDataStore | null;
}

/**
 * Candidate model ids, in a stable order. Legacy and federated are mutually
 * exclusive: the legacy store is only consulted when the federation map is
 * empty, so a populated map with a lingering `ifcDataStore` never emits a
 * phantom legacy entry (mirrors the original ExportChangesButton fallback).
 */
function candidateModelIds(state: ChangesExportState): string[] {
  if (state.models.size > 0) return Array.from(state.models.keys());
  if (state.ifcDataStore) return [LEGACY_MODEL_ID];
  return [];
}

function resolveModel(state: ChangesExportState, id: string): ResolvedModel | null {
  if (id === LEGACY_MODEL_ID) {
    if (!state.ifcDataStore) return null;
    return {
      name: 'model',
      schemaVersion: state.ifcDataStore.schemaVersion as SchemaVersion,
      ifcDataStore: state.ifcDataStore,
    };
  }
  const m = state.models.get(id);
  if (!m) return null;
  return { name: m.name, schemaVersion: m.schemaVersion, ifcDataStore: m.ifcDataStore };
}

/** Number of pending schedule "changes" (matches `getModifiedEntityCount`). */
function scheduleChangeCount(state: ChangesExportState): number {
  const generated = countGeneratedTasks(state.scheduleData);
  if (generated > 0) return generated;
  // An edited-but-not-generated schedule surfaces a single +1 so the badge
  // signals "pending export" without inflating per field (store parity).
  return state.scheduleIsEdited === true ? 1 : 0;
}

/** A model the STEP schedule splice can actually write into. */
function isSpliceCapable(m: ResolvedModel | null): boolean {
  return m != null && m.schemaVersion !== 'IFC5' && m.ifcDataStore != null && m.ifcDataStore.sourceKind !== 'tabular';
}

/**
 * Resolve the one model the pending schedule is spliced into — and ONLY a model
 * that can actually receive the splice. The schedule is spliced into STEP text
 * (`injectScheduleIntoStep`), so the target must be a loaded, non-IFC5 model
 * with a data store. Returning an unspliceable target would count the schedule
 * in the badge yet drop it from every file (a silent, falsely-reported loss).
 *
 *   - no pending schedule -> null (an untouched parsed schedule is not a change)
 *   - attributed source that is a loaded, splice-capable model -> that model
 *   - attributed source that is removed / IFC5 / native -> null (do NOT
 *     misattribute the schedule to an unrelated model; it's neither counted nor
 *     claimed as exported)
 *   - unattributed (null source) without tasks -> null, except in the single-model store
 *   - unattributed (null source) -> the first splice-capable candidate, else null
 *
 * `buildChangedArtifacts` rewrites the passed schedule state's source id to this
 * resolved target so the STEP splice gate (`scheduleSourceModelId === modelId`)
 * matches deterministically regardless of the original attribution.
 */
function resolveScheduleTarget(state: ChangesExportState, candidates: string[]): string | null {
  if (scheduleChangeCount(state) === 0) return null;

  const src = state.scheduleSourceModelId;
  if (src != null) {
    const owner = candidates.includes(src) ? resolveModel(state, src) : null;
    return isSpliceCapable(owner) && hasScheduleChanges(state.scheduleData, state.scheduleIsEdited === true, owner?.ifcDataStore, state.mutationViews.get(src)) ? src : null;
  }
  // An emptied schedule without an owner deletes nothing: the tasks in a model may never have belonged to it.
  if (!state.scheduleData?.tasks.length && (state.models.size > 0
    || !hasScheduleChanges(state.scheduleData, true, state.ifcDataStore, state.mutationViews.get(LEGACY_MODEL_ID)))) return null;

  for (const id of candidates) {
    if (isSpliceCapable(resolveModel(state, id))) return id;
  }
  return null;
}

/**
 * Collect every loaded model with pending, exportable changes plus the resolved
 * schedule target. Pure over {@link ChangesExportState}.
 */
export function collectChangedModels(state: ChangesExportState): ChangedModelsResult {
  const candidates = candidateModelIds(state);
  const scheduleTargetModelId = resolveScheduleTarget(state, candidates);
  const scheduleCount = scheduleChangeCount(state);

  const models: ChangedModelEntry[] = [];
  for (const id of candidates) {
    const m = resolveModel(state, id);
    if (!m) continue; // stale id (model removed) — nothing to export

    const view = state.mutationViews.get(id);
    // Distinct modified entities from the overlay, plus +1 when the model has
    // georeferencing edits, also beside an inspection-only view.
    let changeCount = view?.getModifiedEntityCount() ?? 0;
    const georef = pendingGeoreferencing(m.schemaVersion, m.ifcDataStore, state.georefMutations.get(id), view);
    if (georef.edited) changeCount += 1;

    const isScheduleTarget = id === scheduleTargetModelId;
    if (isScheduleTarget) changeCount += scheduleCount;

    if (changeCount > 0) {
      models.push({
        id,
        name: m.name,
        schemaVersion: m.schemaVersion,
        ifcDataStore: m.ifcDataStore,
        changeCount,
        isScheduleTarget,
        georefLeftOut: georef.leftOut, georefWritten: georef.written,
      });
    }
  }

  return { models, scheduleTargetModelId };
}

/** Total pending changes across all changed models: what the user can lose. */
export function totalChangeCount(result: ChangedModelsResult): number {
  return result.models.reduce((n, m) => n + m.changeCount, 0);
}

/** The pending changes of one model that its exported file holds: the badge number, summed over the models. */
export function exportableChangeCount(entry: ChangedModelEntry): number {
  return entry.changeCount - (entry.georefLeftOut && !entry.georefWritten ? 1 : 0);
}

// ────────────────────────────────────────────────────────────────────────────
// Artifact builder
//
// Turns the changed-model set into per-model export artifacts (one `.ifc` per
// STEP model, one `.ifcx` per IFC5 model). Kept pure by taking the heavy
// exporters as injected `deps` (wired in `changed-model-export.ts`), so this
// module never loads the browser renderer or the store barrel.
// ────────────────────────────────────────────────────────────────────────────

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
  const { models: changed, scheduleTargetModelId } = collectChangedModels(state);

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
    if (entry.georefLeftOut && exportableChangeCount(entry) === 0) {
      skipped.push({ name: entry.name, reason: translate(entry.georefLeftOut), deliberate: true });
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
          maxExpressId: model?.maxExpressId, models: state.models,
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
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : translate('bulkPropertyEditor.unknownError');
      // Another fault of the same model must not hide its refused schedule.
      skipped.push({ name: entry.name, reason: entry.id === scheduleTargetModelId && scheduleRefused ? `${reason} ${scheduleRefused}` : reason });
    }
  }

  return { files, skipped, scheduleTargetModelId, scheduleSpliced, scheduleRefused };
}
