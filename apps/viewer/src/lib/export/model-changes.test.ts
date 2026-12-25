/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import type { IfcDataStore, ScheduleExtraction } from '@ifc-lite/parser';
import { MutablePropertyView as RealMutablePropertyView, type MutablePropertyView } from '@ifc-lite/mutations';
import { PropertyValueType } from '@ifc-lite/data';
import type { FederatedModel, SchemaVersion } from '@/store/types';
import type { GeorefMutationData } from '@/store/slices/mutationSlice';
import {
  collectChangedModels,
  totalChangeCount,
  LEGACY_MODEL_ID,
  type ChangesExportState,
} from './model-changes.js';
import { buildChangedArtifacts, collectExportableModels, exportableChangeCount, type BuildArtifactsDeps, type ChangesExportArtifact } from './changed-artifacts.js';

// ── test builders ────────────────────────────────────────────────────────────

/** A mutation view whose only observable behavior is its modified-entity count. */
function mkView(count: number): MutablePropertyView {
  return { getModifiedEntityCount: () => count } as unknown as MutablePropertyView;
}

function mkModel(
  id: string,
  name: string,
  schemaVersion: SchemaVersion = 'IFC4',
  extra: Partial<FederatedModel> = {},
): FederatedModel {
  return {
    id,
    name,
    schemaVersion,
    ifcDataStore: {} as IfcDataStore,
    geometryResult: null,
    idOffset: 0,
    ...extra,
  } as unknown as FederatedModel;
}

function mkSchedule(taskExpressIds: number[]): ScheduleExtraction {
  return { tasks: taskExpressIds.map((expressId) => ({ expressId })) } as unknown as ScheduleExtraction;
}

function mkState(partial: Partial<ChangesExportState>): ChangesExportState {
  return {
    models: new Map(),
    ifcDataStore: null,
    geometryResult: null,
    mutationViews: new Map(),
    georefMutations: new Map(),
    scheduleData: null,
    scheduleIsEdited: false,
    scheduleSourceModelId: null,
    collabRoomId: null,
    collabRoomModels: new Map(),
    ...partial,
  };
}

/**
 * Independent transcription of the store's `getModifiedEntityCount`
 * (mutationSlice.ts). The equivalence test locks `collectChangedModels` to this
 * formula so drift between the badge count and the store's count is CI-caught.
 */
function referenceModifiedEntityCount(state: ChangesExportState): number {
  let count = 0;
  for (const view of state.mutationViews.values()) count += view.getModifiedEntityCount();
  for (const [modelId, gm] of state.georefMutations) {
    const hasGeoref =
      (gm.projectedCRS && Object.keys(gm.projectedCRS).length > 0) ||
      (gm.mapConversion && Object.keys(gm.mapConversion).length > 0);
    if (hasGeoref && !state.mutationViews.has(modelId)) count += 1;
  }
  const tasks = state.scheduleData?.tasks;
  let hasGenerated = false;
  if (tasks) {
    for (const t of tasks) {
      if (!t.expressId || t.expressId <= 0) {
        count++;
        hasGenerated = true;
      }
    }
  }
  if (state.scheduleIsEdited && !hasGenerated) count++;
  return count;
}

// ── collectChangedModels ─────────────────────────────────────────────────────

