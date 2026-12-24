/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14770: generating a schedule from geometry (`IfcElement` height slices) and
 * hiding untasked elements during 4D playback must match the first opening when
 * a model is reopened from its stored copy (OPFS).
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, it } from 'node:test';
import { act } from 'react';
import type { MeshData } from '@ifc-lite/geometry';
import { createBimContext } from '@ifc-lite/sdk';
import { createMainViewerToolHost } from '@/lib/agent-tools/main-viewer-host';
import { analyticsScheduleGenerateOperations } from '@/lib/agent-tools/operations/analytics-schedule-generate';
import { operationArtifacts } from '@/lib/agent-tools/operations/artifacts';
import type { OperationExecutionContext } from '@/lib/agent-tools/operations/contract';
import { registerLocale, setLocale } from '@/i18n';
import { LocalBackend } from '@/sdk/local-backend';
import { emptyPlacementState, importPlacements } from '@/lib/model-placement/state';
import { acquireScheduleRuntime } from '@/lib/schedule/runtime';
import { getOpfsAnalysisBacking, setOpfsAnalysisBacking } from '@/services/opfs-cache/opfs-analysis-backing';
import { useViewerStore } from '@/store';
import { discardInstancedShards } from '@/store/instancedShardQueue';
import { cleanup, render, settle, waitFor } from '@/test/render.js';
import { editable, firstOpening, installBrowser, MODEL, OCCURRENCES, reopen, restoreBrowser, wall } from '@/test/reopened-model-fixture';
import { subscribeModelRotationSync } from '../useModelRotationSync';
import { DEFAULT_OPTIONS, generateScheduleFromSpatialHierarchy } from './generate-schedule';
import { GanttPanel } from './GanttPanel';
import { GenerateScheduleDialog } from './GenerateScheduleDialog';

before(installBrowser);
afterEach(cleanup);
after(() => { cleanup(); restoreBrowser(); });
beforeEach(() => {
  discardInstancedShards();
  useViewerStore.setState({
    mutationViews: new Map(),
    mutationVersion: 0,
    animationEnabled: false,
    scheduleData: null,
    scheduleSourceModelId: null,
    generateScheduleDialogOpen: false,
    overlayLayers: new Map(),
  });
});

/** Second geometry part for Wall 1 at Y=[6..7] so Wall 1 spans Y=[0..7] (centroid 3.5 m, bin +3..+6 m). */
function wall1UpperPart(): MeshData {
  const base = wall(1, 0, [1, 0, 0, 1]);
  const positions = base.positions.slice();
  for (let i = 1; i < positions.length; i += 3) positions[i] += 6;
  return {
    ...base,
    positions,
    geometryAabb: { min: [0, 6, 0], max: [1, 7, 1] },
  };
}

const turn = (angle: number) => act(() => useViewerStore.setState({
  modelPlacement: importPlacements(emptyPlacementState(), new Map([
    [MODEL, { translation: [0, 0, 0], rotation: { angle, pivot: [0, 0, 0] }, locked: false }],
  ])),
}));

async function generateViaDialog() {
  useViewerStore.setState({ scheduleData: null, scheduleSourceModelId: null });
  render(<GenerateScheduleDialog open onOpenChange={() => {}} />);
  // Pin a deterministic start date so task dates are directly comparable across runs.
  const startInput = document.querySelector<HTMLInputElement>('#gen-start');
  assert.ok(startInput, 'start date input present');
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(startInput, '2026-01-01T08:00');
    startInput.dispatchEvent(new Event('input', { bubbles: true }));
    startInput.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const submit = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (btn) => btn.textContent?.trim() === 'Generate schedule' && !btn.disabled,
  );
  assert.ok(submit, 'Generate schedule submit button enabled');
  act(() => { submit.click(); });
  await waitFor(() => useViewerStore.getState().scheduleData !== null, 'schedule committed from dialog');
  const schedule = useViewerStore.getState().scheduleData!;
  cleanup();
  return schedule;
}

