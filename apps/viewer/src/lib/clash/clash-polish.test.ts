/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  findDuplicates, sortClashes, summarizeClashes,
  type Clash, type ClashElement, type ClashResult, type ClashSortBy,
} from '@ifc-lite/clash';
import { applyFederationOffsetToMesh } from '@/hooks/ingest/federationOffset';
import { useViewerStore } from '@/store';
import { getGlobalRenderer, setGlobalRendererRef } from '@/hooks/useBCF';
import { deriveGroups, getPresortedClashes } from '@/store/slices/clash-result-projection';
import { resolveClashSelectionForFrame } from '@/components/viewer/viewport-render-options';
import { CLASH_COLOR_A } from './clash-colors';
import { createClashDetection } from './clash-native-detection';
import { createClashFocus } from './clash-native-focus';
import { findDuplicateCandidatesF64 } from './clash-dup-sweep';
import { coincidentObjects, computeMeshSignature, sameShape } from './clash-duplicates-worker';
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
    a: { model: 'm1', key: `G-A-${i}`, ref: 100 + i * 2, tag: tags[kind % tags.length] },
    b: { model: 'm1', key: `G-B-${i}`, ref: 101 + i * 2, tag: tags[(kind + 1) % tags.length] },
    rule: kind % 3 === 0 ? 'mep-struct' : 'all-clashes', status: 'hard',
    distance: -((i % 17) * 0.01 + 0.005), distanceKind: 'mesh',
    point: [x, y, (i % 5) * 0.2], bounds: { min: [x - 0.1, y - 0.1, 0], max: [x + 0.1, y + 0.1, 0.2] },
    severity: severities[i % severities.length],
  };
}

function boxPositions(min: [number, number, number], max: [number, number, number]): Float32Array {
  return new Float32Array([min[0], min[1], min[2], max[0], max[1], max[2], max[0], min[1], min[2]]);
}

