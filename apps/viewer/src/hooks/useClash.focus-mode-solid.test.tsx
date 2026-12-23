/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #13864: the clash "On select" mode must survive the overlap solid.
 *
 * `focusClash` applies the chosen mode at once, then computes the true overlap
 * volume. When that volume is solid it used to ghost the whole scene whatever
 * the mode, so Isolate and Highlight ended looking like Ghost. Each mode is
 * checked before the solid arrives (what a clash with no solid overlap keeps)
 * and after it:
 *
 *  - Isolate: only the pair stays visible;
 *  - Highlight: nothing is isolated or ghosted, whoever set it, so the pair is
 *    always visible; elements hidden by hand stay hidden;
 *  - Ghost: the whole scene ghosted, as before;
 *  - in every mode the pair leaves the renderer's selection (selected elements
 *    draw opaque, exempt from any fade), keeps its two clash colours, and only
 *    the pair is see-through, so the solid inside it reads and the two
 *    elements stay recognisable.
 *
 * The solid comes from the real wasm kernel, loaded from disk as
 * `lib/clash/intersection-solid.test.ts` does; the cases skip when it is not built.
 */

import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, useRef } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { initSync } from '@ifc-lite/wasm';
import { IfcParser } from '@ifc-lite/parser';
import type { Clash, ClashRule } from '@ifc-lite/clash';
import type { CoordinateInfo, MeshData } from '@ifc-lite/geometry';
import type { Renderer } from '@ifc-lite/renderer';
import { Scene } from '../../../../packages/renderer/src/scene.js';
import type { Lens } from '@ifc-lite/lens';
import { useViewerStore, type FederatedModel } from '@/store';
import type { ClashFocusMode } from '@/store/slices/clashSlice';
import { focusedClashOrbitPivot } from '@/components/viewer/orbitPivot';
import { viewportRenderOptions } from '@/components/viewer/viewport-render-options';
import type { UseAnimationLoopParams } from '@/components/viewer/useAnimationLoop';
import { applyNativeLensResult, clearLensOutput, evaluateNativeLens } from '@/lib/lens/native-lens';
import { usePlacementMutationDrain } from '@/components/viewer/usePlacementMutationDrain';
import { clashElementCache } from '@/lib/clash/element-cache';
import { lastPublishedClashRun } from '@/lib/clash/host-run-publish';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { setOpfsAnalysisBacking } from '@/services/opfs-cache/opfs-analysis-backing';
import { releaseCpuMeshBuffers } from '@/lib/geometry-cpu-release';
import { useLevelDisplayEffect } from './useLevelDisplayEffect.js';
import { useClash } from './useClash.js';

const wasmPath = join(
  dirname(fileURLToPath(import.meta.url)),
  '..', '..', '..', '..', 'packages', 'wasm', 'pkg', 'ifc-lite_bg.wasm',
);
let wasmReady = false;
function ensureWasm(t: { skip: (msg: string) => void }): boolean {
  if (wasmReady) return true;
  if (!existsSync(wasmPath)) {
    t.skip('wasm bundle not built — run `bash scripts/build-wasm.sh` first');
    return false;
  }
  initSync({ module: readFileSync(wasmPath) });
  wasmReady = true;
  return true;
}

const BODY = [
  "#1=IFCWALL('0aaaTW4LLX4xv5uCqZZG05',$,'Wall A',$,$,$,$,$,.STANDARD.);",
  "#2=IFCWALL('0bbbTW4LLX4xv5uCqZZG05',$,'Wall B',$,$,$,$,$,.STANDARD.);",
  "#3=IFCWALL('0cccTW4LLX4xv5uCqZZG05',$,'Wall C',$,$,$,$,$,.STANDARD.);",
].join('\n');
/** The same walls on the upper of two storeys, at 0 m and 3 m. */
const GROUND = 14;
const STOREY_BODY = [
  BODY,
  "#10=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);",
  "#11=IFCUNITASSIGNMENT((#10));",
  "#12=IFCPROJECT('0pppTW4LLX4xv5uCqZZG05',$,'P',$,$,$,$,$,#11);",
  "#13=IFCBUILDING('0qqqTW4LLX4xv5uCqZZG05',$,'B',$,$,$,$,$,.ELEMENT.,$,$,$);",
  "#14=IFCBUILDINGSTOREY('0rrrTW4LLX4xv5uCqZZG05',$,'Ground',$,$,$,$,$,.ELEMENT.,0.);",
  "#15=IFCBUILDINGSTOREY('0sssTW4LLX4xv5uCqZZG05',$,'Upper',$,$,$,$,$,.ELEMENT.,3.);",
  "#16=IFCRELAGGREGATES('0tttTW4LLX4xv5uCqZZG05',$,$,$,#12,(#13));",
  "#17=IFCRELAGGREGATES('0uuuTW4LLX4xv5uCqZZG05',$,$,$,#13,(#14,#15));",
  "#18=IFCRELCONTAINEDINSPATIALSTRUCTURE('0vvvTW4LLX4xv5uCqZZG05',$,$,$,(#1,#2,#3),#15);",
].join('\n');

function ifc4(body: string): string {
  return ['ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');", "FILE_NAME('','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;', body, 'ENDSEC;', 'END-ISO-10303-21;', ''].join('\n');
}

/** A unit box spanning `[dx, dx + 1]` on x and `[0, 1]` on y and z. */
function boxMesh(expressId: number, dx: number, origin?: [number, number, number]): MeshData {
  const positions = new Float32Array([
    dx, 0, 0, dx + 1, 0, 0, dx + 1, 1, 0, dx, 1, 0,
    dx, 0, 1, dx + 1, 0, 1, dx + 1, 1, 1, dx, 1, 1,
  ]);
  const indices = new Uint32Array([
    0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1,
    1, 5, 6, 1, 6, 2, 2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0,
  ]);
  return { expressId, ifcType: 'IfcWall', positions, normals: new Float32Array(positions.length), indices, color: [0.5, 0.5, 0.5, 1], ...(origin && { origin }) };
}

