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
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { initSync } from '@ifc-lite/wasm';
import { IfcParser } from '@ifc-lite/parser';
import type { Clash, ClashRule } from '@ifc-lite/clash';
import type { CoordinateInfo, MeshData } from '@ifc-lite/geometry';
import type { Renderer } from '@ifc-lite/renderer';
import type { Lens } from '@ifc-lite/lens';
import { useViewerStore, type FederatedModel } from '@/store';
import type { ClashFocusMode } from '@/store/slices/clashSlice';
import { viewportRenderOptions } from '@/components/viewer/viewport-render-options';
import type { UseAnimationLoopParams } from '@/components/viewer/useAnimationLoop';
import { applyNativeLensResult, clearLensOutput, evaluateNativeLens } from '@/lib/lens/native-lens';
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

function ifc4(body: string): string {
  return ['ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');", "FILE_NAME('','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;', body, 'ENDSEC;', 'END-ISO-10303-21;', ''].join('\n');
}

/** A unit box spanning `[dx, dx + 1]` on x and `[0, 1]` on y and z. */
function boxMesh(expressId: number, dx: number): MeshData {
  const positions = new Float32Array([
    dx, 0, 0, dx + 1, 0, 0, dx + 1, 1, 0, dx, 1, 0,
    dx, 0, 1, dx + 1, 0, 1, dx + 1, 1, 1, dx, 1, 1,
  ]);
  const indices = new Uint32Array([
    0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1,
    1, 5, 6, 1, 6, 2, 2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0,
  ]);
  return { expressId, ifcType: 'IfcWall', positions, normals: new Float32Array(positions.length), indices, color: [0.5, 0.5, 0.5, 1] };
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

/** Walls A and B overlap by half a metre (a solid overlap); wall C is clear of both. */
async function seed(): Promise<Clash> {
  useViewerStore.getState().clearAllModels();
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(ifc4(BODY)).buffer as ArrayBuffer, { disableWorkerScan: true });
  const offset = useViewerStore.getState().registerModelOffset('A', 99);
  const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 4, y: 1, z: 1 } };
  const coordinateInfo: CoordinateInfo = { originShift: { x: 0, y: 0, z: 0 }, originalBounds: bounds, shiftedBounds: bounds, hasLargeCoordinates: false };
  const meshes = [boxMesh(1, 0), boxMesh(2, 0.5), boxMesh(WALL_C, 3)];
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
    appliedStoreyOffsets: new Map(), pendingMeshTranslations: null, cameraCallbacks: {},
  });
});

const LENS_GREEN: [number, number, number, number] = [0, 0.8, 0.2, 1];
/** A lens that colours every wall. */
function applyLens(): void {
  const lens = new Map([1, 2, WALL_C].map((id) => [id, LENS_GREEN] as const));
  useViewerStore.setState({ lensAppliedColors: lens, pendingColorUpdates: lens });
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

  it('one element of the pair is framed only after the exploded storeys are back in place', async (t) => {
    if (!ensureWasm(t)) return;
    const clash = await seed();
    let framed = 0;
    useViewerStore.setState({
      levelDisplayMode: 'exploded', appliedStoreyOffsets: new Map([['A', new Map([[44, 8]])]]),
      cameraCallbacks: { frameSelection: () => { framed += 1; return true; } },
    });
    const frames = async (n: number) => {
      for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => requestAnimationFrame(r)); });
    };
    await act(async () => { api!.selectElement(clash.a, 'highlight'); });
    await frames(3);
    assert.equal(framed, 0, 'the storeys are still lifted');
    useViewerStore.setState({ appliedStoreyOffsets: new Map() });
    await frames(5);
    assert.equal(framed, 1);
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
    const lens: Lens = {
      id: 'walls', name: 'Walls', rules: [{
        id: 'walls', name: 'Walls', enabled: true, action: 'colorize', color: '#00CC33',
        groups: [{ combinator: 'AND', rules: [{ kind: 'ifcType', op: 'in', values: ['IfcWall'] }] }],
      }],
    };
    useViewerStore.setState({ savedLenses: [lens], activeLensId: lens.id });
    const apply = async () => assert.equal(applyNativeLensResult(lens, await evaluateNativeLens(lens)), true);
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

  it('switching to Highlight after Isolate releases the clash isolation it installed', async (t) => {
    if (!ensureWasm(t)) return;
    const clash = await seed();
    await focus(clash, 'isolate');
    const { after } = await focus(clash, 'highlight');
    assert.equal(after.isolatedEntities, null, 'clash\'s own isolation is released');
  });
});