describe('collectChangedModels', () => {
  it('returns every changed model, not just the first (issue #1534)', () => {
    const models = new Map<string, FederatedModel>([
      ['a', mkModel('a', 'alpha.ifc')],
      ['b', mkModel('b', 'beta.ifc')],
      ['c', mkModel('c', 'gamma.ifc')],
      ['d', mkModel('d', 'delta.ifc')],
    ]);
    const mutationViews = new Map<string, MutablePropertyView>([
      ['a', mkView(1)],
      ['b', mkView(1)],
      ['c', mkView(1)],
      ['d', mkView(1)],
    ]);
    const state = mkState({ models, mutationViews });

    const result = collectChangedModels(state);
    assert.strictEqual(result.models.length, 4);
    assert.strictEqual(totalChangeCount(result), 4);
    assert.deepStrictEqual(result.models.map((m) => m.id), ['a', 'b', 'c', 'd']);
  });

  it('sums per-model counts equal to getModifiedEntityCount (anti-drift lock)', () => {
    const models = new Map<string, FederatedModel>([
      ['a', mkModel('a', 'a.ifc')],
      ['b', mkModel('b', 'b.ifc')],
      ['g', mkModel('g', 'g.ifc')], // georef-only
    ]);
    const mutationViews = new Map<string, MutablePropertyView>([
      ['a', mkView(3)],
      ['b', mkView(2)],
    ]);
    const georefMutations = new Map<string, GeorefMutationData>([
      ['g', { projectedCRS: { Name: 'EPSG:2056' } as GeorefMutationData['projectedCRS'] }],
    ]);
    const state = mkState({
      models,
      mutationViews,
      georefMutations,
      scheduleData: mkSchedule([0, 0, 5]), // 2 generated tasks
      scheduleSourceModelId: 'a',
    });

    const result = collectChangedModels(state);
    assert.strictEqual(totalChangeCount(result), referenceModifiedEntityCount(state));
  });

  it('excludes register-only views (a selection registers a 0-count view)', () => {
    const models = new Map<string, FederatedModel>([
      ['a', mkModel('a', 'a.ifc')],
      ['b', mkModel('b', 'b.ifc')],
    ]);
    const mutationViews = new Map<string, MutablePropertyView>([
      ['a', mkView(2)],
      ['b', mkView(0)], // inspected but never edited
    ]);
    const result = collectChangedModels(mkState({ models, mutationViews }));
    assert.deepStrictEqual(result.models.map((m) => m.id), ['a']);
  });

  it('counts georef edits additively so they are never dropped from export', () => {
    const models = new Map<string, FederatedModel>([
      ['g', mkModel('g', 'g.ifc')],
      ['p', mkModel('p', 'p.ifc')],
      ['v', mkModel('v', 'v.ifc')],
    ]);
    const georefMutations = new Map<string, GeorefMutationData>([
      ['g', { mapConversion: { Eastings: 100 } as GeorefMutationData['mapConversion'] }],
      ['p', { mapConversion: { Eastings: 200 } as GeorefMutationData['mapConversion'] }],
      // 'v' has a zero-count (inspection-only) view AND a georef edit — the
      // georef must still count so the edit is exported (Codex #1538 finding).
      ['v', { projectedCRS: { Name: 'EPSG:2056' } as GeorefMutationData['projectedCRS'] }],
    ]);
    const mutationViews = new Map<string, MutablePropertyView>([
      ['p', mkView(4)], // property edits + georef -> counted additively
      ['v', mkView(0)], // inspected-only view + georef
    ]);
    const result = collectChangedModels(mkState({ models, georefMutations, mutationViews }));

    assert.strictEqual(result.models.find((m) => m.id === 'g')?.changeCount, 1);
    assert.strictEqual(result.models.find((m) => m.id === 'p')?.changeCount, 5);
    assert.strictEqual(result.models.find((m) => m.id === 'v')?.changeCount, 1);
  });

  it('attributes the schedule to the declared source model only', () => {
    const models = new Map<string, FederatedModel>([
      ['a', mkModel('a', 'a.ifc')],
      ['b', mkModel('b', 'b.ifc')],
    ]);
    const mutationViews = new Map<string, MutablePropertyView>([
      ['a', mkView(1)],
      ['b', mkView(1)],
    ]);
    const state = mkState({
      models,
      mutationViews,
      scheduleData: mkSchedule([0, 0, 0]), // 3 generated
      scheduleSourceModelId: 'b',
    });
    const result = collectChangedModels(state);
    assert.strictEqual(result.scheduleTargetModelId, 'b');
    assert.strictEqual(result.models.find((m) => m.id === 'a')?.changeCount, 1);
    assert.strictEqual(result.models.find((m) => m.id === 'b')?.changeCount, 1 + 3);
    assert.strictEqual(result.models.find((m) => m.id === 'b')?.isScheduleTarget, true);
  });

  it('resolves a deterministic schedule target when the source is null', () => {
    const models = new Map<string, FederatedModel>([
      ['x', mkModel('x', 'x.ifcx', 'IFC5')], // not splice-capable
      ['y', mkModel('y', 'y.ifc', 'IFC4')], // first STEP-capable -> target
      ['z', mkModel('z', 'z.ifc', 'IFC4')],
    ]);
    const state = mkState({
      models,
      scheduleData: mkSchedule([0]), // 1 generated task, no source
      scheduleSourceModelId: null,
    });
    const result = collectChangedModels(state);
    assert.strictEqual(result.scheduleTargetModelId, 'y');
    // The target is included even with no property edits.
    assert.strictEqual(result.models.find((m) => m.id === 'y')?.changeCount, 1);
  });

  it('does not attribute the schedule to a loaded IFC5 source (cannot splice IFCX)', () => {
    const models = new Map<string, FederatedModel>([
      ['x', mkModel('x', 'x.ifcx', 'IFC5')],
      ['y', mkModel('y', 'y.ifc', 'IFC4')],
    ]);
    const mutationViews = new Map<string, MutablePropertyView>([['y', mkView(1)]]);
    const state = mkState({
      models,
      mutationViews,
      scheduleData: mkSchedule([0, 0]),
      scheduleSourceModelId: 'x', // IFC5 -> not splice-capable
    });
    const result = collectChangedModels(state);
    // No misattribution to the STEP sibling; schedule is neither counted nor
    // (later) claimed as exported.
    assert.strictEqual(result.scheduleTargetModelId, null);
    assert.strictEqual(result.models.find((m) => m.id === 'y')?.changeCount, 1);
    assert.strictEqual(totalChangeCount(result), 1);
  });

  it('drops schedule attribution when the source model was removed', () => {
    const models = new Map<string, FederatedModel>([['a', mkModel('a', 'a.ifc')]]);
    const mutationViews = new Map<string, MutablePropertyView>([['a', mkView(1)]]);
    const state = mkState({
      models,
      mutationViews,
      scheduleData: mkSchedule([0, 0, 0]),
      scheduleSourceModelId: 'gone', // dangling id (model unloaded)
    });
    const result = collectChangedModels(state);
    assert.strictEqual(result.scheduleTargetModelId, null);
    assert.strictEqual(totalChangeCount(result), 1); // only a's property edit
  });

  it('does not attribute an untouched parsed schedule', () => {
    const models = new Map<string, FederatedModel>([['a', mkModel('a', 'a.ifc')]]);
    const mutationViews = new Map<string, MutablePropertyView>([['a', mkView(1)]]);
    const state = mkState({
      models,
      mutationViews,
      scheduleData: mkSchedule([5, 6, 7]), // all parsed (existing expressIds), not edited
      scheduleIsEdited: false,
      scheduleSourceModelId: null,
    });
    const result = collectChangedModels(state);
    assert.strictEqual(result.scheduleTargetModelId, null);
    assert.strictEqual(totalChangeCount(result), 1);
  });

  it('uses the legacy store only when the federation map is empty', () => {
    const legacyDs = { schemaVersion: 'IFC4' } as IfcDataStore;
    const mutationViews = new Map<string, MutablePropertyView>([[LEGACY_MODEL_ID, mkView(2)]]);

    const legacyState = mkState({ models: new Map(), ifcDataStore: legacyDs, mutationViews });
    const legacyResult = collectChangedModels(legacyState);
    assert.deepStrictEqual(legacyResult.models.map((m) => m.id), [LEGACY_MODEL_ID]);

    // A populated map + a lingering legacy store must NOT emit a phantom entry.
    const models = new Map<string, FederatedModel>([['a', mkModel('a', 'a.ifc')]]);
    const federatedState = mkState({
      models,
      ifcDataStore: legacyDs,
      mutationViews: new Map<string, MutablePropertyView>([['a', mkView(1)]]),
    });
    const federatedResult = collectChangedModels(federatedState);
    assert.deepStrictEqual(federatedResult.models.map((m) => m.id), ['a']);
  });

  it('keeps null-dataStore (native) models in the changed set for the badge', () => {
    const models = new Map<string, FederatedModel>([
      ['n', mkModel('n', 'native.ifc', 'IFC4', { ifcDataStore: null })],
    ]);
    const georefMutations = new Map<string, GeorefMutationData>([
      ['n', { projectedCRS: { Name: 'EPSG:2056' } as GeorefMutationData['projectedCRS'] }],
    ]);
    const result = collectChangedModels(mkState({ models, georefMutations }));
    assert.strictEqual(result.models.length, 1);
    assert.strictEqual(result.models[0].ifcDataStore, null);
    assert.strictEqual(result.models[0].changeCount, 1);
  });
});