const ALL_RULE: ClashRule = { id: 'all-clashes', name: 'All elements', a: '*', mode: 'hard' };
/** Wall C, clear of the clashing pair: the rest of the model. */
const WALL_C = 3;

let api: ReturnType<typeof useClash> | null = null;
let root: Root | null = null;
function Probe(): null {
  api = useClash();
  return null;
}

/** What the viewport mounts to lift the storeys: the offsets, drained into a real scene that moves the meshes in place. */
function StoreyLift(): null {
  useLevelDisplayEffect();
  const pending = useViewerStore((s) => s.pendingMeshTranslations);
  const clearPending = useViewerStore((s) => s.clearPendingMeshTranslations);
  const rendererRef = useRef<Renderer | null>(null);
  if (!rendererRef.current) {
    const scene = new Scene();
    for (const model of useViewerStore.getState().models.values()) {
      for (const mesh of model.geometryResult?.meshes ?? []) scene.addMeshData(mesh);
    }
    rendererRef.current = {
      getScene: () => scene, getGPUDevice: () => ({}), getPipeline: () => ({}), clearCaches() {}, requestRender() {},
    } as unknown as Renderer;
  }
  usePlacementMutationDrain({ rendererRef, isInitialized: true, gpuRecoveryEpoch: 0, kind: 'translations', pending, clearPending });
  return null;
}

/** Lowest and highest y of a flat xyz list, to the millimetre. */
function heights(xyz: ArrayLike<number>, y0 = 0): [number, number] {
  let lo = Infinity, hi = -Infinity;
  for (let i = 1; i < xyz.length; i += 3) { lo = Math.min(lo, xyz[i]); hi = Math.max(hi, xyz[i]); }
  return [Math.round((lo + y0) * 1000) / 1000, Math.round((hi + y0) * 1000) / 1000];
}
/** Where the pair is drawn now; both walls are equally high. */
function pairHeights(clash: Clash): [number, number] {
  const [a, b] = pairOf(clash).map((id) => {
    const mesh = useViewerStore.getState().models.get('A')!.geometryResult!.meshes.find((m) => m.expressId === id)!;
    return heights(mesh.positions, mesh.origin?.[1] ?? 0);
  });
  assert.deepEqual(a, b);
  return a;
}

/** Walls A and B overlap by half a metre (a solid overlap); wall C is clear of both. */
async function seed({ body = BODY, origin }: { body?: string; origin?: [number, number, number] } = {}): Promise<Clash> {
  useViewerStore.getState().clearAllModels();
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(ifc4(body)).buffer as ArrayBuffer, { disableWorkerScan: true });
  const offset = useViewerStore.getState().registerModelOffset('A', 99);
  const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 4, y: 1, z: 1 } };
  const coordinateInfo: CoordinateInfo = { originShift: { x: 0, y: 0, z: 0 }, originalBounds: bounds, shiftedBounds: bounds, hasLargeCoordinates: false };
  const meshes = [boxMesh(1, 0, origin), boxMesh(2, 0.5, origin), boxMesh(WALL_C, 3, origin)];
  const model = {
    id: 'A', name: 'A.ifc', ifcDataStore: store,
    geometryResult: { meshes, totalTriangles: 12 * meshes.length, totalVertices: 8 * meshes.length, coordinateInfo },
    visible: true, collapsed: false, schemaVersion: 'IFC4', loadedAt: 0, fileSize: 0, idOffset: offset, maxExpressId: 99,
  } as FederatedModel;
  useViewerStore.setState({
    models: new Map([['A', model]]), activeModelId: 'A', clashResult: null, clashRawResult: null,
    clashSelectedId: null, isolatedEntities: null, ghostExceptEntities: null, hiddenEntities: new Set<number>(),
    lensAppliedColors: null, pendingColorUpdates: null,
    selectedStoreys: new Set<number>(), levelDisplayMode: 'stacked', classFilter: null,
  });
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root!.render(<Probe />); });
  await act(async () => { await api!.run([ALL_RULE]); });
  const clash = useViewerStore.getState().clashResult?.clashes.find((c) => new Set([c.a.ref, c.b.ref]).size === 2);
  assert.ok(clash, 'setup: walls A and B clash');
  return clash!;
}

afterEach(async () => {
  const current = root;
  root = null;
  if (current) await act(async () => current.unmount());
  useViewerStore.getState().clearAllModels();
  useViewerStore.setState({
    lensAppliedColors: null, pendingColorUpdates: null, savedLenses: [], activeLensId: null,
    selectedStoreys: new Set<number>(), levelDisplayMode: 'stacked', classFilter: null,
    appliedStoreyOffsets: new Map(), appliedEntityLevelOffsets: new Map(), pendingMeshTranslations: null, cameraCallbacks: {},
  });
});

const LENS_GREEN: [number, number, number, number] = [0, 0.8, 0.2, 1];
/** A lens that colours every wall. */
function applyLens(): void {
  const lens = new Map([1, 2, WALL_C].map((id) => [id, LENS_GREEN] as const));
  useViewerStore.setState({ lensAppliedColors: lens, pendingColorUpdates: lens });
}

