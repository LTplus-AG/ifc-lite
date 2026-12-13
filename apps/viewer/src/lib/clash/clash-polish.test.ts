/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  findDuplicates, sortClashes, summarizeClashes,
  type Clash, type ClashElement, type ClashResult, type ClashSortBy,
} from '@ifc-lite/clash';
import { adoptCompactMeshes, compactHydrationStats, loadCompactGeometry } from '@ifc-lite/geometry/compact';
import { yieldToTask } from '@ifc-lite/data/yield';
import { releaseCpuMeshBuffers } from '@/lib/geometry-cpu-release';
import { applyFederationOffsetToMesh } from '@/hooks/ingest/federationOffset';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { seedCoincidentWalls } from '@/test/clash-run-fixture';
import { useViewerStore } from '@/store';
import { getGlobalRenderer, setGlobalRendererRef } from '@/hooks/useBCF';
import { deriveGroups, getPresortedClashes } from '@/store/slices/clash-result-projection';
import { resolveClashSelectionForFrame } from '@/components/viewer/viewport-render-options';
import { CLASH_COLOR_A } from './clash-colors';
import { createClashDetection } from './clash-native-detection';
import { createClashFocus } from './clash-native-focus';
import { findDuplicateCandidatesF64 } from './clash-dup-sweep';
import { buildClashCatalog } from './clash-catalog';
import { decodeCatalogElementGeometry } from './clash-catalog-geom';
import { runDuplicatesWithWorkers, prepareDuplicateSweep, refineDuplicateCandidates, computeMeshSignature, sameShape } from './clash-duplicates-worker';
import { clashElementCache } from './element-cache';
import { resolveClashElementOnDemand } from './clash-focus-resolve';
import { mergeSortAsync, prepareClashPublishAsync } from './clash-publish-prep';
import { typePairExclusion } from './exclusions';

function makeClash(i: number, kind = i): Clash {
  const severities = ['critical', 'major', 'minor', 'info'] as const;
  const tags = ['IfcPipeSegment', 'IfcBeam', 'IfcDuctSegment', 'IfcWall'] as const;
  const x = (i % 15) * 0.4, y = Math.floor(i / 15) * 2.5;
  return {
    id: `clash-${String(i).padStart(4, '0')}`,
    a: { model: 'A', key: `G-A-${i}`, ref: 1 + i * 2, tag: tags[kind % tags.length] },
    b: { model: 'A', key: `G-B-${i}`, ref: 2 + i * 2, tag: tags[(kind + 1) % tags.length] },
    rule: kind % 3 === 0 ? 'mep-struct' : 'all-clashes', status: 'hard',
    distance: -((i % 17) * 0.01 + 0.005), distanceKind: 'mesh',
    point: [x, y, (i % 5) * 0.2], bounds: { min: [x - 0.1, y - 0.1, 0], max: [x + 0.1, y + 0.1, 0.2] },
    severity: severities[i % severities.length],
  };
}