// ── badge-vs-dialog agreement (maintainer finding on #1967) ────────────────────
//
// `collectChangedModels`'s per-model `changeCount` (the toolbar badge number,
// via `totalChangeCount`) and `ExportChangesReviewDialog`'s itemized rows (via
// `getEffectiveChanges()`) both ultimately read `MutablePropertyView`. Before
// this fix, a create -> edit -> delete entity left `getModifiedEntityCount()`
// (which `changeCount` uses) reporting 1 while `getEffectiveChanges()`
// (which the dialog itemizes) already reported zero rows for it — a reachable
// trap state: the toolbar badge stays permanently amber with a change that
// will never actually export anything, and the review dialog it opens says
// "No pending changes to export" with Export disabled. These tests use the
// REAL `MutablePropertyView` (not the `mkView` count stub above) because the
// bug is specifically in how the two readers can diverge on the same live
// overlay.
describe('badge-vs-dialog agreement (maintainer finding on #1967)', () => {
  it('a create->edit->delete entity does not leave a phantom entry in the changed-model set', () => {
    const view = new RealMutablePropertyView(null, 'model-1');
    view.setExpressIdWatermark(0);
    const created = view.createEntity('IfcSpace', ['guid', null, 'New Space']);
    view.setAttribute(created.expressId, 'Name', 'Edited Space');
    view.setProperty(created.expressId, 'Pset_X', 'A', 'v', PropertyValueType.Label);
    view.deleteEntity(created.expressId);

    const models = new Map<string, FederatedModel>([['model-1', mkModel('model-1', 'model-1.ifc')]]);
    const mutationViews = new Map<string, MutablePropertyView>([['model-1', view]]);
    const state = mkState({ models, mutationViews });

    const result = collectChangedModels(state);

    // The model must not appear at all — a `changeCount > 0` entry here is
    // exactly what kept the toolbar badge amber for a change with nothing
    // behind it.
    assert.strictEqual(result.models.length, 0);
    assert.strictEqual(totalChangeCount(result), 0);
  });

  it('a real edit alongside a create->edit->delete phantom is counted once, not twice', () => {
    const view = new RealMutablePropertyView(null, 'model-1');
    view.setOnDemandExtractor((entityId) => entityId === 7 ? [{
      name: 'Pset_Base',
      globalId: 'g',
      properties: [{ name: 'Status', type: PropertyValueType.Label, value: 'Original' }],
    }] : []);
    view.setExpressIdWatermark(0);
    view.setProperty(7, 'Pset_Base', 'Status', 'Edited', PropertyValueType.Label);
    const created = view.createEntity('IfcSpace', ['guid', null, 'New Space']);
    view.setProperty(created.expressId, 'Pset_X', 'A', 'v', PropertyValueType.Label);
    view.deleteEntity(created.expressId);

    const models = new Map<string, FederatedModel>([['model-1', mkModel('model-1', 'model-1.ifc')]]);
    const mutationViews = new Map<string, MutablePropertyView>([['model-1', view]]);
    const state = mkState({ models, mutationViews });

    const result = collectChangedModels(state);
    assert.strictEqual(result.models.length, 1);
    // Badge count agrees with the one real, itemizable change — not inflated
    // by the phantom entity.
    assert.strictEqual(result.models[0].changeCount, 1);
    assert.strictEqual(totalChangeCount(result), 1);
    assert.strictEqual(view.getEffectiveChanges().length, 1);
  });
});