const WALL_LENS: Lens = {
  id: 'walls', name: 'Walls', rules: [{
    id: 'walls', name: 'Walls', enabled: true, action: 'colorize', color: '#00CC33',
    groups: [{ combinator: 'AND', rules: [{ kind: 'ifcType', op: 'in', values: ['IfcWall'] }] }],
  }],
};
/** The same through the real lens evaluation, which also runs again on every edit. */
async function applyWallLens(): Promise<void> {
  useViewerStore.setState({ savedLenses: [WALL_LENS], activeLensId: WALL_LENS.id });
  assert.equal(applyNativeLensResult(WALL_LENS, await evaluateNativeLens(WALL_LENS)), true);
}

/** The renderer draws a coloured element solid, so a ghosted one must not carry a lens colour. */
function assertNoGhostedElementIsPainted(clash: Clash, s = useViewerStore.getState()): void {
  for (const id of s.pendingColorUpdates?.keys() ?? []) {
    if (pairOf(clash).includes(id)) continue;
    assert.ok(s.ghostExceptEntities === null || s.ghostExceptEntities.has(id), `ghosted element ${id} is not painted solid`);
  }
}

/** Focus the clash, return the state before the solid and after it. `whileComputing` runs in between. */
async function focus(clash: Clash, mode: ClashFocusMode, whileComputing?: () => void) {
  let before!: ReturnType<typeof useViewerStore.getState>;
  await act(async () => {
    api!.focusClash(clash, mode);
    before = useViewerStore.getState(); // synchronously: the state a clash without a solid keeps
    assert.equal(before.clashSolidStatus, 'computing');
    whileComputing?.();
  });
  for (let i = 0; i < 200 && useViewerStore.getState().clashSolidStatus === 'computing'; i++) {
    await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
  }
  const after = useViewerStore.getState();
  assert.equal(after.clashSolidStatus, 'solid', 'setup: the half-metre overlap is a solid');
  return { before, after };
}

/** The options the viewport would hand the renderer for this state. */
function frameOptions(applied: ReadonlyMap<number, readonly number[]> | null = null) {
  const s = useViewerStore.getState();
  const refs: Record<string, { current: unknown }> = {
    isolatedEntitiesRef: { current: s.isolatedEntities },
    ghostExceptEntitiesRef: { current: s.ghostExceptEntities },
    hiddenEntitiesRef: { current: s.hiddenEntities },
    clashHighlightColorsRef: { current: s.clashHighlightColors },
    selectedEntityIdRef: { current: s.selectedEntityId },
    selectedEntityIdsRef: { current: s.selectedEntityIds },
    sectionPlaneRef: { current: s.sectionPlane },
  };
  const p = new Proxy(refs, { get: (target, key: string) => target[key] ?? { current: undefined } }) as unknown as UseAnimationLoopParams;
  // The colours the scene really has applied; null means "as pending", the usual flushed state.
  const renderer = { getScene: () => ({ getColorOverrides: () => applied }) } as unknown as Renderer;
  return viewportRenderOptions(renderer, p, false);
}
const frameTransparency = () => frameOptions().transparencyOverrides;

/** The renderer draws selected elements opaque and last; the pair must not be among them. */
function assertPairOutOfFrameSelection(clash: Clash): void {
  const { selectedId, selectedIds } = frameOptions();
  for (const id of pairOf(clash)) {
    assert.notEqual(selectedId, id, `pair member ${id} is not the frame's primary selection`);
    assert.equal(selectedIds?.has(id) ?? false, false, `pair member ${id} is not drawn as selected`);
  }
  assert.deepEqual(sorted(useViewerStore.getState().selectedEntityIds), pairOf(clash), 'the store keeps the selection');
}

/** The two clash colours stay on the pair, so it is clear which two elements clash. */
function assertPairKeepsItsColours(clash: Clash): void {
  const s = useViewerStore.getState();
  const colours = s.clashHighlightColors;
  assert.ok(colours, 'the pair colours stay set once the solid shows');
  assert.deepEqual([...colours!.keys()].sort((x, y) => x - y), pairOf(clash));
  assert.notDeepEqual(colours!.get(clash.a.ref), colours!.get(clash.b.ref), 'the two elements get distinct colours');
  for (const [id, c] of colours!) assert.deepEqual(s.pendingColorUpdates?.get(id), c, `pair member ${id} is painted`);
}

const pairOf = (clash: Clash) => [clash.a.ref, clash.b.ref].sort((x, y) => x - y);
const sorted = (ids: Iterable<number> | null | undefined) => (ids ? [...ids].sort((x, y) => x - y) : null);