describe('clash 1 GB worker dupSweep + Phase 2 publish & highlightAll polish', () => {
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
    const elements: ClashElement[] = boxes.map((b, i) => ({
      model: 'm1', key: `K-${b.ref}`, ref: b.ref, tag: 'IfcWall',
      positions: boxPositions(b.min, b.max), indices: new Uint32Array([0, 1, 2]),
      bounds: i === 4 ? { min: [NaN, 0, 0], max: [1, 1, 1] } : { min: b.min, max: b.max },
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
    assert.deepEqual(await coincidentObjects(packed, objIds), new Set([10, 11]));

    // Shape-signature parity with `shape-signature.ts`: NaN/Infinity fail closed, small areas/volumes
    // aren't gated by 1e-6 cutoffs, and an unreferenced NaN vertex 0 never poisons valid triangles.
    assert.equal(sameShape({ area: 1, volume: NaN }, { area: 1, volume: 1 }), false);
    assert.equal(sameShape({ area: 1, volume: Infinity }, { area: 1, volume: 1 }), false);
    assert.equal(sameShape({ area: Infinity, volume: 1 }, { area: Infinity, volume: 1 }), false);
    assert.equal(sameShape({ area: 1e-8, volume: 0 }, { area: 1e-8, volume: 0 }), true);
    assert.equal(sameShape({ area: 1e-3, volume: 5e-7 }, { area: 1e-3, volume: 0 }), false);
    const sig = await computeMeshSignature(new Float32Array([NaN, NaN, NaN, 0, 0, 0, 2, 0, 0, 0, 2, 0]), new Uint32Array([1, 2, 3]));
    assert.equal(sig.area, 2);
    assert.equal(sig.volume, 0);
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
    const store = useViewerStore.getState();
    const prepMatch = await prepareClashPublishAsync(raw, store.clashExclusions, store.clashClusterEpsilon, 'severity');
    store.setClashResult(raw, prepMatch);
    assert.strictEqual(useViewerStore.getState().clashGroups, prepMatch.clashGroups);
    store.setClashClusterEpsilon(3.0);
    const stalePrep = await prepareClashPublishAsync(raw, useViewerStore.getState().clashExclusions, 1.5, 'severity');
    useViewerStore.getState().setClashResult(raw, stalePrep);
    assert.notStrictEqual(useViewerStore.getState().clashGroups, stalePrep.clashGroups);
  });

  it('preserves large connected group metadata and cancels candidate scans and late merges (#13286)', async () => {
    const clashes = Array.from({ length: 10001 }, (_, i): Clash => ({
      ...makeClash(i, 3), id: `墙-🚧-${10001 - i}`, point: [i, 0, 0],
    }));
    const raw = { clashes, summary: summarizeClashes(clashes), rulesRun: [], settings: { tolerance: 0.002, excludeVoidsAndHosts: true } };
    const prep = await prepareClashPublishAsync(raw, [], 1.5, 'severity');
    assert.equal(prep.clashGroups?.[0].members.length, clashes.length);
    assert.deepEqual(prep.clashGroups, deriveGroups({ clashGroups: null, clashGroupsKind: null }, raw, [], 1.5, true).clashGroups);
    const tied = clashes.slice(0, 4097);
    assert.deepEqual(await mergeSortAsync(tied, () => 0), tied);
    const scan = new AbortController(), merge = new AbortController();
    const triples = new Uint32Array(300_000 * 3);
    for (let i = 0; i < triples.length; i += 3) triples.set([0, 1, 1], i);
    const pending = coincidentObjects(triples, new Uint32Array([10, 11]), scan.signal);
    scan.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    await assert.rejects(mergeSortAsync(Array.from({ length: 8192 }, (_, i) => i), (a, b) => {
      if (a === 0 && b === 4096) merge.abort(); // first comparison of the final merge
      return a - b;
    }, merge.signal), { name: 'AbortError' });
  });

  it('cancels a dense grid before the next outer slice (#13286)', async t => {
    const controller = new AbortController();
    let reads = 0, now = 0;
    t.mock.method(performance, 'now', () => now);
    const clashes = Array.from({ length: 200 }, (_, i) => ({
      ...makeClash(i, 3), get point(): Clash['point'] {
        if (++reads === 202) { now = 3; controller.abort(); } // after range validation, inside the dense slice
        return [0, 0, 0];
      },
    }));
    const raw = { clashes, summary: summarizeClashes(clashes), rulesRun: [], settings: { tolerance: 0.002, excludeVoidsAndHosts: true } };
    await assert.rejects(prepareClashPublishAsync(raw, [], 1.5, 'severity', { signal: controller.signal }), { name: 'AbortError' });
    assert.ok(reads < 400, 'cancel before visiting every point a second time');
  });

  it('highlightAll GPU-tints clashing IDs, layers over lensAppliedColors, and strips selection (0 hydration)', () => {
    const c0 = makeClash(0), c1 = makeClash(1);
    const raw: ClashResult = { clashes: [c0, c1], summary: summarizeClashes([c0, c1]), rulesRun: [], settings: { tolerance: 0.002, excludeVoidsAndHosts: true } };
    const { fromGlobalId: prevFrom, resolveGlobalIdInModel: prevResolve, lensAppliedColors: prevLens } = useViewerStore.getState();
    const lensColor: [number, number, number, number] = [0.1, 0.8, 0.2, 1];
    useViewerStore.setState({
      models: new Map(),
      lensAppliedColors: new Map([[99, lensColor], [c0.a.ref, [0, 0, 1, 1]]]),
      fromGlobalId: (gid) => ({ modelId: 'm1', expressId: gid }),
      resolveGlobalIdInModel: (modelId, gid) => ({ modelId, expressId: gid }),
    });
    try {
      useViewerStore.getState().setClashResult(raw);
      createClashFocus({ installClashIsolation: () => {}, installClashGhost: () => {} }).highlightAll();

      const s = useViewerStore.getState();
      const expectedIds = [c0.a.ref, c0.b.ref, c1.a.ref, c1.b.ref];
      assert.equal(s.clashHighlightColors?.size, expectedIds.length);
      assert.deepEqual(s.pendingColorUpdates?.get(99), lensColor);
      for (const id of expectedIds) {
        assert.deepEqual(s.clashHighlightColors?.get(id), CLASH_COLOR_A);
        assert.deepEqual(s.pendingColorUpdates?.get(id), CLASH_COLOR_A);
      }
      // Pre-flush, post-flush, and explicit empty-map clear signal handling.
      const preFlush = resolveClashSelectionForFrame({ selectedId: expectedIds[0], selectedIds: new Set(expectedIds) }, s.clashHighlightColors, null, s.pendingColorUpdates);
      assert.equal(preFlush.selectedId, null);
      assert.equal(preFlush.selectedIds.size, 0);
      const applied = new Map(s.pendingColorUpdates!);
      const postFlush = resolveClashSelectionForFrame({ selectedId: expectedIds[0], selectedIds: new Set(expectedIds) }, s.clashHighlightColors, applied, null);
      assert.equal(postFlush.selectedId, null);
      assert.equal(postFlush.selectedIds.size, 0);
      const cleared = resolveClashSelectionForFrame({ selectedId: expectedIds[0], selectedIds: new Set(expectedIds) }, s.clashHighlightColors, applied, new Map());
      assert.equal(cleared.selectedId, expectedIds[0]);
      assert.equal(cleared.selectedIds.size, expectedIds.length);
    } finally {
      useViewerStore.setState({ fromGlobalId: prevFrom, resolveGlobalIdInModel: prevResolve, lensAppliedColors: prevLens });
    }

    // On-demand focus: engineering Z-up -> render Y-up placement, instanced miss stays null (no flat fallback),
    // and overlapping local/global ranges resolve by published mesh ID (#13286).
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

  it('falls back to main-thread detection when Worker creation is CSP-blocked and clearClash empties clashElementCache', async () => {
    const prevWorker = globalThis.Worker, prevRenderer = getGlobalRenderer();
    const box = (expressId: number) => ({
      expressId, ifcType: 'IfcWall', color: [1, 1, 1, 1], normals: new Float32Array(24),
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1]),
      indices: new Uint32Array([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 2, 3, 7, 2, 7, 6, 1, 2, 6, 1, 6, 5, 3, 0, 4, 3, 4, 7]),
    });
    const ifcDataStore = {
      entities: { count: 2, expressId: new Uint32Array([1, 2]), getTypeName: () => 'IfcWall', getGlobalId: (id: number) => `G-${id}`, getName: (id: number) => `W${id}` },
      relationships: { getRelated: () => [] }, spatialHierarchy: null,
    };
    const mockScene = { getInstancedClashSnapshot: () => ({ templates: [], entityMap: new Map(), isSuppressed: () => false }), getAllInstancedMeshData: () => [] };
    (globalThis as { Worker: unknown }).Worker = class BlockedWorker { constructor() { throw new DOMException('CSP blocked worker', 'SecurityError'); } };
    setGlobalRendererRef({ current: { getScene: () => mockScene } as never });
    useViewerStore.setState({ models: new Map([['m-csp', { id: 'm-csp', name: 'csp.ifc', idOffset: 0, maxExpressId: 2, ifcDataStore, geometryResult: { meshes: [box(1), box(2)] } } as never]]) });
    try {
      const det = createClashDetection({ runEpochRef: { current: 0 }, runAbortRef: { current: null }, discardSolidPresentation: () => {} });
      await det.runDuplicates();
      assert.equal(useViewerStore.getState().clashError, null); assert.equal(useViewerStore.getState().clashResult?.clashes.length, 1);
      await det.runAll();
      assert.equal(useViewerStore.getState().clashError, null); assert.equal(useViewerStore.getState().clashResult?.clashes.length, 1);
      assert.equal(clashElementCache.current.size, 2);
      useViewerStore.getState().clearClash(); assert.equal(clashElementCache.current.size, 0);
    } finally {
      (globalThis as { Worker: unknown }).Worker = prevWorker; setGlobalRendererRef({ current: prevRenderer });
      useViewerStore.setState({ models: new Map() });
    }
  });
});