// ── buildChangedArtifacts ────────────────────────────────────────────────────

interface StepCall {
  modelId: string;
  hasSchedule: boolean;
  scheduleSourceId: string | null;
}

function fakeDeps(overrides: Partial<BuildArtifactsDeps> = {}): {
  deps: BuildArtifactsDeps;
  stepCalls: StepCall[];
  ifcxCalls: string[];
} {
  const stepCalls: StepCall[] = [];
  const ifcxCalls: string[] = [];
  const deps: BuildArtifactsDeps = {
    resolveStepDataStore: async () => ({}) as IfcDataStore,
    exportStep: async (modelId, _ds, _view, inv): Promise<ChangesExportArtifact> => {
      stepCalls.push({
        modelId,
        hasSchedule: inv.scheduleState != null,
        scheduleSourceId: inv.scheduleState?.scheduleSourceModelId ?? null,
      });
      return { content: `STEP:${modelId}`, ext: 'ifc', mime: 'text/plain', scheduleWritten: inv.scheduleState != null };
    },
    exportIfcx: async (modelId): Promise<ChangesExportArtifact> => {
      ifcxCalls.push(modelId);
      return { content: `IFCX:${modelId}`, ext: 'ifcx', mime: 'application/json' };
    },
    ...overrides,
  };
  return { deps, stepCalls, ifcxCalls };
}