describe('clash focus keeps the chosen mode when the overlap solid arrives (#13864)', () => {
  it('Isolate: only the pair stays visible, and only the pair is see-through', async (t) => {
    if (!ensureWasm(t)) return;
    const clash = await seed();
    const { before, after } = await focus(clash, 'isolate');
    assert.deepEqual(sorted(before.isolatedEntities), pairOf(clash), 'no solid yet: the pair is isolated');
    assert.deepEqual(sorted(after.isolatedEntities), pairOf(clash), 'with the solid: still isolated, not ghosted');
    assert.equal(after.ghostExceptEntities, null);
    const alpha = frameTransparency();
    for (const id of pairOf(clash)) assert.ok((alpha?.get(id) ?? 1) < 1, `pair member ${id} is see-through`);
    assert.equal(alpha?.has(WALL_C) ?? false, false, 'nothing else is faded');
    assertPairOutOfFrameSelection(clash);
    assertPairKeepsItsColours(clash);
  });

  it('Highlight: a tree isolation is cleared, hidden elements stay hidden', async (t) => {
    if (!ensureWasm(t)) return;
    const clash = await seed();
    const treeIsolation = new Set([...pairOf(clash), WALL_C]);
    const hidden = new Set([99]);
    useViewerStore.setState({ isolatedEntities: treeIsolation, hiddenEntities: hidden });
    const { before, after } = await focus(clash, 'highlight');
    assert.equal(before.isolatedEntities, null, 'no solid yet: the tree isolation is cleared');
    assert.equal(after.isolatedEntities, null, 'with the solid: still nothing isolated');
    assert.deepEqual(sorted(after.hiddenEntities), [99], 'hidden elements stay hidden');
    assert.equal(after.ghostExceptEntities, null, 'nothing is ghosted');
    const alpha = frameTransparency();
    for (const id of pairOf(clash)) assert.ok((alpha?.get(id) ?? 1) < 1, `pair member ${id} is see-through`);
    assert.equal(alpha?.has(WALL_C) ?? false, false, 'the rest of the model is drawn as before');
    assertPairOutOfFrameSelection(clash);
    assertPairKeepsItsColours(clash);
  });

  it('Highlight shows a pair that an isolation from elsewhere leaves out', async (t) => {
    if (!ensureWasm(t)) return;
    const clash = await seed();
    useViewerStore.getState().setIsolatedEntities(new Set([WALL_C]));
    const { before, after } = await focus(clash, 'highlight');
    for (const [when, s] of [['before', before], ['after', after]] as const) {
      for (const id of pairOf(clash)) assert.ok(s.isEntityVisible(id), `pair member ${id} is visible ${when} the solid`);
      assert.equal(s.isolatedEntities, null);
    }
  });

  for (const first of ['ghost', 'isolate'] as const) {
    it(`a group in Highlight releases what a single clash in ${first} installed`, async (t) => {
      if (!ensureWasm(t)) return;
      const clash = await seed();
      const { after } = await focus(clash, first);
      assert.ok(after.ghostExceptEntities ?? after.isolatedEntities, `setup: ${first} is on`);
      // The BCF group snapshot focuses through this same call.
      await act(async () => { await api!.focusClashes([clash], 'highlight')?.frameReady; });
      const s = useViewerStore.getState();
      assert.equal(s.ghostExceptEntities, null, 'nothing stays ghosted');
      assert.equal(s.isolatedEntities, null, 'nothing stays isolated');
      assert.equal(s.clashVisibilityOwned, null);
    });
  }

  it('Highlight clears an X-ray from elsewhere, so no faded element turns solid under a lens', async (t) => {
    if (!ensureWasm(t)) return;
    const clash = await seed();
    applyLens();
    useViewerStore.getState().setGhostExceptEntities(new Set([99]));
    const { before, after } = await focus(clash, 'highlight');
    for (const s of [before, after]) {
      assert.equal(s.ghostExceptEntities, null, 'the X-ray is cleared at once');
      assertNoGhostedElementIsPainted(clash, s);
    }
  });

  it('an X-ray switched on while the solid is computed keeps its elements faded under a lens', async (t) => {
    if (!ensureWasm(t)) return;
    const clash = await seed();
    applyLens();
    const { after } = await focus(clash, 'highlight', () => useViewerStore.getState().setGhostExceptEntities(new Set([99])));
    assert.deepEqual(sorted(after.ghostExceptEntities), [99], 'setup: the X-ray is on');
    assertNoGhostedElementIsPainted(clash, after);
    useViewerStore.getState().clearGhost();
    assert.deepEqual(useViewerStore.getState().pendingColorUpdates?.get(WALL_C), LENS_GREEN, 'X-ray off: the lens colour is back');
    assertPairKeepsItsColours(clash);
  });

  for (const mode of ['highlight', 'isolate'] as const) {
    it(`${mode} keeps the lens colours from the click on`, async (t) => {
      if (!ensureWasm(t)) return;
      const clash = await seed();
      applyLens();
      const { before, after } = await focus(clash, mode);
      assert.deepEqual(before.pendingColorUpdates?.get(WALL_C), LENS_GREEN, 'no solid yet: the lens colour is still there');
      assert.deepEqual(after.pendingColorUpdates, before.pendingColorUpdates, 'the solid changes no colour');
      assertPairKeepsItsColours(clash);
    });
  }

  it('reuses the frame selection while nothing changes', async (t) => {
    if (!ensureWasm(t)) return;
    const clash = await seed();
    await focus(clash, 'highlight');
    assert.equal(frameOptions().selectedIds, frameOptions().selectedIds, 'an orbit frame allocates no new selection set');
  });

  it('Highlight from a clean state leaves everything visible', async (t) => {
    if (!ensureWasm(t)) return;
    const clash = await seed();
    const { after } = await focus(clash, 'highlight');
    assert.equal(after.isolatedEntities, null);
    assert.equal(after.ghostExceptEntities, null);
  });

  it('Ghost: the whole scene ghosts as before, and the pair no longer covers the solid', async (t) => {
    if (!ensureWasm(t)) return;
    const clash = await seed();
    const { before, after } = await focus(clash, 'ghost');
    assert.deepEqual(sorted(before.ghostExceptEntities), pairOf(clash), 'no solid yet: everything but the pair is ghosted');
    assert.deepEqual(sorted(after.ghostExceptEntities), [], 'with the solid: the pair ghosts too, so the solid reads');
    const alpha = frameTransparency();
    for (const id of pairOf(clash)) assert.ok((alpha?.get(id) ?? 1) < 1, `pair member ${id} is see-through, not drawn opaque in its tint`);
    assertPairOutOfFrameSelection(clash);
    assertPairKeepsItsColours(clash);
  });

  it('keeps the pair out of the frame selection after something else repaints the scene', async (t) => {
    if (!ensureWasm(t)) return;
    const clash = await seed();
    await focus(clash, 'highlight');
    // Compare and the SDK repaint the scene without the clash paint, so the
    // applied colours no longer match it and the paint stops hiding the selection.
    useViewerStore.setState({ pendingColorUpdates: new Map() });
    const { selectedId, selectedIds } = frameOptions(new Map());
    for (const id of pairOf(clash)) {
      assert.notEqual(selectedId, id, `pair member ${id} is not the frame's primary selection`);
      assert.equal(selectedIds?.has(id) ?? false, false, `pair member ${id} is still not drawn as selected`);
    }
    assert.deepEqual(sorted(useViewerStore.getState().selectedEntityIds), pairOf(clash), 'the store keeps the selection');
  });

  for (const mode of ['highlight', 'ghost'] as const) {
    it(`keeps a pair member's own lower opacity under the cap in ${mode}`, async (t) => {
      if (!ensureWasm(t)) return;
      const clash = await seed();
      const [a, b] = pairOf(clash);
      useViewerStore.setState({ elementOpacity: new Map([[a, 0.1]]) });
      await focus(clash, mode);
      const alpha = frameTransparency();
      assert.equal(alpha?.get(a), 0.1, 'the 10% the user set wins over the cap');
      assert.equal(alpha?.get(b), 0.35, 'the other member gets the 35% opacity cap');
    });
  }

  for (const mode of ['isolate', 'highlight', 'ghost'] as const) {
    it(`${mode} shows a pair that a storey or class filter leaves out`, async (t) => {
      if (!ensureWasm(t)) return;
      const clash = await seed();
      const hidden = new Set([99]);
      useViewerStore.setState({
        selectedStoreys: new Set([44]), levelDisplayMode: 'solo',
        classFilter: { ids: new Set([WALL_C]), label: 'IfcSlab' }, hiddenEntities: hidden,
      });
      const { before } = await focus(clash, mode);
      assert.equal(before.selectedStoreys.size, 0, 'the storey filter is off at once');
      assert.equal(before.levelDisplayMode, 'stacked');
      assert.equal(before.classFilter, null, 'the class filter is off at once');
      if (mode === 'highlight') assert.deepEqual(sorted(before.hiddenEntities), [99], 'hidden elements stay hidden');
    });
  }

  // Detected in Stacked. A worker run keeps no copies of the pair; a main-thread run does, at the old height.
  for (const [mode, copies] of [['stacked', false], ['exploded', false], ['stacked', true], ['exploded', true]] as const) {
    it(`the solid and the contact lines sit at the pair with the storeys ${mode}${copies ? ', after a main-thread run' : ''}`, async (t) => {
      if (!ensureWasm(t)) return;
      const clash = await seed({ body: STOREY_BODY, origin: [0, 0.25, 0] });
      const container = document.createElement('div');
      const lift = createRoot(container);
      try {
        await act(async () => { lift.render(<StoreyLift />); });
        await act(async () => { useViewerStore.setState({ levelDisplayMode: mode, explodedGap: 4 }); });
        // A storey filter on top of Exploded goes; Exploded itself hides nothing and stays.
        await act(async () => { useViewerStore.setState({ selectedStoreys: new Set([GROUND]) }); });
        if (!copies) clashElementCache.current = new Map();
        assert.equal(clashElementCache.current.size > 0, copies, 'setup: copies kept from detection');
        const lifted = mode === 'exploded' ? 1 : 0; // the upper storey goes from 3 m to 4 m
        const { before, after } = await focus(clash, 'highlight');
        assert.deepEqual(pairHeights(clash), [lifted + 0.25, lifted + 1.25], 'the pair is where it was before the click');
        assert.deepEqual(heights(before.clashContactLines!.vertices), pairHeights(clash), 'the contact lines are at the pair');
        assert.deepEqual(heights(after.clashSolidMesh!.positions), pairHeights(clash), 'the solid is at the pair');
        assert.equal(after.selectedStoreys.size, 0, 'the storey filter is off');
        await act(async () => { api!.selectElement(clash.a, 'highlight'); });
        await act(async () => { api!.clearHighlight(); });
        assert.equal(useViewerStore.getState().levelDisplayMode, mode, 'the level display survives the focus');
        assert.deepEqual(pairHeights(clash), [lifted + 0.25, lifted + 1.25]);
      } finally {
        await act(async () => lift.unmount());
      }
    });
  }

  // After a main-thread run, with the storeys half a metre apart since: the copies from detection stand in, for both walls.
  // Without an origin the detected element shares its arrays with the shown mesh, which Exploded moves in place (#14575).
  for (const origin of [[0, 0.25, 0], undefined] as const) {
    for (const [what, lose] of [
      ['the mesh of one element is gone', (clash: Clash) => useViewerStore.getState().pruneGeometryMeshes(new Set([clash.b.ref]))],
      ['the CPU geometry of the pair was released', (clash: Clash) => releaseCpuMeshBuffers(
        useViewerStore.getState().models.get('A')!.geometryResult!.meshes.filter((m) => pairOf(clash).includes(m.expressId)))],
    ] as const) {
      it(`cuts the whole solid at the shown height when ${what}${origin ? '' : ', from arrays the mesh shared'}`, async (t) => {
        if (!ensureWasm(t)) return;
        const clash = await seed({ body: STOREY_BODY, origin: origin && [...origin] });
        const lift = createRoot(document.createElement('div'));
        try {
          await act(async () => { lift.render(<StoreyLift />); });
          await act(async () => { useViewerStore.setState({ levelDisplayMode: 'exploded', explodedGap: 3.5 }); });
          const y = (origin?.[1] ?? 0) + 0.5;
          assert.deepEqual(pairHeights(clash), [y, y + 1], 'setup: the pair is lifted by half a metre');
          await act(async () => { lose(clash); });
          const left = useViewerStore.getState().models.get('A')!.geometryResult!.meshes
            .filter((m) => pairOf(clash).includes(m.expressId) && m.positions.length > 0);
          assert.ok(left.length < 2, 'setup: the pair can no longer be read as shown');
          const { before, after } = await focus(clash, 'highlight');
          assert.ok(Math.abs(after.clashSolidVolumeM3! - 0.5) < 1e-6, `the whole overlap, not ${after.clashSolidVolumeM3} m³`);
          assert.deepEqual(heights(after.clashSolidMesh!.positions), [y, y + 1], 'the solid is where the pair is shown');
          assert.deepEqual(heights(before.clashContactLines!.vertices), [y, y + 1], 'and so are the contact lines');
        } finally {
          await act(async () => lift.unmount());
        }
      });
    }
  }

  /** Focus the clash and return the heights the camera frames. */
  async function framedHeights(clash: Clash): Promise<[number, number]> {
    const framed: Array<[number, number]> = [];
    useViewerStore.setState({ cameraCallbacks: { frameClashRegion: (min, max) => { framed.push([min.y, max.y]); } } });
    await act(async () => { api!.focusClash(clash, 'highlight'); await new Promise((r) => requestAnimationFrame(r)); });
    assert.equal(framed.length, 1, 'the camera framed the clash once');
    return framed[0];
  }

  // #14575: the camera, and the box that stands in for a pair without geometry, follow the storeys in both directions.
  for (const [detected, shown] of [['stacked', 'exploded'], ['exploded', 'stacked'], ['exploded', 'exploded']] as const) {
    it(`frames the pair where it is shown: detected ${detected}, shown ${shown}`, async () => {
      const lift = createRoot(document.createElement('div'));
      try {
        await seed({ body: STOREY_BODY });
        await act(async () => { lift.render(<StoreyLift />); });
        await act(async () => { useViewerStore.setState({ levelDisplayMode: detected, explodedGap: 10 }); });
        await act(async () => { await api!.run([ALL_RULE]); });
        const clash = useViewerStore.getState().clashResult!.clashes.find((c) => pairOf(c).join() === '1,2')!;
        const ran = pairHeights(clash);
        await act(async () => { useViewerStore.setState({ levelDisplayMode: shown }); });
        const [lo, hi] = pairHeights(clash);
        assert.equal(lo - ran[0], detected === shown ? 0 : shown === 'exploded' ? 7 : -7, 'setup: the storey moved by 7 m');
        const [min, max] = await framedHeights(clash);
        assert.ok(min < lo && max > hi && Math.abs((min + max) / 2 - (lo + hi) / 2) < 1e-6,
          `the camera frames ${min} to ${max}, the pair is at ${lo} to ${hi}`);
        assert.equal(focusedClashOrbitPivot(useViewerStore.getState(), null)!.y, (lo + hi) / 2, 'a drag orbits around the pair');
        // Released geometry and no copies, as after a worker run: only the box is left to show the place.
        clashElementCache.current = new Map();
        await act(async () => { releaseCpuMeshBuffers(useViewerStore.getState().models.get('A')!.geometryResult!.meshes); });
        assert.deepEqual(await framedHeights(clash), [min, max], 'released geometry changes nothing for the camera');
        const box = useViewerStore.getState().clashOverlapBox!;
        assert.deepEqual([box.min[1], box.max[1]], [lo, hi], 'the overlap box is at the pair');
      } finally {
        await act(async () => lift.unmount());
      }
    });
  }

  /** Explode the storeys inside a run: the meshes are lifted by `gap - 3` when this returns. */
  function explodeNow(gap = 10): void {
    const lowest = () => heights(useViewerStore.getState().models.get('A')!.geometryResult!.meshes[0].positions)[0];
    flushSync(() => useViewerStore.setState({ levelDisplayMode: 'exploded', explodedGap: gap }));
    for (let i = 0; i < 5 && lowest() !== gap - 3; i++) flushSync(() => {});
    assert.equal(lowest(), gap - 3, 'setup: the meshes moved');
  }

  // The engine then measures the gap between B and C at their new height: no difference is left to apply.
  it('frames a clearance finding where it is shown when the storeys are exploded while the run is going', async () => {
    const lift = createRoot(document.createElement('div'));
    let stop = () => {};
    try {
      await seed({ body: STOREY_BODY });
      await act(async () => { lift.render(<StoreyLift />); });
      await act(async () => { useViewerStore.setState({ explodedGap: 10 }); });
      let movedDuringRun = false;
      stop = useViewerStore.subscribe((s) => {
        if (movedDuringRun || !s.clashRunning || s.clashProgress?.phase !== 'narrow') return;
        movedDuringRun = true;
        explodeNow();
      });
      await act(async () => { await api!.run([{ ...ALL_RULE, mode: 'clearance', clearance: 2 }]); });
      assert.ok(movedDuringRun, 'setup: the storeys moved during the run');
      const clash = useViewerStore.getState().clashResult!.clashes.find((c) => pairOf(c).join() === '2,3')!;
      const [min, max] = await framedHeights(clash);
      assert.deepEqual(pairHeights(clash), [7, 8]);
      assert.equal(clash.status, 'clearance');
      assert.ok((min + max) / 2 >= 7 && (min + max) / 2 <= 8, `the camera frames ${min} to ${max}, the pair is at 7 to 8`);
    } finally {
      stop();
      await act(async () => lift.unmount());
    }
  });

  // Gathering waits for a cached model, so the storeys can move between the models it reads. With the cache
  // in the pair's own model the pair is read after the wait, with a second model it is read before.
  const runs = [['a duplicate scan', () => api!.runDuplicates()], ['a clash run', () => api!.run([ALL_RULE])]] as const;
  for (const [what, detect] of runs) for (const cachedIn of ['A', 'B'] as const) for (const moves of [1, 2]) {
    it(`${what} frames the pair where it is shown when the storeys move ${moves}x while it reads the cache of model ${cachedIn}`, async () => {
      const lift = createRoot(document.createElement('div'));
      try {
        await seed({ body: STOREY_BODY });
        const a = useViewerStore.getState().models.get('A')!;
        const models = new Map([['A', { ...a, geometryResult: { ...a.geometryResult!, meshes: [boxMesh(1, 0), boxMesh(2, 0)] } }]]);
        let store = a.ifcDataStore!;
        if (cachedIn === 'B') {
          store = await new IfcParser().parseColumnar(new TextEncoder().encode(ifc4(BODY)).buffer as ArrayBuffer, { disableWorkerScan: true });
          models.set('B', { ...a, id: 'B', name: 'B.ifc', ifcDataStore: store,
            idOffset: useViewerStore.getState().registerModelOffset('B', 99), geometryResult: { ...a.geometryResult!, meshes: [] } });
        }
        let reads = 0;
        setOpfsAnalysisBacking(store, {
          flatEvidence: [{ expressId: WALL_C }],
          readMeshes: async () => { if (++reads <= moves) explodeNow(reads * 10); return [boxMesh(WALL_C, 30)]; },
        });
        await act(async () => { useViewerStore.setState({ explodedGap: 10, models }); });
        await act(async () => { lift.render(<StoreyLift />); });
        await act(async () => { await detect(); });
        assert.equal(reads, 2, 'read once more, and only once');
        const clash = useViewerStore.getState().clashResult!.clashes.find((c) => pairOf(c).join() === '1,2')!;
        const [lo, hi] = pairHeights(clash);
        assert.equal(lo, moves === 1 ? 7 : 17);
        assert.equal(clashElementCache.current.size, moves === 1 ? 2 : 0, 'copies are kept only when the storeys held still');
        const [min, max] = await framedHeights(clash);
        // Storeys that move again leave a pair read before that at the height the run stored (#14707).
        const at = moves === 2 && cachedIn === 'B' ? 7.5 : (lo + hi) / 2;
        assert.ok(Math.abs((min + max) / 2 - at) < 1e-6, `the camera frames ${min} to ${max}, expected around ${at}, the pair is at ${lo} to ${hi}`);
      } finally {
        await act(async () => lift.unmount());
      }
    });
  }

  // A model reopened from the browser cache has no flat meshes in memory, so Exploded does not lift them.
  for (const [detected, deleted] of [['stacked', false], ['exploded', false], ['stacked', true]] as const) {
    it(`a model from the browser cache stays where it is shown in Exploded: detected ${detected}${deleted ? ', one element deleted' : ''}`, async (t) => {
      if (!ensureWasm(t)) return;
      await seed({ body: STOREY_BODY });
      const model = useViewerStore.getState().models.get('A')!;
      const cached = model.geometryResult!.meshes;
      setOpfsAnalysisBacking(model.ifcDataStore!, {
        flatEvidence: cached.map((m) => ({ expressId: m.expressId })),
        readMeshes: async () => cached.map((m) => ({ ...m, positions: m.positions.slice() })),
      });
      const lift = createRoot(document.createElement('div'));
      try {
        await act(async () => { useViewerStore.setState({ models: new Map([['A', { ...model, geometryResult: { ...model.geometryResult!, meshes: [] } }]]) }); });
        await act(async () => { lift.render(<StoreyLift />); });
        await act(async () => { useViewerStore.setState({ levelDisplayMode: detected, explodedGap: 10 }); });
        await act(async () => { await api!.run([ALL_RULE]); });
        await act(async () => { useViewerStore.setState({ levelDisplayMode: 'exploded' }); });
        const state = useViewerStore.getState();
        assert.ok(state.appliedStoreyOffsets.get('A')!.size > 0, 'setup: the storey has an offset');
        assert.equal(state.appliedEntityLevelOffsets.size, 0, 'setup: no element was lifted');
        const clash = state.clashResult!.clashes.find((c) => pairOf(c).join() === '1,2')!;
        if (deleted) {
          const view = new MutablePropertyView(model.ifcDataStore!.properties ?? null, 'A');
          view.deleteEntity(clash.b.ref);
          await act(async () => { useViewerStore.setState({ mutationViews: new Map([['A', view]]), mutationVersion: state.mutationVersion + 1 }); });
        }
        const [min, max] = await framedHeights(clash);
        assert.ok(min < 0 && max > 1 && Math.abs((min + max) / 2 - 0.5) < 1e-6, `the camera frames ${min} to ${max}, the pair is at 0 to 1`);
        const { before, after } = await focus(clash, 'highlight');
        assert.deepEqual(heights(before.clashContactLines!.vertices), [0, 1], 'the contact lines are at the pair');
        assert.deepEqual(heights(after.clashSolidMesh!.positions), [0, 1], 'the solid is at the pair');
        assert.ok(Math.abs(after.clashSolidVolumeM3! - 0.5) < 1e-6, `the whole overlap, not ${after.clashSolidVolumeM3} m³`);
      } finally {
        useViewerStore.setState({ mutationViews: new Map() });
        await act(async () => lift.unmount());
      }
    });
  }

  // The published run stays in memory until the next one, next to the copies kept for focus.
  for (const [what, run] of [['a clash run', null], ['a duplicate scan', () => api!.runDuplicates()]] as const) {
    it(`${what} publishes the element types without the geometry they were gathered with`, async () => {
      await seed();
      if (run) {
        const before = lastPublishedClashRun();
        await act(async () => { await run(); });
        assert.notEqual(lastPublishedClashRun(), before, 'setup: the scan published');
      }
      const types = lastPublishedClashRun()!.context.elementTypes;
      assert.equal(types.length, 3);
      for (const type of types) assert.deepEqual(Object.keys(type).sort(), ['key', 'model', 'tag']);
    });
  }

  it('frames both places when the two storeys of a pair moved apart', async () => {
    const lift = createRoot(document.createElement('div'));
    try {
      // Wall A on the ground storey, wall B on the upper one.
      const body = STOREY_BODY.replace('(#1,#2,#3),#15);', "(#2,#3),#15);\n#19=IFCRELCONTAINEDINSPATIALSTRUCTURE('0wwwTW4LLX4xv5uCqZZG05',$,$,$,(#1),#14);");
      const clash = await seed({ body });
      await act(async () => { lift.render(<StoreyLift />); });
      await act(async () => { useViewerStore.setState({ levelDisplayMode: 'exploded', explodedGap: 10 }); });
      const [min, max] = await framedHeights(clash);
      assert.ok(min < 0 && max > 8, `both walls are in the picture: ${min} to ${max}`);
    } finally {
      await act(async () => lift.unmount());
    }
  });

  it('emphasises the pair only while no lens colours lie under it', async (t) => {
    if (!ensureWasm(t)) return;
    const clash = await seed();
    await focus(clash, 'highlight');
    const applied = () => useViewerStore.getState().pendingColorUpdates;
    assert.equal(frameOptions(applied()).emphasizeOverrides, true, 'the pair alone is painted flat, so it stands out');
    applyLens();
    await focus(clash, 'highlight');
    assert.deepEqual(applied()?.get(WALL_C), LENS_GREEN, 'setup: the lens colours are painted too');
    assert.equal(frameOptions(applied()).emphasizeOverrides, false, 'the lens colours keep their shading and opacity');
  });

  it('a lens that changes or is switched off leaves the pair its colours', async (t) => {
    if (!ensureWasm(t)) return;
    const clash = await seed();
    await focus(clash, 'highlight');
    const apply = applyWallLens;
    await apply();
    assertPairKeepsItsColours(clash);
    assert.ok(useViewerStore.getState().pendingColorUpdates?.has(WALL_C), 'the rest of the model takes the lens colours');
    useViewerStore.getState().setGhostExceptEntities(new Set());
    await apply();
    assertPairKeepsItsColours(clash);
    assertNoGhostedElementIsPainted(clash);
    clearLensOutput();
    assertPairKeepsItsColours(clash);
    assert.equal(useViewerStore.getState().pendingColorUpdates?.size, 2, 'only the pair stays painted');
    // Without a focused clash the lens owns the whole overlay, as before.
    useViewerStore.getState().clearClashFocus();
    await apply();
    const s = useViewerStore.getState();
    assert.deepEqual(s.pendingColorUpdates, s.lensAppliedColors);
    clearLensOutput();
    assert.equal(useViewerStore.getState().pendingColorUpdates?.size, 0);
  });

  // The X-ray is clash's own Ghost, or one switched on over Highlight.
  for (const mode of ['ghost', 'highlight'] as const) {
    it(`X-ray off brings back the lens colours after the lens was applied again (${mode})`, async (t) => {
      if (!ensureWasm(t)) return;
      const clash = await seed();
      await applyWallLens();
      await focus(clash, mode);
      if (mode === 'highlight') useViewerStore.getState().setGhostExceptEntities(new Set(pairOf(clash)));
      await applyWallLens();
      const s = useViewerStore.getState;
      assert.ok(s().ghostExceptEntities, 'setup: the X-ray is on');
      assert.equal(s().pendingColorUpdates?.has(WALL_C), false, 'the X-ray fades wall C, so it carries no colour');
      s().clearGhost();
      assert.deepEqual(s().pendingColorUpdates?.get(WALL_C), s().lensAppliedColors!.get(WALL_C), 'the lens colour is back');
      assertPairKeepsItsColours(clash);
      // Once something else has painted, an X-ray change leaves that paint alone.
      s().setGhostExceptEntities(new Set(pairOf(clash)));
      await applyWallLens();
      s().setPendingColorUpdates(new Map());
      s().clearGhost();
      assert.equal(s().pendingColorUpdates?.size, 0);
    });
  }

  it('an X-ray switched on after the focus holds back the lens colours of what it fades', async (t) => {
    if (!ensureWasm(t)) return;
    const clash = await seed();
    await applyWallLens();
    const { after } = await focus(clash, 'highlight');
    const lensColour = after.pendingColorUpdates?.get(WALL_C);
    assert.ok(lensColour, 'setup: wall C carries its lens colour');
    const s = useViewerStore.getState;
    s().setGhostExceptEntities(new Set(pairOf(clash)));
    assertNoGhostedElementIsPainted(clash);
    assertPairKeepsItsColours(clash);
    s().clearGhost();
    assert.deepEqual(s().pendingColorUpdates?.get(WALL_C), lensColour, 'X-ray off: the lens colour is back');
    assertPairKeepsItsColours(clash);
  });

  it('switching to Highlight after Isolate releases the clash isolation it installed', async (t) => {
    if (!ensureWasm(t)) return;
    const clash = await seed();
    await focus(clash, 'isolate');
    const { after } = await focus(clash, 'highlight');
    assert.equal(after.isolatedEntities, null, 'clash\'s own isolation is released');
  });
});