it('#14770 schedule from geometry groups multi-mesh products per element and matches first opening after reopen', async () => {
  await firstOpening(OCCURRENCES, [wall1UpperPart()]);
  const first = await generateViaDialog();
  assert.equal(first.tasks.length, 2, 'bin 0 (+0..+3 m) holds walls 2,5 and bin 1 (+3..+6 m) holds unioned wall 1');
  assert.deepEqual(
    first.tasks.map((task) => task.productExpressIds),
    [[2, 5], [1]],
    'multi-mesh wall 1 is aggregated per element at Y=3.5 m rather than split into two tasks',
  );

  await reopen();
  const reopened = await generateViaDialog();
  assert.deepEqual(reopened.workSchedules, first.workSchedules, 'work schedule metadata and globalId match');
  assert.deepEqual(
    reopened.tasks.map((task) => ({
      globalId: task.globalId,
      name: task.name,
      taskTime: task.taskTime,
      productExpressIds: task.productExpressIds,
      productGlobalIds: task.productGlobalIds,
    })),
    first.tasks.map((task) => ({
      globalId: task.globalId,
      name: task.name,
      taskTime: task.taskTime,
      productExpressIds: task.productExpressIds,
      productGlobalIds: task.productGlobalIds,
    })),
    'task IDs, names, dates, and product assignments match after reopen',
  );
  assert.deepEqual(reopened.sequences, first.sequences, 'task sequences match after reopen');
});

it('#14770 turned geometry-only reopened model surfaces the localized displacement reason at the disabled entry point and dialog', async () => {
  await firstOpening();
  await reopen();
  const stop = subscribeModelRotationSync();
  try {
    const root = render(<GanttPanel />);
    const generateBtn = () => root.querySelector<HTMLButtonElement>('button[aria-label="Generate construction schedule"]');
    assert.ok(generateBtn() && !generateBtn()!.disabled, 'Generate button enabled on reopened geometry-only model');

    turn(Math.PI / 2);
    const btn = generateBtn()!;
    assert.equal(btn.disabled, true, 'Generate button disabled when reopened geometry-only model is turned');
    const describedById = btn.getAttribute('aria-describedby');
    const description = describedById ? document.getElementById(describedById)?.textContent ?? '' : '';
    assert.match(description, /house/i, 'disabled Generate button surfaces the localized displacement reason naming the model');
    assert.doesNotMatch(description, /spatial hierarchy/i, 'does not fall back to the missing-hierarchy tooltip');
    assert.match(root.textContent ?? '', /house/i, 'empty state also explains why Generate is blocked');

    // Switching locale while the model remains turned updates the localized reason.
    registerLocale('de-test', { 'modelLoad.shapesDisplaced': 'Verdreht: {model}' });
    act(() => { setLocale('de-test'); });
    const localizedDesc = describedById ? document.getElementById(describedById)?.textContent ?? '' : '';
    assert.equal(localizedDesc, 'Verdreht: house', 'disabled Generate button updates its reason when locale switches');
    assert.match(root.textContent ?? '', /Verdreht: house/, 'empty state updates its reason when locale switches');

    // Opening the dialog directly (e.g. via command palette) also shows the displacement reason.
    act(() => { useViewerStore.getState().setGenerateScheduleDialogOpen(true); });
    const dialogText = document.body.textContent ?? '';
    assert.match(dialogText, /Verdreht: house/, 'dialog shows localized displacement reason when turned');

    turn(0);
    assert.equal(generateBtn()!.disabled, false, 'Generate button re-enabled when returned to heading 0');
  } finally {
    setLocale('en');
    cleanup();
    stop();
  }
});

it('#14770 GanttPanel and closed dialog defer stored height-row collection and ignore unrelated property edits', async () => {
  await firstOpening();
  await reopen();
  const view = editable();
  const store = useViewerStore.getState().models.get(MODEL)?.ifcDataStore;
  assert.ok(store);
  const backing = getOpfsAnalysisBacking(store);
  assert.ok(backing);
  const rows = [...backing.flatEvidence];
  assert.equal(rows.length, 3, 'fixture has 3 stored flat elements');

  let yieldedCount = 0;
  let maxIndexVisited = -1;
  let completedScans = 0;
  setOpfsAnalysisBacking(store, {
    ...backing,
    flatEvidence: {
      *[Symbol.iterator]() {
        for (let i = 0; i < rows.length; i++) {
          yieldedCount++;
          if (i > maxIndexVisited) maxIndexVisited = i;
          yield rows[i];
        }
        completedScans++;
      },
    },
  });

  render(<GanttPanel />);
  assert.equal(completedScans, 0, 'GanttPanel + closed dialog must not run a full scan of stored height rows');
  assert.equal(maxIndexVisited, 0, 'availability check short-circuits on the first stored element');

  const afterMount = yieldedCount;
  act(() => {
    view.setProperty(1, 'Pset_WallCommon', 'FireRating', 'EI60');
    useViewerStore.setState((s) => ({ mutationVersion: s.mutationVersion + 1 }));
  });
  await settle();
  assert.equal(yieldedCount, afterMount, 'unrelated property edit must not re-scan stored height rows');
  assert.equal(completedScans, 0, 'still no full scan after unrelated property edit');

  // Opening the dialog on a geometry-only model selects Height and collects all 3 stored rows on demand.
  act(() => { useViewerStore.getState().setGenerateScheduleDialogOpen(true); });
  await settle();
  assert.ok(completedScans >= 1 && maxIndexVisited === rows.length - 1, 'opening Height strategy collects the stored rows on demand');
});