describe('clash worker duplicates, publish and highlightAll (#13286)', () => {
  beforeEach(() => {
    useViewerStore.getState().clearClash(); useViewerStore.getState().clearEntitySelection();
    useViewerStore.getState().clearClashExclusions(); useViewerStore.setState({ pendingColorUpdates: null });
  });

  it('findDuplicateCandidatesF64 matches findDuplicates pairs on touching, NaN, and multi-part inputs', async () => {
    const boxes: Array<{ min: [number, number, number]; max: [number, number, number]; ref: number }> = [
      { min: [0, 0, 0], max: [1, 1, 1], ref: 10 },
      { min: [0.0005, 0, 0], max: [1.0005, 1, 1], ref: 11 }, // exact duplicate (< 1 mm)
      { min: [0.005, 0, 0], max: [1.005, 1, 1], ref: 12 },   // minor overlap (< 10 mm)
      { min: [0, 0, 0], max: [1, 1, 1], ref: 10 },           // multi-part same objectId -> skipped
      { min: [NaN, 0, 0], max: [1, 1, 1], ref: 13 },         // NaN -> abstains cleanly
      { min: [Infinity, 0, 0], max: [1, 1, 1], ref: 15 },    // Infinity -> abstains cleanly
      { min: [5, 5, 5], max: [6, 6, 6], ref: 14 },           // disjoint
    ];
    const elements: ClashElement[] = boxes.map(b => ({
      model: 'm1', key: `K-${b.ref}`, ref: b.ref, tag: 'IfcWall',
      positions: new Float32Array([...b.min, ...b.max, b.max[0], b.min[1], b.min[2]]), indices: new Uint32Array([0, 1, 2]),
      bounds: { min: b.min, max: b.max },
    }));
    const expected = findDuplicates(elements, { positionTolerance: 0.01, exactTolerance: 0.001 });
    const aabbs = new Float64Array(boxes.length * 6), objIds = new Uint32Array(boxes.length);
    for (let i = 0; i < boxes.length; i += 1) { aabbs.set([...boxes[i].min, ...boxes[i].max], i * 6); objIds[i] = boxes[i].ref; }
    const packed = findDuplicateCandidatesF64(aabbs, objIds, 0.01, 0.001, false, 0.9, 0.99);
    const gotRefs = new Set<string>(), flags = new Map<string, number>();
    for (let k = 0; k < packed.length; k += 3) {
      flags.set(`${packed[k]}:${packed[k + 1]}`, packed[k + 2]);
      const ra = boxes[packed[k]].ref, rb = boxes[packed[k + 1]].ref;
      gotRefs.add(`${Math.min(ra, rb)}:${Math.max(ra, rb)}`);
    }
    const expRefs = new Set(expected.clashes.map((c) => `${Math.min(c.a.ref, c.b.ref)}:${Math.max(c.a.ref, c.b.ref)}`));
    assert.deepEqual(gotRefs, expRefs);
    assert.equal(flags.get('0:1'), 1);
    assert.equal(flags.get('0:2'), 0);

    // Shape-signature parity with `shape-signature.ts`: NaN/Infinity fail closed, small areas/volumes
    // aren't gated by 1e-6 cutoffs, and an unreferenced NaN vertex 0 never poisons valid triangles.
    assert.equal(sameShape({ area: 1, volume: NaN }, { area: 1, volume: 1 }), false);
    assert.equal(sameShape({ area: 1, volume: Infinity }, { area: 1, volume: 1 }), false);
    assert.equal(sameShape({ area: Infinity, volume: 1 }, { area: Infinity, volume: 1 }), false);
    assert.equal(sameShape({ area: 1e-8, volume: 0 }, { area: 1e-8, volume: 0 }), true);
    assert.equal(sameShape({ area: 1e-3, volume: 5e-7 }, { area: 1e-3, volume: 0 }), false);
    const sig = await computeMeshSignature(new Float32Array([NaN, NaN, NaN, 0, 0, 0, 2, 0, 0, 0, 2, 0]), new Uint32Array([1, 2, 3]));
    assert.deepEqual(sig, { area: 2, volume: 0 });
  });

  it('prepareClashPublishAsync matches deriveGroups & sortClashes bit-for-bit and honors stale-rule guards', async () => {
    // #13286: one 90-member grid bucket, six disconnected rows of 15 connected points.
    const clashes = Array.from({ length: 90 }, (_, i) => makeClash(i, 3));
    clashes.push(makeClash(92)); // excluded pipe/beam pair
    const raw: ClashResult = {
      clashes, summary: summarizeClashes(clashes),
      rulesRun: [{ id: 'mep-struct', name: 'MEP vs Struct', a: 'IfcPipeSegment', b: 'IfcBeam', mode: 'hard' }],
      settings: { tolerance: 0.002, excludeVoidsAndHosts: true },
    };
    const rules = [typePairExclusion('IfcPipeSegment', 'IfcBeam')];
    for (const sortBy of ['severity', 'depth', 'distance'] as ClashSortBy[]) {
      const prep = await prepareClashPublishAsync(raw, rules, 1.5, sortBy);
      const sync = deriveGroups({ clashGroups: null, clashGroupsKind: null }, raw, rules, 1.5, true);
      assert.deepEqual(prep.clashResult, sync.clashResult);
      assert.deepEqual(prep.clashGroups, sync.clashGroups);
      assert.deepEqual(prep.clashGroups?.map(g => g.members.length), [15, 15, 15, 15, 15, 15]);
      assert.deepEqual(prep.clashExclusionCounts, sync.clashExclusionCounts);
      assert.equal(prep.clashSuppressedCount, sync.clashSuppressedCount);
      assert.deepEqual(getPresortedClashes(prep.clashResult!.clashes, sortBy), sortClashes(sync.clashResult!.clashes, sortBy));
    }
    // Subnormal epsilonSq falls back cleanly to exact clustering matching deriveGroups.
    const subPrep = await prepareClashPublishAsync(raw, rules, 1e-160, 'severity');
    const subSync = deriveGroups({ clashGroups: null, clashGroupsKind: null }, raw, rules, 1e-160, true);
    assert.deepEqual(subPrep.clashGroups, subSync.clashGroups);
    // Store commits precomputed projection atomically when inputs match, and recomputes on stale rules/epsilon.
    const get = useViewerStore.getState;
    get().setClashClusterEpsilon(1.5);
    const prep = await prepareClashPublishAsync(raw, get().clashExclusions, 1.5, 'severity');
    get().setClashResult(raw, prep);
    assert.strictEqual(get().clashGroups, prep.clashGroups);
    get().setClashClusterEpsilon(3);
    get().setClashResult(raw, prep);
    assert.deepEqual(get().clashGroups, deriveGroups(get(), raw, get().clashExclusions, get().clashClusterEpsilon, true).clashGroups);
    get().setClashClusterEpsilon(1.5);
    get().addClashExclusion(rules[0]);
    get().setClashResult(raw, prep);
    assert.equal(get().clashSuppressedCount, 1);
    assert.ok(get().clashGroups?.every(g => g.members.every(c => c.id !== 'clash-0092')));
  });

  it('preserves large connected group metadata and cancels late merges (#13286)', async () => {
    const clashes = Array.from({ length: 10001 }, (_, i): Clash => ({
      ...makeClash(i, 3), id: `墙-🚧-${10001 - i}`, point: [i, 0, 0],
    }));
    const raw = { clashes, summary: summarizeClashes(clashes), rulesRun: [], settings: { tolerance: 0.002, excludeVoidsAndHosts: true } };
    const prep = await prepareClashPublishAsync(raw, [], 1.5, 'severity');
    assert.equal(prep.clashGroups?.[0].members.length, clashes.length);
    assert.deepEqual(prep.clashGroups, deriveGroups({ clashGroups: null, clashGroupsKind: null }, raw, [], 1.5, true).clashGroups);
    const tied = clashes.slice(0, 4097);
    assert.deepEqual(await mergeSortAsync(tied, () => 0), tied);
    const merge = new AbortController();
    await assert.rejects(mergeSortAsync(Array.from({ length: 8192 }, (_, i) => i), (a, b) => {
      if (a === 0 && b === 4096) merge.abort(); // first comparison of the final merge
      return a - b;
    }, merge.signal), { name: 'AbortError' });
  });

  for (const queued of [false, true]) it(`cancels inside the dense grid (queued: ${queued})`, async t => {
    const controller = new AbortController();
    let reads = 0, now = 0;
    t.mock.method(performance, 'now', () => now);
    const clashes = Array.from({ length: 200 }, (_, i) => ({
      ...makeClash(i, 3), get point(): Clash['point'] {
        if (++reads === 202) {
          now = 3;
          if (queued) void yieldToTask().then(() => controller.abort());
          else controller.abort();
        }
        return [0, 0, 0];
      },
    }));
    const raw = { clashes, summary: summarizeClashes(clashes), rulesRun: [], settings: { tolerance: 0.002, excludeVoidsAndHosts: true } };
    await assert.rejects(prepareClashPublishAsync(raw, [], 1.5, 'severity', { signal: controller.signal }), { name: 'AbortError' });
    assert.ok(reads < 400, 'cancel before visiting every point a second time');
  });

  it('highlights compact walls without hydration and refuses incomplete duplicate scans', async t => {
    await loadCompactGeometry();
    await seedCoincidentWalls(1, 4);
    const { models, lensAppliedColors } = useViewerStore.getState(), meshes = models.get('A')!.geometryResult!.meshes;
    t.after(() => useViewerStore.setState({ models: new Map(), lensAppliedColors }));
    const records = new Uint8Array(36);
    records[12] = records[26] = 128;
    for (const mesh of meshes) Object.assign(mesh, { compact: { batch: 0, row: 0 } });
    adoptCompactMeshes(meshes, [{ records, table: Uint32Array.of(0, 0, 3, 0, 3, 10, 3), indices: Uint16Array.of(0, 1, 2),
      windows: new Float64Array(3), bounds: Float64Array.of(0, 0, 0, 0.125, 0.125, 0), cells: new Int32Array(3) }]);
    const clashes = [makeClash(0), makeClash(1)], lens = [0.1, 0.8, 0.2, 1] as [number, number, number, number];
    useViewerStore.setState({ lensAppliedColors: new Map([[99, lens], [1, [0, 0, 1, 1]]]) });
    useViewerStore.getState().setClashResult({ clashes, summary: summarizeClashes(clashes), rulesRun: [], settings: { tolerance: 0.002, excludeVoidsAndHosts: true } });
    assert.ok(meshes.every(m => m.compact));
    const before = compactHydrationStats();
    createClashFocus({ installClashIsolation: () => {}, installClashGhost: () => {} }).highlightAll();
    assert.deepEqual(compactHydrationStats(), before);
    const { clashHighlightColors: colors, pendingColorUpdates: pending } = useViewerStore.getState();
    assert.deepEqual(colors, new Map(meshes.map(m => [m.expressId, CLASH_COLOR_A])));
    assert.deepEqual(pending, new Map([...colors!, [99, lens]]));
    for (const selectedId of [1, 99]) {
      const base = { selectedId, selectedIds: new Set([1, 2, 3, 4, 99]) };
      const kept = { selectedId: selectedId === 99 ? 99 : null, selectedIds: new Set([99]) };
      assert.deepEqual(resolveClashSelectionForFrame(base, colors, null, pending), kept);
      assert.deepEqual(resolveClashSelectionForFrame(base, colors, pending!, null), kept);
      assert.deepEqual(resolveClashSelectionForFrame(base, colors, pending!, new Map()), base);
    }
    meshes.splice(2); // Leave exactly one coincident pair for the release cases.
    const catalog = await buildClashCatalog();
    const sweep = await prepareDuplicateSweep(catalog);
    assert.ok(sweep);
    assert.equal(sweep.coverage.matchedA, 2);
    assert.deepEqual(sweep.coverage.matchedElements?.map(e => e.ref), [1, 2]);
    const packed = findDuplicateCandidatesF64(sweep.exactAabbs, catalog.objectIds, 0.01, 0.001, false, 0.9, 0.99);
    assert.deepEqual([...packed], [0, 1, 1]);
    assert.equal((await refineDuplicateCandidates(catalog, sweep.exactAabbs, packed))?.[0].severity, 'major');
    const pendingScan = runDuplicatesWithWorkers({ positionTolerance: 0.01 });
    releaseCpuMeshBuffers([meshes[1]]);
    assert.equal(await pendingScan, 'incomplete');
    assert.equal(await prepareDuplicateSweep(catalog), null);
    assert.equal(await refineDuplicateCandidates(catalog, sweep.exactAabbs, packed), null);
    releaseCpuMeshBuffers([meshes[0]]);
    assert.equal(await prepareDuplicateSweep(catalog), null);
  });

  it('resolves placed and federated meshes by published ID', () => {
    const prevPlacement = useViewerStore.getState().modelPlacement;
    const tri = (expressId: number, x0: number): import('@ifc-lite/geometry').MeshData => ({
      expressId, positions: new Float32Array([x0, 2, 3, x0 + 1, 2, 3, x0, 3, 3]),
      normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1],
    });
    const meshes = [tri(150, 5), tri(250, 9)];
    for (const mesh of meshes) applyFederationOffsetToMesh(mesh, 100);
    useViewerStore.setState({
      models: new Map([
        ['m-placed', { id: 'm-placed', idOffset: 0, maxExpressId: 99, geometryResult: { meshes: [tri(42, 1)] } } as never],
        ['m-fed', { id: 'm-fed', idOffset: 100, maxExpressId: 500, geometryResult: { meshes } } as never],
      ]),
      modelPlacement: { ...prevPlacement, placements: new Map([['m-placed', { translation: [0, 10, 5], rotation: { angle: 0, pivot: [0, 0, 0] }, locked: false }]]) },
    });
    try {
      assert.deepEqual(Array.from(resolveClashElementOnDemand({ model: 'm-placed', key: 'G42', ref: 42, tag: 'IfcWall' })!.positions.slice(0, 3)), [1, 7, -7]);
      assert.equal(resolveClashElementOnDemand({ model: 'm-placed', key: 'G42:42:inst:0:0', ref: 42, tag: 'IfcWall' }), null);
      const focus = (ref: number) => resolveClashElementOnDemand({ model: 'm-fed', key: `G${ref}`, ref, tag: 'IfcWall' });
      assert.equal(focus(250)?.positions[0], 5);
      assert.equal(focus(350)?.positions[0], 9);
      assert.equal(focus(150), null);
      // An unrelated mesh beyond the published range must never reinterpret the whole model.
      meshes.push(tri(601, 12));
      assert.equal(focus(250)?.positions[0], 5);
      // Removing the primary does not renumber the remaining model.
      useViewerStore.setState({ models: new Map([['m-fed', useViewerStore.getState().models.get('m-fed')!]]) });
      assert.equal(focus(250)?.positions[0], 5);
    } finally {
      useViewerStore.setState({ models: new Map(), modelPlacement: prevPlacement });
    }
  });

  it('refines each instance against one world-frame multipart signature (#13286)', async t => {
    await seedCoincidentWalls(1);
    const previous = getGlobalRenderer(), model = useViewerStore.getState().models.get('A')!;
    const cube = model.geometryResult!.meshes[0];
    t.after(() => { setGlobalRendererRef({ current: previous }); useViewerStore.setState({ models: new Map() }); });
    // Opposing sets of three faces, stored relative to different origins.
    const meshes = [10, 11].map((x, side) => ({
      ...cube, origin: [x, 0, 0] as [number, number, number], positions: cube.positions.map((v, i) => i % 3 ? v : v - side),
      indices: cube.indices.filter((_, i) => [0, 2, 3].includes(Math.floor(i / 6)) === (side === 0)),
    }));
    const modelIndex = modelIndices(useViewerStore.getState().models).get('A');
    const templates = [10, 30, 10].map((x, i) => {
      const matrix = new Float32Array(22);
      matrix[0] = matrix[5] = matrix[10] = matrix[15] = 1;
      matrix[12] = x;
      return { ...cube, modelIndex, indices: i === 2 ? meshes[0].indices : cube.indices, instanceData: matrix.buffer };
    });
    const entityMap = new Map([[2, templates.map((_, templateIndex) => ({ templateIndex, byteOffset: 0 }))]]);
    const scene = { getInstancedClashSnapshot: () => ({ templates, entityMap, isSuppressed: () => false }) };
    setGlobalRendererRef({ current: { getScene: () => scene } as never });
    useViewerStore.getState().updateModel('A', { geometryResult: { ...model.geometryResult!, meshes } });
    const catalog = await buildClashCatalog(), { aabbs, objectIds } = catalog;
    const { positions, indices } = decodeCatalogElementGeometry(catalog, 0);
    assert.equal(positions[0], 10);
    const sig = await computeMeshSignature(positions, indices);
    assert.ok(Math.abs(sig.volume - 1) < 1e-12 && sig.area === 6);
    assert.deepEqual(Array.from(objectIds), [0, 1, 1, 1]);
    const packed = findDuplicateCandidatesF64(aabbs, objectIds, 0.01, 0.001, false, 0.9, 0.99);
    const first = meshes[0].positions;
    let reads = 0;
    Object.defineProperty(meshes[0], 'positions', { get() { reads++; return first; } });
    const hits = await refineDuplicateCandidates(catalog, aabbs, packed);
    assert.equal(reads, 1);
    assert.deepEqual(hits?.map(c => [c.b.key.split(':inst:')[1], c.severity]), [['0:0', 'major'], ['2:0', 'minor']]);
    const scan = new AbortController(), triples = new Uint32Array(300_000 * 3);
    for (let i = 0; i < triples.length; i += 3) triples.set([0, 1, 1], i);
    const pending = refineDuplicateCandidates(catalog, aabbs, triples, scan.signal);
    scan.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    t.mock.method(catalog.exclusions, 'isExcluded').mock.mockImplementationOnce(() => {
      releaseCpuMeshBuffers([meshes[1]]); // Second pair, after the shared multipart row was signed.
      return false;
    }, 1);
    assert.equal(await refineDuplicateCandidates(catalog, aabbs, packed), null);
  });

  it('reports duplicate refusals without fallback and retries CSP-blocked workers on the main thread', async t => {
    const prevWorker = globalThis.Worker, prevRenderer = getGlobalRenderer();
    const snapshot = { templates: [], entityMap: new Map(), isSuppressed: () => false };
    const mockScene = { getInstancedClashSnapshot: t.mock.fn(() => snapshot), getAllInstancedMeshData: t.mock.fn(() => []) };
    let attempts = 0;
    (globalThis as { Worker: unknown }).Worker = class BlockedWorker { constructor() { attempts++; throw new DOMException('CSP blocked worker', 'SecurityError'); } };
    setGlobalRendererRef({ current: { getScene: () => mockScene } as never });
    try {
      const det = createClashDetection({ runEpochRef: { current: 0 }, runAbortRef: { current: null }, discardSolidPresentation: () => {} });
      for (const empty of [true, false]) {
        await seedCoincidentWalls(1, empty ? 0 : 2);
        const { models, clashRunSeq } = useViewerStore.getState();
        if (!empty) mockScene.getInstancedClashSnapshot.mock.mockImplementationOnce(() => {
          queueMicrotask(() => releaseCpuMeshBuffers([models.get('A')!.geometryResult!.meshes[1]]));
          return snapshot;
        });
        await det.runDuplicates();
        const state = useViewerStore.getState();
        assert.match(state.clashError ?? '', empty ? /No model geometry/ : /geometry was unavailable.*Try again or reload/);
        assert.deepEqual([state.clashErrorKind, state.clashRunning, state.clashRunSeq, state.clashResult], ['unavailable', false, clashRunSeq, null]);
        assert.equal(attempts + mockScene.getAllInstancedMeshData.mock.callCount(), 0);
      }
      await seedCoincidentWalls(1);
      for (const scan of [det.runDuplicates, det.runAll]) {
        useViewerStore.getState().clearClash();
        const before = attempts;
        await scan();
        assert.ok(attempts > before);
        assert.equal(useViewerStore.getState().clashError, null);
        assert.equal(useViewerStore.getState().clashResult?.clashes.length, 1);
      }
      assert.equal(clashElementCache.current.size, 2);
      useViewerStore.getState().clearClash(); assert.equal(clashElementCache.current.size, 0);
    } finally {
      (globalThis as { Worker: unknown }).Worker = prevWorker; setGlobalRendererRef({ current: prevRenderer });
      useViewerStore.setState({ models: new Map() });
    }
  });
});
