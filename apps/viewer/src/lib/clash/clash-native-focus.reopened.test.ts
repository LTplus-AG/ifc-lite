/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14770: focusing a clash on a reopened model must still compute contact lines
 * when one or both operands keep their flat mesh in the browser's stored copy
 * (and `clashElementCache` is empty, as after a worker-pool clash run).
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { after, before, beforeEach, it } from 'node:test';
import type { Clash } from '@ifc-lite/clash';
import { emptyPlacementState, importPlacements } from '@/lib/model-placement/state';
import { useViewerStore } from '@/store';
import { discardInstancedShards } from '@/store/instancedShardQueue';
import { waitFor } from '@/test/render.js';
import { disk, firstOpening, installBrowser, MODEL, reopen, restoreBrowser } from '@/test/reopened-model-fixture';
import { clashElementCache } from './element-cache';
import { createClashFocus } from './clash-native-focus';

before(installBrowser);
after(restoreBrowser);
beforeEach(() => {
  discardInstancedShards();
  clashElementCache.current = new Map();
  useViewerStore.setState({
    mutationViews: new Map(),
    clashRawResult: null,
    clashResult: null,
    clashError: null,
    clashErrorKind: null,
    clashSelectedId: null,
    clashContactLines: null,
    clashOverlapBox: null,
    clashSolidStatus: 'none',
    clashSolidMesh: null,
  });
});

/** Wall 1 ([0..1, 0..1, 0..1]) and Wall 2 ([0.5..1.5, 0..1, 0..1]) overlap in flat storage. */
const flatClash: Clash = {
  id: 'clash-flat-1-2',
  rule: 'all',
  status: 'hard',
  severity: 'major',
  a: { model: MODEL, ref: 1, key: `${MODEL}:1`, tag: 'IfcWall' },
  b: { model: MODEL, ref: 2, key: `${MODEL}:2`, tag: 'IfcWall' },
  point: [0.75, 0.5, 0.5],
  bounds: { min: [0.5, 0, 0], max: [1, 1, 1] },
  distance: -0.5,
};

/** Wall 1 (flat [0..1]) and Wall 3 (instanced [0..1], template 0 offset 0) overlap. */
const mixedClash: Clash = {
  id: 'clash-mixed-1-3',
  rule: 'all',
  status: 'hard',
  severity: 'major',
  a: { model: MODEL, ref: 1, key: `${MODEL}:1`, tag: 'IfcWall' },
  b: { model: MODEL, ref: 3, key: `${MODEL}:3:inst:0:0`, tag: 'IfcWall' },
  point: [0.5, 0.5, 0.5],
  bounds: { min: [0, 0, 0], max: [1, 1, 1] },
  distance: -1,
};

const makeFocus = () => createClashFocus({
  installClashIsolation: () => {},
  installClashGhost: () => {},
});

it('#14770 focusing a clash between stored flat elements draws contact lines on a reopened model', async () => {
  await firstOpening();
  const focus = makeFocus();
  assert.equal(focus.focusClash(flatClash), true);
  const firstLines = useViewerStore.getState().clashContactLines;
  assert.ok(firstLines && firstLines.vertices.length >= 6, 'first opening draws contact lines synchronously');
  assert.equal(useViewerStore.getState().clashOverlapBox, null);

  await reopen();
  clashElementCache.current = new Map();
  assert.equal(focus.focusClash(flatClash), true);
  await waitFor(
    () => (useViewerStore.getState().clashContactLines?.vertices.length ?? 0) >= 6,
    'reopened model draws contact lines after reading stored shapes',
  );
  assert.deepEqual(useViewerStore.getState().clashContactLines, firstLines, 'reopened contact lines match first opening');
  assert.equal(useViewerStore.getState().clashOverlapBox, null);
  assert.equal(useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes.length, 0, 'stored shapes are not retained in memory');
});

it('#14770 focusing a clash between a stored flat element and a live instanced occurrence draws contact lines', async () => {
  await firstOpening();
  const focus = makeFocus();
  assert.equal(focus.focusClash(mixedClash), true);
  const firstLines = useViewerStore.getState().clashContactLines;
  assert.ok(firstLines && firstLines.vertices.length >= 6);

  await reopen();
  clashElementCache.current = new Map();
  assert.equal(focus.focusClash(mixedClash), true);
  await waitFor(
    () => (useViewerStore.getState().clashContactLines?.vertices.length ?? 0) >= 6,
    'mixed flat+instanced clash draws contact lines after reopen',
  );
  assert.deepEqual(useViewerStore.getState().clashContactLines, firstLines);
});

it('#14770 clearing or switching clash focus drops an in-flight stored-shape readback', async () => {
  await firstOpening();
  await reopen();
  clashElementCache.current = new Map();
  const focus = makeFocus();
  assert.equal(focus.focusClash(flatClash), true);
  focus.clearHighlight();
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(useViewerStore.getState().clashContactLines, null, 'stale readback must not publish contact lines after clearHighlight');
  assert.equal(useViewerStore.getState().clashSelectedId, null);
});

it('#14770 focusing a clash on a turned or unreadable reopened model keeps the overlap box and reports the refusal', async () => {
  await firstOpening();
  await reopen();
  clashElementCache.current = new Map();
  useViewerStore.setState({
    modelPlacement: importPlacements(emptyPlacementState(), new Map([
      [MODEL, { translation: [0, 0, 0], rotation: { angle: Math.PI / 2, pivot: [0, 0, 0] }, locked: false }],
    ])),
  });
  const focus = makeFocus();
  assert.equal(focus.focusClash(flatClash), true);
  await waitFor(
    () => useViewerStore.getState().clashSolidStatus === 'unavailable' && useViewerStore.getState().clashError !== null,
    'displaced reopened model refuses clash focus',
  );
  assert.equal(useViewerStore.getState().clashContactLines, null);
  assert.ok(useViewerStore.getState().clashOverlapBox, 'keeps overlap box fallback when stored shapes are displaced');
  assert.match(useViewerStore.getState().clashError ?? '', /house/);

  // Unreadable stored copy also refuses cleanly instead of hanging in computing.
  useViewerStore.setState({ modelPlacement: emptyPlacementState(), clashError: null, clashErrorKind: null });
  disk.files.set('cpu.bin', new ArrayBuffer(64));
  await reopen();
  clashElementCache.current = new Map();
  assert.equal(focus.focusClash(flatClash), true);
  await waitFor(
    () => useViewerStore.getState().clashSolidStatus === 'unavailable' && useViewerStore.getState().clashError !== null,
    'unreadable reopened model refuses clash focus',
  );
  assert.equal(useViewerStore.getState().clashContactLines, null);
  assert.match(useViewerStore.getState().clashError ?? '', /house/);
});