it('#14770 4D playback hideUntaskedProducts hides untasked stored flat elements on a reopened model', async () => {
  const runPlayback = () => {
    const state = useViewerStore.getState();
    const model = state.models.get(MODEL);
    assert.ok(model?.ifcDataStore);
    const preview = generateScheduleFromSpatialHierarchy(
      model.ifcDataStore,
      { ...DEFAULT_OPTIONS, strategy: 'IfcElement', startDate: '2026-01-01T08:00:00', heightTolerance: 3, elementZSubgroup: 'none' },
      { meshes: [{ expressId: 1, ifcType: 'IfcWall', positions: new Float32Array([0, 0.5, 0, 1, 0.5, 0, 0, 0.5, 1]), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1] }], idOffset: 0 },
    );
    state.commitGeneratedSchedule(preview.extraction, MODEL);
    useViewerStore.setState({
      animationEnabled: true,
      playbackTime: Date.parse('2026-01-03T08:00:00'),
      animationSettings: { ...useViewerStore.getState().animationSettings, hideUntaskedProducts: true },
    });
    const release = acquireScheduleRuntime();
    try {
      const layer = useViewerStore.getState().overlayLayers.get('animation');
      return [...(layer?.hiddenIds ?? [])].sort((a, b) => a - b);
    } finally {
      release();
    }
  };

  await firstOpening();
  const firstHidden = runPlayback();
  assert.deepEqual(firstHidden, [2, 5], 'walls 2 and 5 are untasked and hidden on first opening');

  await reopen();
  const reopenedHidden = runPlayback();
  assert.deepEqual(reopenedHidden, firstHidden, 'untasked stored flat walls 2 and 5 are also hidden after reopen');
});

it('#14770 schedule.generatePreview skips scanning stored shapes for spatial strategies', async () => {
  await firstOpening();
  await reopen();
  const store = useViewerStore.getState().models.get(MODEL)?.ifcDataStore;
  assert.ok(store);
  const backing = getOpfsAnalysisBacking(store);
  assert.ok(backing);
  const rows = [...backing.flatEvidence];
  let yieldedCount = 0;
  setOpfsAnalysisBacking(store, {
    ...backing,
    flatEvidence: {
      *[Symbol.iterator]() {
        for (const row of rows) {
          yieldedCount++;
          yield row;
        }
      },
    },
  });

  const previewOp = analyticsScheduleGenerateOperations.find((op) => op.id === 'schedule.generatePreview');
  assert.ok(previewOp);
  const host = createMainViewerToolHost(useViewerStore, createBimContext({ backend: new LocalBackend(useViewerStore) }));
  const readyModel = host.models().find((row) => row.id === MODEL);
  assert.ok(readyModel?.store);
  const commit = <T,>(write: () => T): T => write();
  const ctx: OperationExecutionContext = {
    model: { ...readyModel, store: readyModel.store },
    host,
    commit,
    commitAsync: async <T,>(write: () => Promise<T>): Promise<T> => write(),
    ownGeometry: async (work) => work(),
    retain: () => {},
    artifacts: operationArtifacts(host, commit),
    canEdit: () => true,
  };

  await previewOp.execute(
    { settings: { ...DEFAULT_OPTIONS, strategy: 'IfcBuildingStorey', startDate: '2026-01-01T08:00:00' }, work_plan_name: '' },
    ctx,
  );
  assert.equal(yieldedCount, 0, 'spatial strategy must not scan stored flat shapes');

  const heightOut = await previewOp.execute(
    { settings: { ...DEFAULT_OPTIONS, strategy: 'IfcElement', startDate: '2026-01-01T08:00:00' }, work_plan_name: '' },
    ctx,
  );
  const parsed = heightOut as { empty: boolean; products: number };
  assert.equal(parsed.empty, false);
  assert.equal(parsed.products, 3);
  assert.ok(yieldedCount >= rows.length, 'height strategy scans stored flat shapes');
});
