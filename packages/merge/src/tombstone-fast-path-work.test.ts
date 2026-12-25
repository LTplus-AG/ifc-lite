/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Work-counting regression tests for the tombstone-aware prefix projection.
 *
 * Counts `stableHash` calls through `@ifc-lite/diff` (observable seam, no
 * wall-clock assertions) on a 500-entity model whose history contains a
 * deleted entity. On `main`, `projectStackStates` returns `null` whenever
 * any layer carries `ifclite::deleted`, forcing full extraction and hashing
 * of all ~500 entities on every side (~2,000–3,000 hash calls). With the
 * tombstone-aware projection, work scales with the touched entities only.
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IfcxFile, IfcxNode } from '@ifc-lite/ifcx';
import { IFCLITE_ATTR } from '@ifc-lite/ifcx';

let hashCalls = 0;

vi.mock('@ifc-lite/diff', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@ifc-lite/diff')>();
  return {
    ...actual,
    stableHash: (value: string): string => {
      hashCalls += 1;
      return actual.stableHash(value);
    },
  };
});

const { initDiff } = await import('@ifc-lite/diff');
const { applyNodeCow, entityFor, extractStackState, projectStackStates } = await import('./component-state.js');
const { planFromStates, planThreeWayMerge } = await import('./three-way.js');
const { planRebase } = await import('./rebase.js');
const { diffLayerStacks, diffStackStates } = await import('./state-diff.js');
const { buildInverseOps, buildRevertLayer } = await import('./inverse.js');

beforeAll(async () => {
  await initDiff();
});

beforeEach(() => {
  hashCalls = 0;
});

const CLASS = 'bsi::ifc::class';
const FIRE = 'bsi::ifc::v5a::Pset_FireSafety::FireRating';
const STATUS = 'bsi::ifc::v5a::Pset_WallCommon::Status';

function makeLayer(data: IfcxNode[], id: string): IfcxFile {
  return {
    header: {
      id,
      ifcxVersion: 'ifcx_alpha',
      dataVersion: '1.0.0',
      author: 'test',
      timestamp: '2026-06-10T00:00:00Z',
    },
    imports: [],
    schemas: {},
    data,
  };
}

function buildModelWithDelete(entityCount: number): {
  ancestor: IfcxFile[];
  ours: IfcxFile[];
  theirs: IfcxFile[];
  oursEdit: IfcxFile;
  theirsEdit: IfcxFile;
} {
  const storeyChildren: Record<string, string> = {};
  const baseNodes: IfcxNode[] = [];
  for (let i = 0; i < entityCount; i++) {
    storeyChildren[`Wall${i}`] = `e-${i}`;
    baseNodes.push({
      path: `e-${i}`,
      attributes: {
        [CLASS]: { code: 'IfcWall', uri: 'u' },
        [FIRE]: 'REI60',
        [STATUS]: 'EXISTING',
      },
    });
  }
  baseNodes.push({
    path: 'storey-0',
    attributes: { [CLASS]: { code: 'IfcBuildingStorey', uri: 'u' } },
    children: storeyChildren,
  });

  const base = makeLayer(baseNodes, 'base');
  const del = makeLayer([{ path: 'e-0', attributes: { [IFCLITE_ATTR.DELETED]: true } }], 'del-0');
  const ancestor = [base, del];
  const oursEdit = makeLayer([{ path: 'e-250', attributes: { [FIRE]: 'REI90' } }], 'ours-edit');
  const theirsEdit = makeLayer([{ path: 'e-251', attributes: { [FIRE]: 'REI120' } }], 'theirs-edit');
  return {
    ancestor,
    ours: [...ancestor, oursEdit],
    theirs: [...ancestor, theirsEdit],
    oursEdit,
    theirsEdit,
  };
}

