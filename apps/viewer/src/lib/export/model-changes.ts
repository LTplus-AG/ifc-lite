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
 *
 * The badge counts from the start of the viewer on, so this module is part of the
 * startup code. The files, and what they leave out, are in `changed-artifacts.ts`.
 */

import type { IfcDataStore, ScheduleExtraction } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { GeometryResult } from '@ifc-lite/geometry';
import type { FederatedModel, SchemaVersion } from '@/store/types';
import type { GeorefMutationData } from '@/store/slices/mutationSlice';
import { hasScheduleChanges, type ScheduleRefusal } from '@/sdk/adapters/schedule-refusal';
import { checkEditsGeoreferencing } from '@/store/slices/mutationRuntimeBridge.entry';
// Import from the pure helpers module (not the slice) so this stays free of the
// slice's runtime graph — keeps the module and its tests hermetic.
import { countGeneratedTasks } from '@/store/slices/schedule-edit-helpers';
import type { RoomExportPathState } from '@/lib/collab/room-export-paths';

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
export function scheduleChangeCount(state: ChangesExportState): number {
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
 * Single-file STEP must append generated tasks to the same model as Export
 * modified IFC (#14804). Resolve only for this export. An edited schedule
 * replaces records, so never infer a new owner for it in a federation.
 */
export function singleStepScheduleSource(state: ChangesExportState): string | null {
  if (state.scheduleSourceModelId !== null || state.models.size <= 1
    || state.scheduleIsEdited || !state.scheduleData?.tasks.length) return state.scheduleSourceModelId;
  return resolveScheduleTarget(state, candidateModelIds(state));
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
    if (checkEditsGeoreferencing(m.schemaVersion, m.ifcDataStore, state.georefMutations.get(id), view)) changeCount += 1;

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
      });
    }
  }

  return { models, scheduleTargetModelId };
}

/** Total pending changes across all changed models: what the user can lose. */
export function totalChangeCount(result: ChangedModelsResult): number {
  return result.models.reduce((n, m) => n + m.changeCount, 0);
}

/** An IFC5 model whose pending schedule changes cannot be written by Export modified IFC (#14804). */
export interface LeftOutIfcxSchedule {
  id: string;
  name: string;
  ifcDataStore: IfcDataStore;
  refusal: ScheduleRefusal;
}

/**
 * Resolve the IFC5 model whose pending schedule changes Export modified IFC
 * cannot write. Mirrors {@link resolveScheduleTarget}'s candidate checks so
 * `__legacy__` is ignored while `models` is populated, and an emptied schedule
 * without an owner only matches the legacy single-model store.
 */
export function ifcxLeftOutSchedule(
  state: ChangesExportState,
  scheduleTargetModelId: string | null,
): LeftOutIfcxSchedule | null {
  if (scheduleTargetModelId !== null || scheduleChangeCount(state) === 0) return null;
  const candidates = candidateModelIds(state);
  const resolveIfc5 = (id: string) => {
    const m = resolveModel(state, id);
    return m?.schemaVersion === 'IFC5' && m.ifcDataStore ? { id, name: m.name, ifcDataStore: m.ifcDataStore } : null;
  };
  const src = state.scheduleSourceModelId;
  if (src !== null) {
    if (!candidates.includes(src)) return null;
    const owner = resolveIfc5(src);
    if (!owner || !hasScheduleChanges(state.scheduleData, state.scheduleIsEdited === true, owner.ifcDataStore, state.mutationViews.get(src))) return null;
    return { ...owner, refusal: 'notices.export.scheduleNotInIfcx' };
  }
  if (!state.scheduleData?.tasks.length) {
    if (state.models.size > 0) return null;
    const legacy = resolveIfc5(LEGACY_MODEL_ID);
    return legacy && hasScheduleChanges(state.scheduleData, true, legacy.ifcDataStore, state.mutationViews.get(LEGACY_MODEL_ID))
      ? { ...legacy, refusal: 'notices.export.scheduleNotInIfcx' }
      : null;
  }
  for (const id of candidates) {
    const owner = resolveIfc5(id);
    if (owner) return { ...owner, refusal: 'notices.export.scheduleNotInIfcx' };
  }
  return null;
}

/**
 * Whether `modelId` is the IFC5 model carrying a left-out schedule for Export
 * dialog and `exports.modelIfcx` (#14804). Uses the same rule as Export
 * modified IFC ({@link ifcxLeftOutSchedule}), including an unowned schedule
 * when only IFC5 models are loaded (first IFC5 model gets the note).
 */
export function ifcxScheduleRefusalForModel(
  modelId: string,
  state: ChangesExportState,
): ScheduleRefusal | null {
  const target = resolveScheduleTarget(state, candidateModelIds(state));
  return ifcxLeftOutSchedule(state, target)?.id === modelId ? 'notices.export.scheduleNotInIfcx' : null;
}

/**
 * Whether Export modified IFC has edits to write or a left-out IFCX schedule to
 * explain (#14804). Used by every entry point (ribbon host, Changes panel,
 * menus, command palette, and the button itself) while numeric counts stay 0
 * when nothing is exportable.
 */
export function hasChangesToReview(changed: ChangedModelsResult, state: ChangesExportState): boolean {
  return totalChangeCount(changed) > 0 || ifcxLeftOutSchedule(state, changed.scheduleTargetModelId) !== null;
}