describe('buildChangedArtifacts', () => {
  it('produces one file per changed model', async () => {
    const models = new Map<string, FederatedModel>([
      ['a', mkModel('a', 'alpha.ifc')],
      ['b', mkModel('b', 'beta.ifc')],
    ]);
    const mutationViews = new Map<string, MutablePropertyView>([
      ['a', mkView(1)],
      ['b', mkView(1)],
    ]);
    const { deps } = fakeDeps();
    const { files, skipped } = await buildChangedArtifacts(mkState({ models, mutationViews }), deps);
    assert.strictEqual(files.length, 2);
    assert.strictEqual(skipped.length, 0);
    assert.deepStrictEqual(files.map((f) => `${f.base}.${f.ext}`), ['alpha.ifc', 'beta.ifc']);
  });

  it('splices the schedule into exactly one model', async () => {
    const models = new Map<string, FederatedModel>([
      ['a', mkModel('a', 'a.ifc')],
      ['b', mkModel('b', 'b.ifc')],
      ['c', mkModel('c', 'c.ifc')],
    ]);
    const mutationViews = new Map<string, MutablePropertyView>([
      ['a', mkView(1)],
      ['b', mkView(1)],
      ['c', mkView(1)],
    ]);
    const { deps, stepCalls } = fakeDeps();
    const state = mkState({
      models,
      mutationViews,
      scheduleData: mkSchedule([0, 0]),
      scheduleSourceModelId: 'b',
    });
    const result = await buildChangedArtifacts(state, deps);
    const withSchedule = stepCalls.filter((c) => c.hasSchedule);
    assert.strictEqual(withSchedule.length, 1);
    assert.strictEqual(withSchedule[0].modelId, 'b');
    // The splice gate matches on scheduleSourceModelId === modelId, so the
    // passed state's source must be rewritten to the resolved target id.
    assert.strictEqual(withSchedule[0].scheduleSourceId, 'b');
    assert.strictEqual(result.scheduleSpliced, true);
  });

  it('does not claim the schedule when the exporter left the content unchanged', async () => {
    const { deps } = fakeDeps({ exportStep: async () => ({ content: 'STEP', ext: 'ifc', mime: 'text/plain', scheduleWritten: false }) });
    const state = mkState({ models: new Map([['a', mkModel('a', 'a.ifc')]]), scheduleData: mkSchedule([0]), scheduleSourceModelId: 'a' });
    const result = await buildChangedArtifacts(state, deps);
    assert.deepStrictEqual([result.files.length, result.scheduleSpliced], [1, false]);
  });

  it('rewrites the schedule source to the target when the original source is null', async () => {
    // Unattributed schedule (null source) must still splice into a real target,
    // with the source rewritten so the STEP gate matches (not relying on the
    // legacy null-source fallback).
    const models = new Map<string, FederatedModel>([['only', mkModel('only', 'only.ifc')]]);
    const { deps, stepCalls } = fakeDeps();
    const state = mkState({
      models,
      scheduleData: mkSchedule([0]),
      scheduleSourceModelId: null,
    });
    await buildChangedArtifacts(state, deps);
    const withSchedule = stepCalls.filter((c) => c.hasSchedule);
    assert.strictEqual(withSchedule.length, 1);
    assert.strictEqual(withSchedule[0].modelId, 'only');
    assert.strictEqual(withSchedule[0].scheduleSourceId, 'only');
  });

  it('does not splice the schedule into any model when no target is splice-capable', async () => {
    // IFC5-only session with a pending schedule: nothing can receive the splice,
    // so no STEP file carries it and no file falsely claims it.
    const models = new Map<string, FederatedModel>([['x', mkModel('x', 'x.ifcx', 'IFC5')]]);
    const mutationViews = new Map<string, MutablePropertyView>([['x', mkView(1)]]);
    const { deps, stepCalls, ifcxCalls } = fakeDeps();
    const state = mkState({
      models,
      mutationViews,
      scheduleData: mkSchedule([0, 0]),
      scheduleSourceModelId: 'x',
    });
    const result = await buildChangedArtifacts(state, deps);
    assert.strictEqual(stepCalls.length, 0);
    assert.deepStrictEqual(ifcxCalls, ['x']);
    assert.strictEqual(result.scheduleSpliced, false);
  });

  it('does not splice a schedule into, or STEP-export, a tabular model labelled IFC4', async () => {
    // Its `source` is not STEP whatever the schema label says, so it is neither
    // a schedule target nor handed to the STEP exporter.
    const tabular = { sourceKind: 'tabular' } as IfcDataStore;
    const models = new Map<string, FederatedModel>([['t', mkModel('t', 'model.3dm', 'IFC4', { ifcDataStore: tabular })]]);
    const mutationViews = new Map<string, MutablePropertyView>([['t', mkView(1)]]);
    const state = mkState({ models, mutationViews, scheduleData: mkSchedule([0, 0]), scheduleSourceModelId: 't' });
    assert.strictEqual(collectChangedModels(state).scheduleTargetModelId, null);

    const { deps, stepCalls, ifcxCalls } = fakeDeps({ resolveStepDataStore: async () => tabular });
    const result = await buildChangedArtifacts(state, deps);
    assert.strictEqual(stepCalls.length, 0);
    assert.deepStrictEqual(ifcxCalls, []);
    assert.deepStrictEqual(result.files, []);
    assert.deepStrictEqual(result.skipped, [{ name: 'model.3dm', reason: 'Model has no IFC STEP source to export changes into' }]);
  });

  it('skips a model whose STEP store cannot be resolved', async () => {
    // Unresolvable store (evicted, or never loaded) is a distinct skip from a
    // tabular store: there are no bytes at all, not the wrong kind of bytes.
    const models = new Map<string, FederatedModel>([['m', mkModel('m', 'model.ifc')]]);
    const mutationViews = new Map<string, MutablePropertyView>([['m', mkView(1)]]);
    const { deps, stepCalls, ifcxCalls } = fakeDeps({ resolveStepDataStore: async () => null });
    const result = await buildChangedArtifacts(mkState({ models, mutationViews }), deps);
    assert.strictEqual(stepCalls.length, 0);
    assert.deepStrictEqual(ifcxCalls, []);
    assert.deepStrictEqual(result.files, []);
    assert.deepStrictEqual(result.skipped, [{ name: 'model.ifc', reason: 'Model data is unavailable for export' }]);
  });

  it('dedupes colliding filenames across models', async () => {
    const models = new Map<string, FederatedModel>([
      ['a', mkModel('a', 'model.ifc')],
      ['b', mkModel('b', 'model.ifc')],
    ]);
    const mutationViews = new Map<string, MutablePropertyView>([
      ['a', mkView(1)],
      ['b', mkView(1)],
    ]);
    const { deps } = fakeDeps();
    const { files } = await buildChangedArtifacts(mkState({ models, mutationViews }), deps);
    assert.deepStrictEqual(files.map((f) => `${f.base}.${f.ext}`), ['model.ifc', 'model-2.ifc']);
  });

  it('routes IFC5 models to the IFCX exporter (mixed batch keeps both)', async () => {
    const models = new Map<string, FederatedModel>([
      ['s', mkModel('s', 'step.ifc', 'IFC4')],
      ['x', mkModel('x', 'usd.ifcx', 'IFC5')],
    ]);
    const mutationViews = new Map<string, MutablePropertyView>([
      ['s', mkView(1)],
      ['x', mkView(1)],
    ]);
    const { deps, ifcxCalls } = fakeDeps();
    const { files } = await buildChangedArtifacts(mkState({ models, mutationViews }), deps);
    assert.deepStrictEqual(ifcxCalls, ['x']);
    const exts = files.map((f) => f.ext).sort();
    assert.deepStrictEqual(exts, ['ifc', 'ifcx']);
  });

  it('skips a model that cannot be hydrated and still exports the rest', async () => {
    const models = new Map<string, FederatedModel>([
      ['a', mkModel('a', 'a.ifc')],
      ['b', mkModel('b', 'b.ifc')],
    ]);
    const mutationViews = new Map<string, MutablePropertyView>([
      ['a', mkView(1)],
      ['b', mkView(1)],
    ]);
    const { deps } = fakeDeps({
      resolveStepDataStore: async (id) => (id === 'a' ? null : ({} as IfcDataStore)),
    });
    const { files, skipped } = await buildChangedArtifacts(mkState({ models, mutationViews }), deps);
    assert.strictEqual(files.length, 1);
    assert.strictEqual(files[0].modelId, 'b');
    assert.strictEqual(skipped.length, 1);
    assert.strictEqual(skipped[0].name, 'a.ifc');
  });

  it('continues the batch when one export throws', async () => {
    const models = new Map<string, FederatedModel>([
      ['a', mkModel('a', 'a.ifc')],
      ['b', mkModel('b', 'b.ifc')],
    ]);
    const mutationViews = new Map<string, MutablePropertyView>([
      ['a', mkView(1)],
      ['b', mkView(1)],
    ]);
    const { deps } = fakeDeps({
      exportStep: async (modelId, _ds, _view, _inv): Promise<ChangesExportArtifact> => {
        if (modelId === 'a') throw new Error('boom');
        return { content: `STEP:${modelId}`, ext: 'ifc', mime: 'text/plain' };
      },
    });
    const { files, skipped } = await buildChangedArtifacts(mkState({ models, mutationViews }), deps);
    assert.strictEqual(files.length, 1);
    assert.strictEqual(files[0].modelId, 'b');
    assert.strictEqual(skipped.length, 1);
    assert.strictEqual(skipped[0].reason, 'boom');
  });

  // #4444: a recipient's room model is keyed by `/<slotId>/<GlobalId>`; the
  // one-click "Export changes" route must un-home it the same way the Export
  // dialog does, and leave the owner's own model of the same room alone.
  it('hands the IFCX exporter the room slot prefix for a recipient room model only', async () => {
    const roomId = 'r1';
    const guestId = `room:${roomId}:m1`;
    const models = new Map<string, FederatedModel>([
      [guestId, mkModel(guestId, 'shared.ifcx (2)', 'IFC5')],
      ['own', mkModel('own', 'own.ifcx', 'IFC5')],
    ]);
    const mutationViews = new Map<string, MutablePropertyView>([
      [guestId, mkView(1)],
      ['own', mkView(1)],
    ]);
    const prefixes = new Map<string, string | undefined>();
    const { deps } = fakeDeps({
      exportIfcx: async (modelId, _ds, _view, inv): Promise<ChangesExportArtifact> => {
        prefixes.set(modelId, inv.stripPathPrefix);
        return { content: `IFCX:${modelId}`, ext: 'ifcx', mime: 'application/json' };
      },
    });
    const state = mkState({
      models,
      mutationViews,
      collabRoomId: roomId,
      collabRoomModels: new Map([
        [guestId, { slotId: 'm1', pathPrefix: '/m1' }],
        ['own', { slotId: 'm0', pathPrefix: '/m0' }],
      ]),
    });
    const { files } = await buildChangedArtifacts(state, deps);
    assert.strictEqual(prefixes.get(guestId), '/m1');
    assert.strictEqual(prefixes.get('own'), undefined);
    // The copy suffix survives the extension strip, so the two files differ.
    assert.deepStrictEqual(files.map((f) => `${f.base}.${f.ext}`).sort(), ['own.ifcx', 'shared -2.ifcx']);

    // Off a session the same models export with their own paths untouched.
    prefixes.clear();
    await buildChangedArtifacts(mkState({ models, mutationViews }), deps);
    assert.strictEqual(prefixes.get(guestId), undefined);
  });

  // #5201: an empty pset has no IFCX spelling, so the exporter counts it as
  // skipped; that count must reach the file list the success toast reads,
  // not stop at the exporter.
  it('carries the IFCX exporter\'s skipped count onto the artifact file', async () => {
    const models = new Map<string, FederatedModel>([
      ['x', mkModel('x', 'x.ifcx', 'IFC5')],
      ['s', mkModel('s', 's.ifc')],
    ]);
    const mutationViews = new Map<string, MutablePropertyView>([
      ['x', mkView(1)],
      ['s', mkView(1)],
    ]);
    const { deps } = fakeDeps({
      exportIfcx: async (modelId): Promise<ChangesExportArtifact> => (
        { content: `IFCX:${modelId}`, ext: 'ifcx', mime: 'application/json', skippedCount: 2 }
      ),
    });
    const { files } = await buildChangedArtifacts(mkState({ models, mutationViews }), deps);
    const byModel = new Map(files.map((f) => [f.modelId, f.skippedCount]));
    assert.strictEqual(byModel.get('x'), 2);
    assert.strictEqual(byModel.get('s'), 0);
  });

  it('does not count a cleared MapUnit on an IFCX model stating METRE, while real edits and left-out notes stay counted (#14805)', async () => {
    const ifcxStore = {
      schemaVersion: 'IFC5',
      lengthUnitScale: 1,
      georeferencing: {
        hasGeoreference: true,
        source: 'mapConversion',
        projectedCRS: { id: 0, name: 'EPSG:2056', mapUnit: 'METRE', mapUnitScale: 1 },
        mapConversion: { id: 0, sourceCRS: 0, targetCRS: 0, eastings: 2600000, northings: 1200000, orthogonalHeight: 450, xAxisAbscissa: 1, xAxisOrdinate: 0, scale: 1 },
      },
    } as unknown as IfcDataStore;
    const models = new Map<string, FederatedModel>([
      ['x', mkModel('x', 'x.ifcx', 'IFC5', { ifcDataStore: ifcxStore })],
    ]);

    // 1. Cleared MapUnit alone on an IFCX file stating METRE: no pending change, no exportable file.
    const clearedState = mkState({
      models,
      georefMutations: new Map<string, GeorefMutationData>([['x', { projectedCRS: { mapUnit: '' } }]]),
    });
    assert.strictEqual(totalChangeCount(collectChangedModels(clearedState)), 0);
    assert.deepStrictEqual(collectExportableModels(clearedState).models.map(exportableChangeCount), []);
    const { deps: clearedDeps } = fakeDeps();
    const clearedArtifacts = await buildChangedArtifacts(clearedState, clearedDeps);
    assert.strictEqual(clearedArtifacts.files.length, 0);
    assert.strictEqual(clearedArtifacts.skipped.length, 0);

    // 2. Simultaneous unrelated edit + cleared MapUnit: counted once (the unrelated edit only).
    const withWallState = mkState({
      models,
      mutationViews: new Map<string, MutablePropertyView>([['x', mkView(1)]]),
      georefMutations: new Map<string, GeorefMutationData>([['x', { projectedCRS: { mapUnit: '' } }]]),
    });
    assert.strictEqual(totalChangeCount(collectChangedModels(withWallState)), 1);
    assert.deepStrictEqual(collectExportableModels(withWallState).models.map(exportableChangeCount), [1]);

    // 3. Real unit change (FOOT): counted and exportable.
    const footState = mkState({
      models,
      georefMutations: new Map<string, GeorefMutationData>([['x', { projectedCRS: { mapUnit: 'FOOT' } }]]),
    });
    assert.strictEqual(totalChangeCount(collectChangedModels(footState)), 1);
    const footExportable = collectExportableModels(footState);
    assert.deepStrictEqual(footExportable.models.map(exportableChangeCount), [1]);
    assert.strictEqual(footExportable.models[0].georefLeftOut, null);

    // 4. Genuine left-out warning preserved (unreadable unit CUBIT, and cleared MapUnit + invalid CRS).
    const cubitState = mkState({
      models,
      georefMutations: new Map<string, GeorefMutationData>([['x', { projectedCRS: { mapUnit: 'CUBIT' } }]]),
    });
    const cubitExportable = collectExportableModels(cubitState);
    assert.deepStrictEqual(cubitExportable.models.map(exportableChangeCount), [0]);
    assert.strictEqual(cubitExportable.models[0].georefLeftOut, 'exportDialog.ifcxGeoref.mapUnit');

    const badCrsState = mkState({
      models,
      georefMutations: new Map<string, GeorefMutationData>([['x', { projectedCRS: { mapUnit: '', name: 'LV95' } }]]),
    });
    const badCrsExportable = collectExportableModels(badCrsState);
    assert.deepStrictEqual(badCrsExportable.models.map(exportableChangeCount), [0]);
    assert.strictEqual(badCrsExportable.models[0].georefLeftOut, 'exportDialog.ifcxGeoref.epsgCode');

    // 5. Equivalent-in-metres edit (MILLIMETRE + 1000x coordinates/scale): exportableChangeCount agrees (0) and writes no empty file.
    const equivState = mkState({
      models,
      georefMutations: new Map<string, GeorefMutationData>([['x', {
        projectedCRS: { mapUnit: 'MILLIMETRE' },
        mapConversion: { eastings: 2600000000, northings: 1200000000, orthogonalHeight: 450000, scale: 1000 },
      }]]),
    });
    const equivExportable = collectExportableModels(equivState);
    assert.deepStrictEqual(equivExportable.models.map(exportableChangeCount), [0]);
    assert.strictEqual(equivExportable.models[0].georefLeftOut, null);
    const { deps: equivDeps } = fakeDeps();
    const equivArtifacts = await buildChangedArtifacts(equivState, equivDeps);
    assert.strictEqual(equivArtifacts.files.length, 0);
  });
});
