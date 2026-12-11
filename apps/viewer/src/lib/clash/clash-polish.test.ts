/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  findDuplicates,
  sortClashes,
  summarizeClashes,
  type Clash,
  type ClashElement,
  type ClashResult,
  type ClashSortBy,
} from '@ifc-lite/clash';
import { useViewerStore } from '@/store';
import { deriveGroups, getPresortedClashes } from '@/store/slices/clash-result-projection';
import { resolveClashSelectionForFrame } from '@/components/viewer/viewport-render-options';
import { CLASH_COLOR_A } from './clash-colors';
import { createClashFocus } from './clash-native-focus';
import { findDuplicateCandidatesF64 } from './clash-dup-sweep';
import { resolveClashElementOnDemand } from './clash-focus-resolve';
import { prepareClashPublishAsync } from './clash-publish-prep';
import { typePairExclusion } from './exclusions';

function makeClash(i: number): Clash {
  const severities = ['critical', 'major', 'minor', 'info'] as const;
  const tags = ['IfcPipeSegment', 'IfcBeam', 'IfcDuctSegment', 'IfcWall'] as const;
  const x = (i % 15) * 0.4, y = Math.floor(i / 15) * 2.5;
  return {
    id: `clash-${String(i).padStart(4, '0')}`,
    a: { model: 'm1', key: `G-A-${i}`, ref: 100 + i * 2, tag: tags[i % tags.length] },
    b: { model: 'm1', key: `G-B-${i}`, ref: 101 + i * 2, tag: tags[(i + 1) % tags.length] },
    rule: i % 3 === 0 ? 'mep-struct' : 'all-clashes', status: 'hard',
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
    useViewerStore.getState().clearClash();
    useViewerStore.getState().clearEntitySelection();
    useViewerStore.getState().clearClashExclusions();
    useViewerStore.setState({ pendingColorUpdates: null });
  });

  it('findDuplicateCandidatesF64 matches findDuplicates pairs on touching, NaN, and multi-part inputs', () => {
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
    const gotRefs = new Set<string>();
    for (let k = 0; k < packed.length; k += 3) {
      const ra = boxes[packed[k]].ref, rb = boxes[packed[k + 1]].ref;
      gotRefs.add(`${Math.min(ra, rb)}:${Math.max(ra, rb)}`);
    }
    const expRefs = new Set(expected.clashes.map((c) => `${Math.min(c.a.ref, c.b.ref)}:${Math.max(c.a.ref, c.b.ref)}`));
    assert.deepEqual(gotRefs, expRefs);
  });

  it('prepareClashPublishAsync matches deriveGroups & sortClashes bit-for-bit and honors stale-rule guards', async () => {
    const clashes = Array.from({ length: 160 }, (_, i) => makeClash(i));
    const raw: ClashResult = {
      clashes,
      summary: summarizeClashes(clashes),
      rulesRun: [{ id: 'mep-struct', name: 'MEP vs Struct', a: 'IfcPipeSegment', b: 'IfcBeam', mode: 'hard' }],
      settings: { tolerance: 0.002, excludeVoidsAndHosts: true },
    };
    const rules = [typePairExclusion('IfcPipeSegment', 'IfcBeam')];
    for (const sortBy of ['severity', 'depth', 'distance'] as ClashSortBy[]) {
      const prep = await prepareClashPublishAsync(raw, rules, 1.5, sortBy);
      const sync = deriveGroups({ clashGroups: null, clashGroupsKind: null }, raw, rules, 1.5, true);
      assert.deepEqual(prep.clashResult, sync.clashResult);
      assert.deepEqual(prep.clashGroups, sync.clashGroups);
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

  it('highlightAll GPU-tints clashing IDs and viewport selection strips them before & after color flush (0 hydration)', () => {
    const c0 = makeClash(0);
    const c1 = makeClash(1);
    const raw: ClashResult = {
      clashes: [c0, c1],
      summary: summarizeClashes([c0, c1]),
      rulesRun: [],
      settings: { tolerance: 0.002, excludeVoidsAndHosts: true },
    };
    useViewerStore.setState({
      models: new Map(),
      fromGlobalId: (gid) => ({ modelId: 'm1', expressId: gid }),
      resolveGlobalIdInModel: (modelId, gid) => ({ modelId, expressId: gid }),
    });
    useViewerStore.getState().setClashResult(raw);

    const focus = createClashFocus({ installClashIsolation: () => {}, installClashGhost: () => {} });
    focus.highlightAll();

    const s = useViewerStore.getState();
    const expectedIds = [c0.a.ref, c0.b.ref, c1.a.ref, c1.b.ref];
    assert.equal(s.clashHighlightColors?.size, expectedIds.length);
    for (const id of expectedIds) {
      assert.deepEqual(s.clashHighlightColors?.get(id), CLASH_COLOR_A);
      assert.deepEqual(s.pendingColorUpdates?.get(id), CLASH_COLOR_A);
    }

    // Frame 1 (before useColorOverlaySync flushes): sceneColors is null, pendingColorUpdates holds the tint.
    const preFlush = resolveClashSelectionForFrame(
      { selectedId: expectedIds[0], selectedIds: new Set(expectedIds) },
      s.clashHighlightColors,
      null,
      s.pendingColorUpdates,
    );
    assert.equal(preFlush.selectedId, null);
    assert.equal(preFlush.selectedIds.size, 0);

    // Frame 2 (after flush): pendingColorUpdates is null, sceneColors holds the applied tint (memoized O(1)).
    const applied = new Map(s.clashHighlightColors!);
    const postFlush1 = resolveClashSelectionForFrame(
      { selectedId: expectedIds[0], selectedIds: new Set(expectedIds) },
      s.clashHighlightColors,
      applied,
      null,
    );
    assert.equal(postFlush1.selectedId, null);
    assert.equal(postFlush1.selectedIds.size, 0);

    // Explicit empty pendingColorUpdates clear signal must NOT fall back to stale sceneColors.
    const cleared = resolveClashSelectionForFrame(
      { selectedId: expectedIds[0], selectedIds: new Set(expectedIds) },
      s.clashHighlightColors, applied, new Map(),
    );
    assert.equal(cleared.selectedId, expectedIds[0]);
    assert.equal(cleared.selectedIds.size, expectedIds.length);

    // On-demand focus converts engineering Z-up placement [0, 10, 5] into render Y-up [0, 5, -10].
    const prevPlacement = useViewerStore.getState().modelPlacement;
    useViewerStore.setState({
      models: new Map([['m-placed', {
        id: 'm-placed',
        geometryResult: { meshes: [{ expressId: 42, positions: new Float32Array([1, 2, 3, 2, 2, 3, 1, 3, 3]), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1] }] },
      } as never]]),
      modelPlacement: { ...prevPlacement, placements: new Map([['m-placed', { translation: [0, 10, 5], rotation: { angle: 0, pivot: [0, 0, 0] }, locked: false }]]) },
    });
    const focused = resolveClashElementOnDemand({ model: 'm-placed', key: 'G42', ref: 42, tag: 'IfcWall' });
    assert.deepEqual(Array.from(focused!.positions.slice(0, 3)), [1, 7, -7]);
    useViewerStore.setState({ models: new Map(), modelPlacement: prevPlacement });
  });
});
