/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Differential fuzz: `planThreeWayMerge`, `planRebase`, `diffLayerStacks`,
 * and `buildRevertLayer` (tombstone-aware prefix projection when eligible)
 * must produce the EXACT same output — including op, conflict, and result
 * array order — as full `extractStackState` fed to the reference planners
 * on every randomly generated and edge-case scenario.
 */

import { initDiff } from '@ifc-lite/diff';
import { beforeAll, describe, expect, it } from 'vitest';
import type { IfcxFile, IfcxNode } from '@ifc-lite/ifcx';
import { IFCLITE_ATTR } from '@ifc-lite/ifcx';
import { planFromStates, planThreeWayMerge } from './three-way.js';
import { planRebase } from './rebase.js';
import { diffLayerStacks, diffStackStates } from './state-diff.js';
import { buildInverseOps, buildRevertLayer } from './inverse.js';
import { applyResolutions, opsToNodes } from './merge-layer.js';
import { extractStackState, type StackState } from './component-state.js';
import type { MergePlan } from './types.js';

// #8042: these tests call synchronous hashing/merge APIs directly.
beforeAll(async () => { await initDiff(); });

const CLASS = 'bsi::ifc::class';
const FIRE = 'bsi::ifc::v5a::Pset_FireSafety::FireRating';
const ACOUSTIC = 'bsi::ifc::v5a::Pset_Acoustics::SoundRating';
const SLOTS = ['Part', 'Alt', 'Opening', 'Extra'];
const AUTHOR = { kind: 'human' as const, principal: 'fuzz' };

function layer(data: IfcxNode[], id: string): IfcxFile {
  return {
    header: { id, ifcxVersion: 'ifcx_alpha', dataVersion: '1.0.0', author: 'fuzz', timestamp: '2026-06-10T00:00:00Z' },
    imports: [],
    schemas: {},
    data,
  };
}