describe('tombstone-aware fast path work bounds (no full-model extraction or hashing)', () => {
  const ENTITY_COUNT = 500;
  const fixture = buildModelWithDelete(ENTITY_COUNT);

  it('projectStackStates stays active on tombstone-bearing histories and materializes only touched paths', () => {
    const projected = projectStackStates(fixture.ancestor, [fixture.oursEdit], [fixture.theirsEdit]);
    expect(projected).not.toBeNull();
    expect(projected?.a.size).toBeLessThanOrEqual(5);
    expect(projected?.o.size).toBeLessThanOrEqual(5);
    expect(projected?.t.size).toBeLessThanOrEqual(5);
  });

  it('planThreeWayMerge hashes only touched components when ancestor has tombstones', () => {
    const plan = planThreeWayMerge({
      ancestor: fixture.ancestor,
      ours: fixture.ours,
      theirs: fixture.theirs,
    });
    const calls = hashCalls;
    // Reference check (runs after capturing work count).
    const ref = planFromStates(
      extractStackState(fixture.ancestor),
      extractStackState(fixture.ours),
      extractStackState(fixture.theirs)
    );
    expect(plan).toEqual(ref);
    expect(calls).toBeLessThan(30);
  });

  it('planRebase hashes only touched components when oldBase has tombstones', () => {
    const rebased = planRebase({
      candidate: fixture.theirsEdit,
      oldBase: fixture.ancestor,
      newBase: fixture.ours,
    });
    const calls = hashCalls;
    expect(rebased.plan.conflicts).toEqual([]);
    expect(rebased.plan.autoOps).toHaveLength(1);
    expect(calls).toBeLessThan(30);
  });

  it('diffLayerStacks hashes only touched components on a shared prefix with tombstones', () => {
    const diff = diffLayerStacks(fixture.ancestor, fixture.ours);
    const calls = hashCalls;
    const ref = diffStackStates(extractStackState(fixture.ancestor), extractStackState(fixture.ours));
    expect(diff).toEqual(ref);
    expect(calls).toBeLessThan(30);
  });

  it('buildRevertLayer hashes only touched components when base has tombstones', () => {
    const author = { kind: 'human' as const, principal: 'tester' };
    const rev = buildRevertLayer({
      base: fixture.ancestor,
      layer: fixture.oursEdit,
      author,
      created: '2026-06-10T00:00:00Z',
    });
    const calls = hashCalls;
    const refOps = buildInverseOps(
      extractStackState(fixture.ancestor),
      extractStackState([...fixture.ancestor, fixture.oursEdit])
    );
    expect(rev.ops).toEqual(refOps);
    expect(calls).toBeLessThan(30);
  });

  it('adding a child to a live parent with 500 children avoids hashing all children in every direction (ours, theirs, both, diff, revert)', () => {
    const addChildOurs = makeLayer(
      [
        { path: 'storey-0', children: { NewWallOurs: 'e-new-o' } },
        { path: 'e-new-o', attributes: { [CLASS]: { code: 'IfcWall', uri: 'u' }, [FIRE]: 'REI60' } },
      ],
      'add-child-ours'
    );
    const addChildTheirs = makeLayer(
      [
        { path: 'storey-0', children: { NewWallTheirs: 'e-new-t' } },
        { path: 'e-new-t', attributes: { [CLASS]: { code: 'IfcWall', uri: 'u' }, [FIRE]: 'REI60' } },
      ],
      'add-child-theirs'
    );
    const projected = projectStackStates(fixture.ancestor, [addChildOurs], [fixture.theirsEdit]);
    expect(projected).not.toBeNull();
    expect(projected?.a.size).toBeLessThanOrEqual(5);

    // 1) ours adds a child
    hashCalls = 0;
    const planOurs = planThreeWayMerge({
      ancestor: fixture.ancestor,
      ours: [...fixture.ancestor, addChildOurs],
      theirs: fixture.theirs,
    });
    const oursCalls = hashCalls;
    expect(planOurs).toEqual(
      planFromStates(
        extractStackState(fixture.ancestor),
        extractStackState([...fixture.ancestor, addChildOurs]),
        extractStackState(fixture.theirs)
      )
    );
    expect(oursCalls).toBeLessThan(30);

    // 2) theirs adds a child
    hashCalls = 0;
    const planTheirs = planThreeWayMerge({
      ancestor: fixture.ancestor,
      ours: fixture.ours,
      theirs: [...fixture.ancestor, addChildTheirs],
    });
    const theirsCalls = hashCalls;
    expect(planTheirs).toEqual(
      planFromStates(
        extractStackState(fixture.ancestor),
        extractStackState(fixture.ours),
        extractStackState([...fixture.ancestor, addChildTheirs])
      )
    );
    expect(theirsCalls).toBeLessThan(30);

    // 3) both ours and theirs add different children on the same 500-child parent
    hashCalls = 0;
    const planBoth = planThreeWayMerge({
      ancestor: fixture.ancestor,
      ours: [...fixture.ancestor, addChildOurs],
      theirs: [...fixture.ancestor, addChildTheirs],
    });
    const bothCalls = hashCalls;
    expect(planBoth).toEqual(
      planFromStates(
        extractStackState(fixture.ancestor),
        extractStackState([...fixture.ancestor, addChildOurs]),
        extractStackState([...fixture.ancestor, addChildTheirs])
      )
    );
    expect(bothCalls).toBeLessThan(30);

    // 4) diffLayerStacks adds a child
    hashCalls = 0;
    const diff = diffLayerStacks(fixture.ancestor, [...fixture.ancestor, addChildOurs]);
    const diffCalls = hashCalls;
    expect(diff).toEqual(
      diffStackStates(extractStackState(fixture.ancestor), extractStackState([...fixture.ancestor, addChildOurs]))
    );
    expect(diffCalls).toBeLessThan(30);

    // 5) buildRevertLayer reverts adding a child
    const author = { kind: 'human' as const, principal: 'tester' };
    hashCalls = 0;
    const rev = buildRevertLayer({
      base: fixture.ancestor,
      layer: addChildOurs,
      author,
      created: '2026-06-10T00:00:00Z',
    });
    const revCalls = hashCalls;
    expect(rev.ops).toEqual(
      buildInverseOps(extractStackState(fixture.ancestor), extractStackState([...fixture.ancestor, addChildOurs]))
    );
    expect(revCalls).toBeLessThan(30);
  });

  it('copies a shared property set once per side, however many of its properties a layer sets', () => {
    const shared: Record<string, unknown> = { [FIRE]: 'REI60' };
    const entity = entityFor(new Map(), 'w');
    entity.components.set('pset:Pset_FireSafety', shared);
    const owned = new WeakSet<object>();
    const attributes = Object.fromEntries(
      Array.from({ length: 50 }, (_, i) => [`bsi::ifc::v5a::Pset_FireSafety::P${i}`, i])
    );
    applyNodeCow(entity, { path: 'w', attributes }, owned);
    const first = entity.components.get('pset:Pset_FireSafety');
    applyNodeCow(entity, { path: 'w', attributes }, owned);

    expect(entity.components.get('pset:Pset_FireSafety')).toBe(first);
    expect(Object.keys(first ?? {})).toHaveLength(51);
    expect(Object.keys(shared)).toEqual([FIRE]);
  });
});
