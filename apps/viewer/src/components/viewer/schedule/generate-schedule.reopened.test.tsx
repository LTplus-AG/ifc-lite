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
import { after, before, beforeEach, it } from 'node:test';
import { act } from 'react';
import { emptyPlacementState, importPlacements } from '@/lib/model-placement/state';
import { acquireScheduleRuntime } from '@/lib/schedule/runtime';
import { useViewerStore } from '@/store';
import { discardInstancedShards } from '@/store/instancedShardQueue';
import { cleanup, render } from '@/test/render.js';
import { firstOpening, installBrowser, MODEL, reopen, restoreBrowser } from '@/test/reopened-model-fixture';
import { subscribeModelRotationSync } from '../useModelRotationSync';
import { canGenerateScheduleFrom, DEFAULT_OPTIONS, generateScheduleFromSpatialHierarchy } from './generate-schedule';
import { useScheduleGeometryContext } from './useScheduleGeometryContext';

before(installBrowser);
after(() => { cleanup(); restoreBrowser(); });
beforeEach(() => {
  discardInstancedShards();
  useViewerStore.setState({
    mutationViews: new Map(),
    animationEnabled: false,
    scheduleData: null,
    scheduleSourceModelId: null,
    overlayLayers: new Map(),
  });
});

function GeometryContextProbe() {
  const models = useViewerStore((s) => s.models);
  const activeModelId = useViewerStore((s) => s.activeModelId);
  const ctx = useScheduleGeometryContext(models, activeModelId);
  const model = models.get(MODEL);
  const canGen = canGenerateScheduleFrom(model?.ifcDataStore, ctx, useViewerStore.getState().getMutationView(MODEL));
  const preview = generateScheduleFromSpatialHierarchy(
    model?.ifcDataStore,
    { ...DEFAULT_OPTIONS, strategy: 'IfcElement', startDate: '2026-01-01T08:00:00', heightTolerance: 3, elementZSubgroup: 'class' },
    ctx,
    useViewerStore.getState().getMutationView(MODEL),
  );
  return (
    <output>
      {JSON.stringify({
        hasCtx: Boolean(ctx),
        canGen,
        empty: preview.empty,
        groupCount: preview.groupCount,
        productCount: preview.productCount,
        products: preview.extraction.tasks.map((t) => [...t.productExpressIds].sort((a, b) => a - b)),
        unavailable: (ctx as { geometryUnavailableReason?: string } | null)?.geometryUnavailableReason ?? null,
      })}
    </output>
  );
}

const turn = (angle: number) => act(() => useViewerStore.setState({
  modelPlacement: importPlacements(emptyPlacementState(), new Map([
    [MODEL, { translation: [0, 0, 0], rotation: { angle, pivot: [0, 0, 0] }, locked: false }],
  ])),
}));

it('#14770 schedule from geometry produces the same tasks after reopening from OPFS, and refuses while turned', async () => {
  await firstOpening();
  const root = render(<GeometryContextProbe />);
  const first = JSON.parse(root.textContent ?? 'null');
  assert.equal(first.hasCtx, true);
  assert.equal(first.canGen, true);
  assert.equal(first.empty, false);
  assert.equal(first.productCount, 3, 'walls 1, 2, 5 from flat meshes');
  assert.deepEqual(first.products, [[1, 2, 5]]);
  cleanup();

  await reopen();
  const stop = subscribeModelRotationSync();
  try {
    const reopenedRoot = render(<GeometryContextProbe />);
    const reopened = JSON.parse(reopenedRoot.textContent ?? 'null');
    assert.deepEqual(reopened, first, 'reopened schedule from geometry matches first opening');

    turn(Math.PI / 2);
    const turned = JSON.parse(reopenedRoot.textContent ?? 'null');
    assert.equal(turned.empty, true, 'turned reopened model refuses height schedule');
    assert.ok(turned.unavailable, 'turned reopened model reports why height schedule is unavailable');

    turn(0);
    const restored = JSON.parse(reopenedRoot.textContent ?? 'null');
    assert.deepEqual(restored, first, 'restored at heading 0');
  } finally {
    stop();
  }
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