function lcg(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function referencePlan(ancestor: readonly IfcxFile[], ours: readonly IfcxFile[], theirs: readonly IfcxFile[]): MergePlan {
  return planFromStates(
    extractStackState(ancestor),
    extractStackState(ours),
    extractStackState(theirs)
  );
}

function serializeState(state: StackState) {
  return [...state.entries()].map(([path, e]) => [
    path,
    {
      deleted: e.deleted,
      explicitDeleted: e.explicitDeleted,
      components: [...e.components.entries()],
      children: [...e.children.entries()],
      inherits: [...e.inherits.entries()],
    },
  ]);
}

function applyAll(ours: readonly IfcxFile[], plan: MergePlan, choice: 'ours' | 'theirs') {
  const applied = applyResolutions(
    plan,
    plan.conflicts.map((c) => ({
      path: c.path,
      ...(c.componentKey !== undefined ? { componentKey: c.componentKey } : {}),
      choice,
    }))
  );
  expect(applied.unresolved).toEqual([]);
  return serializeState(extractStackState([...ours, layer(opsToNodes([...plan.autoOps, ...applied.ops]), `m-${choice}`)]));
}

function randomNode(rand: () => number, path: string, tag: string, entityCount: number, allowDeletes: boolean): IfcxNode {
  const node: IfcxNode = { path };
  const attrs: Record<string, unknown> = {};
  let hasAttrs = false;

  // Attributes: mix of live values, nulls, and multi-attribute opinions.
  if (rand() < 0.55) {
    const k = 1 + Math.floor(rand() * 3);
    for (let i = 0; i < k; i++) {
      const pick = Math.floor(rand() * 4);
      if (pick === 0) attrs[FIRE] = rand() < 0.35 ? null : `${tag}-fire-${i}`;
      else if (pick === 1) attrs[ACOUSTIC] = rand() < 0.35 ? null : `${tag}-ac-${i}`;
      else if (pick === 2) attrs[CLASS] = rand() < 0.3 ? null : { code: 'IfcWall', uri: 'u' };
      else attrs['custom::a'] = rand() < 0.35 ? null : { v: Math.floor(rand() * 3) };
    }
    hasAttrs = true;
  }

  // Delete opinions: true, false, plus non-boolean values (null, strings).
  if (allowDeletes && rand() < 0.28) {
    const delChoices: unknown[] = [true, true, false, null, 'deleted'];
    attrs[IFCLITE_ATTR.DELETED] = delChoices[Math.floor(rand() * delChoices.length)];
    hasAttrs = true;
  }
  if (hasAttrs) node.attributes = attrs;

  // Children: single or multi-slot, explicitly covering null+new in both orders.
  if (rand() < 0.42) {
    const children: Record<string, string | null> = {};
    const mode = rand();
    if (mode < 0.35) {
      // Null first, then new child in the same object.
      const sNull = SLOTS[Math.floor(rand() * SLOTS.length)];
      const sNew = SLOTS[(SLOTS.indexOf(sNull) + 1) % SLOTS.length];
      children[sNull] = null;
      children[sNew] = `e-${Math.floor(rand() * entityCount)}`;
    } else if (mode < 0.65) {
      // New child first, then null in the same object.
      const sNew = SLOTS[Math.floor(rand() * SLOTS.length)];
      const sNull = SLOTS[(SLOTS.indexOf(sNew) + 1) % SLOTS.length];
      children[sNew] = `e-${Math.floor(rand() * entityCount)}`;
      children[sNull] = null;
    } else {
      const count = 1 + Math.floor(rand() * 3);
      for (let i = 0; i < count; i++) {
        const slot = SLOTS[Math.floor(rand() * SLOTS.length)];
        const r2 = rand();
        if (r2 < 0.3) children[slot] = null;
        else if (r2 < 0.4) children[slot] = `missing-${Math.floor(rand() * 4)}`;
        else children[slot] = `e-${Math.floor(rand() * entityCount)}`;
      }
    }
    node.children = children;
  }

  // Inherits: add, remove (null), and remove+re-add in one object.
  if (rand() < 0.2) {
    const r = rand();
    if (r < 0.35) node.inherits = { Type: null, Alt: `e-${Math.floor(rand() * entityCount)}` };
    else if (r < 0.7) node.inherits = { Type: `type-${Math.floor(rand() * 3)}`, Alt: null };
    else node.inherits = { Type: rand() < 0.5 ? 'type-a' : null };
  }

  if (!node.attributes && !node.children && !node.inherits) {
    return { path: `${path}-new-${tag}`, attributes: { [CLASS]: { code: 'IfcWall', uri: 'u' }, [FIRE]: tag } };
  }
  return node;
}

function adversarialScenario(seed: number, allowDeletes: boolean, layersPerSide = 2) {
  const rand = lcg(seed);
  const entityCount = 24;
  const baseNodes: IfcxNode[] = [];
  for (let i = 0; i < entityCount; i++) {
    const children: Record<string, string> = {};
    if (i < entityCount - 1 && rand() < 0.55) children.Part = `e-${i + 1}`;
    if (i < entityCount - 2 && rand() < 0.25) children.Alt = `e-${i + 2}`;
    if (rand() < 0.12) children.Opening = `e-${Math.floor(rand() * (i + 1))}`;
    if (rand() < 0.08) children.Extra = `missing-${i}`;
    baseNodes.push({
      path: `e-${i}`,
      attributes: { [CLASS]: { code: 'IfcWall', uri: 'u' }, [FIRE]: 'REI60' },
      ...(Object.keys(children).length > 0 ? { children } : {}),
    });
    if (rand() < 0.1) {
      baseNodes.push({ path: `shell-${i}`, attributes: { [FIRE]: 'tmp' } });
      baseNodes.push({ path: `shell-${i}`, attributes: { [FIRE]: null } });
    }
  }
  baseNodes.push({ path: 'e-1', attributes: { [FIRE]: 'REI90' } });

  const ancestor: IfcxFile[] = [layer(baseNodes, 'base')];
  if (allowDeletes) {
    for (let al = 0; al < 2; al++) {
      const ancDelta: IfcxNode[] = [];
      for (let i = 0; i < entityCount; i++) {
        if (rand() < 0.25) ancDelta.push(randomNode(rand, `e-${i}`, `anc-${al}`, entityCount, true));
        // Several nodes for the same path in one layer (e.g. remove then re-add inherits/children).
        if (rand() < 0.12) ancDelta.push(randomNode(rand, `e-${i}`, `anc-${al}-b`, entityCount, true));
      }
      ancestor.push(layer(ancDelta, `anc-${al}`));
    }
    if (rand() < 0.25) ancestor.push(layer([], 'anc-empty'));
  }

  const mkSide = (tag: string): IfcxFile[] => {
    const out: IfcxFile[] = [];
    for (let l = 0; l < layersPerSide; l++) {
      if (rand() < 0.15) {
        out.push(layer([], `${tag}-empty-${l}`));
        continue;
      }
      const nodes: IfcxNode[] = [];
      for (let i = 0; i < entityCount; i++) {
        if (rand() < 0.3) nodes.push(randomNode(rand, `e-${i}`, `${tag}-${l}`, entityCount, allowDeletes));
        if (rand() < 0.12) nodes.push(randomNode(rand, `e-${i}`, `${tag}-${l}-b`, entityCount, allowDeletes));
      }
      if (rand() < 0.25) {
        nodes.push({ path: `shell-${Math.floor(rand() * entityCount)}`, children: { Part: `e-${Math.floor(rand() * entityCount)}` } });
      }
      if (allowDeletes && rand() < 0.3) {
        nodes.push({ path: `e-${Math.floor(rand() * entityCount)}`, attributes: { [IFCLITE_ATTR.DELETED]: true } });
        nodes.push({ path: `e-${Math.floor(rand() * entityCount)}`, attributes: { [IFCLITE_ATTR.DELETED]: true } });
      }
      out.push(layer(nodes, `${tag}-${l}`));
    }
    return out;
  };

  const oursSuffix = mkSide('ours');
  const theirsSuffix = mkSide('theirs');
  return {
    ancestor,
    oursSuffix,
    theirsSuffix,
    ours: [...ancestor, ...oursSuffix],
    theirs: [...ancestor, ...theirsSuffix],
  };
}

describe('fast path ≡ reference (differential fuzz)', () => {
  it('tombstone-free multi-layer scenarios match the reference in exact order', () => {
    for (const seed of [1, 2, 3, 5, 8, 13, 21, 34, 55, 89]) {
      const { ancestor, ours, theirs } = adversarialScenario(seed, false, 3);
      const fast = planThreeWayMerge({ ancestor, ours, theirs });
      const reference = referencePlan(ancestor, ours, theirs);
      expect(fast, `seed ${seed}`).toEqual(reference);
      expect(diffLayerStacks(ancestor, ours), `diff seed ${seed}`).toEqual(
        diffStackStates(extractStackState(ancestor), extractStackState(ours))
      );
    }
  });

  it('tombstone/undelete/subtree/cycle/multi-parent/reparent scenarios match reference exactly across plan, diff, revert, rebase, and applied states', () => {
    // Fixed deterministic subset (full 6,000-seed sweep run out-of-band).
    for (let seed = 1; seed <= 80; seed++) {
      const { ancestor, ours, theirs, oursSuffix, theirsSuffix } = adversarialScenario(seed, true, 2);

      // 1) planThreeWayMerge (exact unsorted op & conflict order + stats)
      const fastPlan = planThreeWayMerge({ ancestor, ours, theirs });
      const refPlan = referencePlan(ancestor, ours, theirs);
      expect(fastPlan, `plan seed ${seed}`).toEqual(refPlan);

      // Applied states under both blanket resolutions on every 4th seed
      if (seed % 4 === 0) {
        expect(applyAll(ours, fastPlan, 'ours'), `apply(ours) seed ${seed}`).toEqual(applyAll(ours, refPlan, 'ours'));
        expect(applyAll(ours, fastPlan, 'theirs'), `apply(theirs) seed ${seed}`).toEqual(applyAll(ours, refPlan, 'theirs'));
      }

      // 2) Revert-orientation three-way (common prefix shorter than ancestor)
      const revTheirs = ancestor.slice(0, ancestor.length - 1);
      expect(
        planThreeWayMerge({ ancestor, ours, theirs: revTheirs }),
        `revert-orient seed ${seed}`
      ).toEqual(referencePlan(ancestor, ours, revTheirs));

      // 3) planRebase
      const candidate = theirsSuffix[theirsSuffix.length - 1];
      const oldBase = [...ancestor, ...theirsSuffix.slice(0, -1)];
      expect(planRebase({ candidate, oldBase, newBase: ours }).plan, `rebase seed ${seed}`).toEqual(
        referencePlan(oldBase, ours, [...oldBase, candidate])
      );

      // 4) diffLayerStacks (prefix->side and side->side)
      expect(diffLayerStacks(ancestor, ours), `diff(a,o) seed ${seed}`).toEqual(
        diffStackStates(extractStackState(ancestor), extractStackState(ours))
      );
      expect(diffLayerStacks(ours, theirs), `diff(o,t) seed ${seed}`).toEqual(
        diffStackStates(extractStackState(ours), extractStackState(theirs))
      );

      // 5) buildRevertLayer (exact ops order + layerId)
      const layerToRevert = oursSuffix[oursSuffix.length - 1];
      const revBase = [...ancestor, ...oursSuffix.slice(0, -1)];
      const fastRev = buildRevertLayer({ base: revBase, layer: layerToRevert, author: AUTHOR, created: '2026-06-10T00:00:00Z' });
      const refRevOps = buildInverseOps(extractStackState(revBase), extractStackState([...revBase, layerToRevert]));
      expect(fastRev.ops, `revert seed ${seed}`).toEqual(refRevOps);
    }
  });

  it('targeted edge cases: empty stacks, single entity, deep subtree delete, multi-parent order, cycles, missing parents, empty-shell revival, mass-delete escalation', () => {
    // Empty stacks & empty layers
    expect(planThreeWayMerge({ ancestor: [], ours: [], theirs: [] })).toEqual(referencePlan([], [], []));
    expect(diffLayerStacks([], [])).toEqual({ added: [], deleted: [], modified: [] });
    const emptyLayer = layer([], 'empty');
    expect(planThreeWayMerge({ ancestor: [emptyLayer], ours: [emptyLayer], theirs: [emptyLayer] })).toEqual(
      referencePlan([emptyLayer], [emptyLayer], [emptyLayer])
    );

    // Single entity deleted in ancestor, undeleted on one side, edited on the other
    const singleBase = layer([{ path: 'only', attributes: { [CLASS]: { code: 'IfcWall', uri: 'u' }, [FIRE]: 'REI60' } }], 'single');
    const singleDel = layer([{ path: 'only', attributes: { [IFCLITE_ATTR.DELETED]: true } }], 'del');
    const singleRes = layer([{ path: 'only', attributes: { [IFCLITE_ATTR.DELETED]: false } }], 'res');
    const singleEdit = layer([{ path: 'only', attributes: { [FIRE]: 'REI90' } }], 'edit');
    expect(
      planThreeWayMerge({ ancestor: [singleBase, singleDel], ours: [singleBase, singleDel, singleEdit], theirs: [singleBase, singleDel, singleRes] })
    ).toEqual(
      referencePlan([singleBase, singleDel], [singleBase, singleDel, singleEdit], [singleBase, singleDel, singleRes])
    );

    // Deep subtree (depth 6) + multi-parent diamond + 2nd deleted parent (uncle) + cycle + missing child
    const deepBase = layer(
      [
        { path: 'n0', attributes: { [CLASS]: { code: 'IfcProject', uri: 'u' } }, children: { C: 'n1' } },
        { path: 'n1', attributes: { [CLASS]: { code: 'IfcSite', uri: 'u' } }, children: { C: 'n2' } },
        { path: 'n2', attributes: { [CLASS]: { code: 'IfcBuilding', uri: 'u' } }, children: { C: 'n3', Missing: 'ghost-node' } },
        { path: 'n3', attributes: { [CLASS]: { code: 'IfcBuildingStorey', uri: 'u' } }, children: { C: 'n4' } },
        { path: 'n4', attributes: { [CLASS]: { code: 'IfcWall', uri: 'u' } }, children: { C: 'n5', Back: 'n2' } },
        { path: 'n5', attributes: { [CLASS]: { code: 'IfcDoor', uri: 'u' }, [FIRE]: 'REI60' }, children: { Self: 'n5' } },
        { path: 'uncle', attributes: { [CLASS]: { code: 'IfcZone', uri: 'u' } }, children: { C: 'n5' } },
        { path: 'shell-first', attributes: { [FIRE]: 'tmp' } },
        { path: 'shell-first', attributes: { [FIRE]: null } },
      ],
      'deep'
    );
    const ancDel = layer(
      [
        { path: 'n0', attributes: { [IFCLITE_ATTR.DELETED]: true } },
        { path: 'uncle', attributes: { [IFCLITE_ATTR.DELETED]: true } },
      ],
      'anc-del'
    );
    const oursReviveShell = layer(
      [
        { path: 'shell-first', children: { C: 'n5' } },
        { path: 'n5', attributes: { [FIRE]: 'REI90' } },
      ],
      'ours'
    );
    const theirsUndelete = layer([{ path: 'n0', attributes: { [IFCLITE_ATTR.DELETED]: false } }], 'theirs');
    expect(
      planThreeWayMerge({
        ancestor: [deepBase, ancDel],
        ours: [deepBase, ancDel, oursReviveShell],
        theirs: [deepBase, ancDel, theirsUndelete],
      })
    ).toEqual(
      referencePlan(
        [deepBase, ancDel],
        [deepBase, ancDel, oursReviveShell],
        [deepBase, ancDel, theirsUndelete]
      )
    );
    expect(diffLayerStacks([deepBase, ancDel], [deepBase, ancDel, theirsUndelete])).toEqual(
      diffStackStates(extractStackState([deepBase, ancDel]), extractStackState([deepBase, ancDel, theirsUndelete]))
    );

    // Mass-delete shadowed conflict escalation (exercises single-pass filter + Map lookup)
    const massBaseNodes: IfcxNode[] = [];
    const massOursNodes: IfcxNode[] = [];
    const massTheirsNodes: IfcxNode[] = [];
    for (let i = 0; i < 60; i++) {
      massBaseNodes.push({ path: `p-${i}`, attributes: { [CLASS]: { code: 'IfcWall', uri: 'u' } }, children: { C: `c-${i}` } });
      massBaseNodes.push({ path: `c-${i}`, attributes: { [CLASS]: { code: 'IfcDoor', uri: 'u' }, [FIRE]: 'REI60' } });
      if (i % 2 === 0) {
        massOursNodes.push({ path: `c-${i}`, attributes: { [FIRE]: 'REI90' } });
        massTheirsNodes.push({ path: `p-${i}`, attributes: { [IFCLITE_ATTR.DELETED]: true } });
      } else {
        massOursNodes.push({ path: `p-${i}`, attributes: { [IFCLITE_ATTR.DELETED]: true } });
        massTheirsNodes.push({ path: `c-${i}`, attributes: { [FIRE]: 'REI120' } });
      }
    }
    const massBase = layer(massBaseNodes, 'mass-base');
    const massOurs = [massBase, layer(massOursNodes, 'mass-ours')];
    const massTheirs = [massBase, layer(massTheirsNodes, 'mass-theirs')];
    expect(planThreeWayMerge({ ancestor: [massBase], ours: massOurs, theirs: massTheirs })).toEqual(
      referencePlan([massBase], massOurs, massTheirs)
    );
  });

  it('scanPrefixGraph keeps a new child added in the same node after removing the last child (plan)', () => {
    const l0 = layer([{ path: 'e2', children: { s1: 'e2' } }], 'l0');
    const l1 = layer(
      [
        { path: 'e2', children: { s1: null, s0: 'e0' } },
        { path: 'e0', children: { s3: 'e1' } },
      ],
      'l1'
    );
    const l2 = layer([{ path: 'e2', attributes: { [IFCLITE_ATTR.DELETED]: true } }], 'l2');
    const fast = planThreeWayMerge({ ancestor: [l0, l1], ours: [l0, l1], theirs: [l0, l1, l2] });
    const ref = referencePlan([l0, l1], [l0, l1], [l0, l1, l2]);
    expect(fast).toEqual(ref);
    expect(fast.stats.touched).toBe(2);
  });

  it('scanPrefixGraph keeps a new child added in the same node after removing the last child (buildRevertLayer)', () => {
    const b0 = layer([{ path: 'e7', children: { s3: 'e6' } }], 'b0');
    const b1 = layer([{ path: 'e7', children: { s3: null, s0: 'e4' } }], 'b1');
    const b2 = layer(
      [
        { path: 'e5', children: { s3: 'e7' } },
        { path: 'e5', attributes: { [IFCLITE_ATTR.DELETED]: true } },
      ],
      'b2'
    );
    const revTarget = layer([{ path: 'e4', inherits: { t: 'e7' } }], 'rev-target');
    const fast = buildRevertLayer({
      base: [b0, b1, b2],
      layer: revTarget,
      author: AUTHOR,
      created: '2026-06-10T00:00:00Z',
    });
    const refOps = buildInverseOps(extractStackState([b0, b1, b2]), extractStackState([b0, b1, b2, revTarget]));
    expect(fast.ops).toEqual(refOps);
    expect(fast.ops).toEqual([]);
  });

  it('blake3-id prefix equality enables the fast path across separately loaded documents (including with tombstones)', () => {
    const mk = () =>
      layer(
        [
          { path: 'w', attributes: { [CLASS]: { code: 'IfcWall', uri: 'u' }, [FIRE]: 'REI60' } },
          { path: 'dead', attributes: { [IFCLITE_ATTR.DELETED]: true } },
        ],
        'blake3:abc123'
      );
    const edit = layer([{ path: 'w', attributes: { [FIRE]: 'REI90' } }], 'delta');
    const fast = planThreeWayMerge({ ancestor: [mk()], ours: [mk()], theirs: [mk(), edit] });
    const reference = referencePlan([mk()], [mk()], [mk(), edit]);
    expect(fast).toEqual(reference);
    expect(fast.autoOps).toHaveLength(1);
    expect(diffLayerStacks([mk()], [mk(), edit])).toEqual(
      diffStackStates(extractStackState([mk()]), extractStackState([mk(), edit]))
    );
  });
});
