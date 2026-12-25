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
import { IFCLITE_ATTR, computeLayerId, createProvenanceManifest, setProvenance } from '@ifc-lite/ifcx';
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

/** Build a layer with a real content-addressed blake3 id via `computeLayerId`. */
function contentAddressedLayer(data: IfcxNode[]): IfcxFile {
  const bare = layer(data, '');
  const id = computeLayerId(bare);
  return { ...bare, header: { ...bare.header, id } };
}

/** Build the full reference revert layer (ops + file + layerId) using extractStackState. */
function referenceRevertLayer(base: readonly IfcxFile[], target: IfcxFile) {
  const ops = buildInverseOps(extractStackState(base), extractStackState([...base, target]));
  const manifest = createProvenanceManifest({
    author: AUTHOR,
    intent: `Revert layer ${target.header.id}`,
    base: null,
    created: '2026-06-10T00:00:00Z',
    parents: [],
  });
  const bare: IfcxFile = {
    header: {
      id: '',
      ifcxVersion: target.header.ifcxVersion,
      dataVersion: target.header.dataVersion,
      author: manifest.author.principal,
      timestamp: manifest.created,
    },
    imports: [],
    schemas: {},
    data: opsToNodes(ops),
  };
  const withManifest = setProvenance(bare, manifest);
  const layerId = computeLayerId(withManifest);
  return { file: { ...withManifest, header: { ...withManifest.header, id: layerId } }, layerId, ops };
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

      // 5) buildRevertLayer (exact ops, file, and content-addressed layerId)
      const layerToRevert = oursSuffix[oursSuffix.length - 1];
      const revBase = [...ancestor, ...oursSuffix.slice(0, -1)];
      const fastRev = buildRevertLayer({ base: revBase, layer: layerToRevert, author: AUTHOR, created: '2026-06-10T00:00:00Z' });
      const refRev = referenceRevertLayer(revBase, layerToRevert);
      expect(fastRev, `revert full result seed ${seed}`).toEqual(refRev);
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
      contentAddressedLayer([
        { path: 'w', attributes: { [CLASS]: { code: 'IfcWall', uri: 'u' }, [FIRE]: 'REI60' } },
        { path: 'dead', attributes: { [IFCLITE_ATTR.DELETED]: true } },
      ]);
    const edit = contentAddressedLayer([{ path: 'w', attributes: { [FIRE]: 'REI90' } }]);
    const fast = planThreeWayMerge({ ancestor: [mk()], ours: [mk()], theirs: [mk(), edit] });
    const reference = referencePlan([mk()], [mk()], [mk(), edit]);
    expect(fast).toEqual(reference);
    expect(fast.autoOps).toHaveLength(1);
    expect(diffLayerStacks([mk()], [mk(), edit])).toEqual(
      diffStackStates(extractStackState([mk()]), extractStackState([mk(), edit]))
    );
  });

  it('equal computeLayerId with different node order, NFC path variants, or derived tombstones does not treat layers as identical', () => {
    // 1) Reordered nodes (same computeLayerId, different parent insertion order)
    const pAnc = contentAddressedLayer([
      { path: 'A', children: { C: 'c' } },
      { path: 'B', children: { C: 'c' } },
      { path: 'c', attributes: { [FIRE]: '0' } },
    ]);
    const pTheirsReordered = contentAddressedLayer([
      { path: 'B', children: { C: 'c' } },
      { path: 'A', children: { C: 'c' } },
      { path: 'c', attributes: { [FIRE]: '0' } },
    ]);
    expect(pAnc.header.id).toBe(pTheirsReordered.header.id);
    const oursEdit = contentAddressedLayer([{ path: 'c', attributes: { [FIRE]: '1' } }]);
    const theirsDel = contentAddressedLayer([
      { path: 'A', attributes: { [IFCLITE_ATTR.DELETED]: true } },
      { path: 'B', attributes: { [IFCLITE_ATTR.DELETED]: true } },
    ]);
    const reorderedPlan = planThreeWayMerge({
      ancestor: [pAnc],
      ours: [pAnc, oursEdit],
      theirs: [pTheirsReordered, theirsDel],
    });
    expect(reorderedPlan).toEqual(referencePlan([pAnc], [pAnc, oursEdit], [pTheirsReordered, theirsDel]));

    // 2) NFC-equivalent paths (same computeLayerId, distinct raw UTF-16 keys)
    const nfc = contentAddressedLayer([{ path: '\u00e9', attributes: { [FIRE]: 'REI60' } }]);
    const nfd = contentAddressedLayer([{ path: 'e\u0301', attributes: { [FIRE]: 'REI60' } }]);
    expect(nfc.header.id).toBe(nfd.header.id);
    expect(diffLayerStacks([nfc], [nfd])).toEqual(
      diffStackStates(extractStackState([nfc]), extractStackState([nfd]))
    );
    expect(diffLayerStacks([nfc], [nfd])).toEqual({
      added: ['e\u0301'],
      deleted: ['\u00e9'],
      modified: [],
    });

    // 3) Derived node carrying a tombstone (computeLayerId strips derived nodes)
    const baseWall = contentAddressedLayer([{ path: 'w', attributes: { [FIRE]: 'REI60' } }]);
    const withDerivedDel = contentAddressedLayer([
      { path: 'w', attributes: { [FIRE]: 'REI60' } },
      { path: 'w', attributes: { [IFCLITE_ATTR.DERIVED]: true, [IFCLITE_ATTR.DELETED]: true } },
    ]);
    expect(baseWall.header.id).toBe(withDerivedDel.header.id);
    expect(
      planThreeWayMerge({ ancestor: [baseWall], ours: [baseWall], theirs: [withDerivedDel] })
    ).toEqual(referencePlan([baseWall], [baseWall], [withDerivedDel]));
    expect(diffLayerStacks([baseWall], [withDerivedDel])).toEqual(
      diffStackStates(extractStackState([baseWall]), extractStackState([withDerivedDel]))
    );
  });

  it('handles attributes: null, children: null, __proto__ paths, unrelated stacks, deep-tree shadow escalation, and invalid values', () => {
    // 1) null attributes / children in prefix (with and without deletes)
    const nullishBase = layer(
      [
        JSON.parse('{"path":"a","attributes":null,"children":null}') as IfcxNode,
        { path: 'b', attributes: { [FIRE]: 'REI60' } },
      ],
      'nullish'
    );
    const bEdit = layer([{ path: 'b', attributes: { [FIRE]: 'REI90' } }], 'b-edit');
    const bDel = layer([{ path: 'b', attributes: { [IFCLITE_ATTR.DELETED]: true } }], 'b-del');
    expect(planThreeWayMerge({ ancestor: [nullishBase], ours: [nullishBase], theirs: [nullishBase, bEdit] })).toEqual(
      referencePlan([nullishBase], [nullishBase], [nullishBase, bEdit])
    );
    expect(planThreeWayMerge({ ancestor: [nullishBase], ours: [nullishBase], theirs: [nullishBase, bDel] })).toEqual(
      referencePlan([nullishBase], [nullishBase], [nullishBase, bDel])
    );

    // 2) __proto__ as entity path and child target
    const protoBase = contentAddressedLayer([
      { path: 'parent', children: { P: '__proto__' } },
      { path: '__proto__', attributes: { [FIRE]: 'REI60' } },
    ]);
    const protoOurs = contentAddressedLayer([{ path: '__proto__', attributes: { [FIRE]: 'REI90' } }]);
    const protoTheirs = contentAddressedLayer([{ path: 'parent', attributes: { [IFCLITE_ATTR.DELETED]: true } }]);
    expect(
      planThreeWayMerge({ ancestor: [protoBase], ours: [protoBase, protoOurs], theirs: [protoBase, protoTheirs] })
    ).toEqual(referencePlan([protoBase], [protoBase, protoOurs], [protoBase, protoTheirs]));
    expect(
      buildRevertLayer({ base: [protoBase], layer: protoTheirs, author: AUTHOR, created: '2026-06-10T00:00:00Z' })
    ).toEqual(referenceRevertLayer([protoBase], protoTheirs));

    // 3) Unrelated stacks (no common prefix -> fallback to full extraction)
    const uA = contentAddressedLayer([{ path: 'x', attributes: { [FIRE]: 'A' } }]);
    const uO = contentAddressedLayer([{ path: 'x', attributes: { [FIRE]: 'O' } }]);
    const uT = contentAddressedLayer([{ path: 'x', attributes: { [FIRE]: 'T' } }]);
    expect(planThreeWayMerge({ ancestor: [uA], ours: [uO], theirs: [uT] })).toEqual(
      referencePlan([uA], [uO], [uT])
    );
    expect(diffLayerStacks([uA], [uO])).toEqual(diffStackStates(extractStackState([uA]), extractStackState([uO])));

    // 4) Deep tree (400 descendants) + cycle in shadow escalation matches full extraction
    const depth = 400;
    const chainNodes: IfcxNode[] = [];
    const chainEdits: IfcxNode[] = [];
    for (let i = 0; i <= depth; i++) {
      chainNodes.push({
        path: `d-${i}`,
        attributes: { [FIRE]: 'REI60' },
        ...(i < depth ? { children: { Next: `d-${i + 1}` } } : {}),
      });
      if (i > 0) chainEdits.push({ path: `d-${i}`, attributes: { [FIRE]: `O-${i}` } });
    }
    const chainBase = layer(chainNodes, 'chain-base');
    const chainDel = layer([{ path: 'd-0', attributes: { [IFCLITE_ATTR.DELETED]: true } }], 'chain-del');
    const chainOurs = layer(chainEdits, 'chain-ours');
    const chainPlan = planThreeWayMerge({
      ancestor: [chainBase],
      ours: [chainBase, chainOurs],
      theirs: [chainBase, chainDel],
    });
    expect(chainPlan).toEqual(referencePlan([chainBase], [chainBase, chainOurs], [chainBase, chainDel]));
    expect(chainPlan.conflicts).toHaveLength(1);
    expect(chainPlan.conflicts[0]?.subtree).toHaveLength(depth);

    // 5) Invalid values (Infinity, >512 nested arrays): never throw where full
    // extraction does not; unchanged invalid components are not copied into
    // ops or revert layers, and values written into an op or conflict still throw.
    let deepArr: unknown = 1;
    for (let i = 0; i < 520; i++) deepArr = [deepArr];
    // Case A: valid component precedes invalid component on the same entity —
    // full extraction and fast path BOTH succeed and agree on the single op.
    const badBaseValidFirst = layer(
      [
        { path: 'bad-inf', attributes: { [ACOUSTIC]: 'S30', [FIRE]: Infinity } },
        { path: 'bad-deep', attributes: { [ACOUSTIC]: 'S30', [FIRE]: deepArr } },
        { path: 'good', attributes: { [FIRE]: 'REI60' } },
      ],
      'bad-base-vf'
    );
    const editAcoustic = layer([{ path: 'bad-inf', attributes: { [ACOUSTIC]: 'S40' } }], 'edit-ac');
    const editDeepAc = layer([{ path: 'bad-deep', attributes: { [ACOUSTIC]: 'S40' } }], 'edit-deep-ac');
    const goodDel = layer([{ path: 'good', attributes: { [IFCLITE_ATTR.DELETED]: true } }], 'good-del');
    const writeInf = layer([{ path: 'good', attributes: { [FIRE]: Infinity } }], 'write-inf');
    const overwriteInf = layer([{ path: 'bad-inf', attributes: { [FIRE]: 'REI90' } }], 'overwrite-inf');

    // Untouched invalid component alongside an edit to a different component:
    // succeeds cleanly (matching main's tombstone-free fast path), emits only
    // the edited component's op, and never copies Infinity into ops or revert.
    const singleBad = layer([{ path: 'bad-inf', attributes: { [FIRE]: Infinity, [ACOUSTIC]: 'S30' } }], 'single-bad');
    const planSingle = planThreeWayMerge({
      ancestor: [singleBad],
      ours: [singleBad],
      theirs: [singleBad, editAcoustic],
    });
    expect(planSingle.conflicts).toEqual([]);
    expect(planSingle.autoOps).toEqual([
      {
        op: 'set-component',
        path: 'bad-inf',
        componentKey: 'pset:Pset_Acoustics',
        attributes: { [ACOUSTIC]: 'S40' },
      },
    ]);
    expect(JSON.stringify(planSingle)).not.toContain('Infinity');

    // Untouched invalid components (including deep arrays) never leak into plan or revert.
    const planWithEdit = planThreeWayMerge({
      ancestor: [badBaseValidFirst],
      ours: [badBaseValidFirst],
      theirs: [badBaseValidFirst, editAcoustic],
    });
    expect(planWithEdit.autoOps).toHaveLength(1);
    expect(JSON.stringify(planWithEdit)).not.toContain('Infinity');

    const planDeep = planThreeWayMerge({
      ancestor: [badBaseValidFirst],
      ours: [badBaseValidFirst],
      theirs: [badBaseValidFirst, editDeepAc],
    });
    expect(planDeep.autoOps).toHaveLength(1);

    expect(() =>
      planThreeWayMerge({ ancestor: [badBaseValidFirst], ours: [badBaseValidFirst], theirs: [badBaseValidFirst, goodDel] })
    ).not.toThrow();

    const revAc = buildRevertLayer({
      base: [badBaseValidFirst],
      layer: editAcoustic,
      author: AUTHOR,
      created: '2026-06-10T00:00:00Z',
    });
    expect(revAc.ops).toHaveLength(1);
    expect(revAc.layerId.startsWith('blake3:')).toBe(true);
    expect(JSON.stringify(revAc.file)).not.toContain('Infinity');

    // Values written into an op, conflict, or revert op STILL throw (never silently emitted).
    expect(() =>
      planThreeWayMerge({ ancestor: [badBaseValidFirst], ours: [badBaseValidFirst], theirs: [badBaseValidFirst, writeInf] })
    ).toThrow();
    expect(() =>
      planThreeWayMerge({ ancestor: [badBaseValidFirst], ours: [badBaseValidFirst], theirs: [badBaseValidFirst, overwriteInf] })
    ).toThrow();
    expect(() =>
      buildRevertLayer({ base: [badBaseValidFirst], layer: overwriteInf, author: AUTHOR, created: '2026-06-10T00:00:00Z' })
    ).toThrow();
    expect(() =>
      buildRevertLayer({ base: [badBaseValidFirst], layer: writeInf, author: AUTHOR, created: '2026-06-10T00:00:00Z' })
    ).toThrow();

    // 6) Child & inherit targets differing only in Unicode normalization form
    // ('\u00e9' vs 'e\u0301') compare equal canonically across plan, diff, revert.
    const unicodeBase = layer(
      [{ path: 'p', children: { s2: '\u00e9' }, inherits: { t: '\u00e9' } }],
      'u-base'
    );
    const unicodeEdit = layer(
      [{ path: 'p', children: { s2: 'e\u0301' }, inherits: { t: 'e\u0301' } }],
      'u-edit'
    );
    expect(
      planThreeWayMerge({ ancestor: [unicodeBase], ours: [unicodeBase], theirs: [unicodeBase, unicodeEdit] })
    ).toEqual(referencePlan([unicodeBase], [unicodeBase], [unicodeBase, unicodeEdit]));
    expect(diffLayerStacks([unicodeBase], [unicodeBase, unicodeEdit])).toEqual(
      diffStackStates(extractStackState([unicodeBase]), extractStackState([unicodeBase, unicodeEdit]))
    );
    expect(
      buildRevertLayer({ base: [unicodeBase], layer: unicodeEdit, author: AUTHOR, created: '2026-06-10T00:00:00Z' })
    ).toEqual(referenceRevertLayer([unicodeBase], unicodeEdit));

    // 7) Delete-free equal-id prefixes where main's old fast path returned wrong
    // content (0 ops): NFC-equivalent paths and derived nodes carrying live attrs.
    const nfcLayer = contentAddressedLayer([{ path: '\u00e9', attributes: { [FIRE]: 'A' } }]);
    const nfdLayer = contentAddressedLayer([{ path: 'e\u0301', attributes: { [FIRE]: 'A' } }]);
    expect(nfcLayer.header.id).toBe(nfdLayer.header.id);
    const nfcPlan = planThreeWayMerge({ ancestor: [nfcLayer], ours: [nfcLayer], theirs: [nfdLayer] });
    expect(nfcPlan).toEqual(referencePlan([nfcLayer], [nfcLayer], [nfdLayer]));
    expect(nfcPlan.autoOps).toHaveLength(2);

    const plainLayer = contentAddressedLayer([{ path: 'w', attributes: { [FIRE]: 'A' } }]);
    const derivedAttrLayer = contentAddressedLayer([
      { path: 'w', attributes: { [FIRE]: 'A' } },
      { path: 'w', attributes: { [IFCLITE_ATTR.DERIVED]: true, [FIRE]: 'B' } },
    ]);
    expect(plainLayer.header.id).toBe(derivedAttrLayer.header.id);
    const derivedPlan = planThreeWayMerge({ ancestor: [plainLayer], ours: [plainLayer], theirs: [derivedAttrLayer] });
    expect(derivedPlan).toEqual(referencePlan([plainLayer], [plainLayer], [derivedAttrLayer]));
    expect(derivedPlan.autoOps).toHaveLength(1);
  });

  it('content-addressed fuzz with real computeLayerId: reordered equal-id prefixes, NFC paths/targets, derived nodes, null fields, __proto__, invalid values, and unrelated stacks', () => {
    const specialPaths = ['e-0', 'e-1', 'e-2', '\u00e9', 'e\u0301', '__proto__'];
    for (let seed = 101; seed <= 140; seed++) {
      const rand = lcg(seed);
      const baseNodes: IfcxNode[] = [];
      for (const path of specialPaths) {
        const roll = rand();
        if (roll < 0.15) {
          baseNodes.push(JSON.parse(JSON.stringify({ path, attributes: null, children: null })) as IfcxNode);
          continue;
        }
        const n: IfcxNode = {
          path,
          attributes: {
            [FIRE]: rand() < 0.25 ? null : `b-${seed}`,
            ...(rand() < 0.2 ? { [IFCLITE_ATTR.DELETED]: rand() < 0.6 ? true : false } : {}),
          },
        };
        if (rand() < 0.5) {
          n.children = { C: specialPaths[Math.floor(rand() * specialPaths.length)] };
        }
        if (rand() < 0.3) {
          n.inherits = { T: specialPaths[Math.floor(rand() * specialPaths.length)] };
        }
        baseNodes.push(n);
      }
      const ancBase = contentAddressedLayer(baseNodes);
      // Optionally reorder nodes or add a derived node on theirs (same computeLayerId!)
      let theirsBaseNodes = [...baseNodes];
      if (rand() < 0.5) theirsBaseNodes = [...baseNodes].reverse();
      if (rand() < 0.4) {
        theirsBaseNodes.push({
          path: specialPaths[Math.floor(rand() * specialPaths.length)],
          attributes: { [IFCLITE_ATTR.DERIVED]: true, [IFCLITE_ATTR.DELETED]: true },
        });
      }
      const theirsBase = contentAddressedLayer(theirsBaseNodes);
      const oursDelta = contentAddressedLayer([
        {
          path: specialPaths[Math.floor(rand() * specialPaths.length)],
          attributes: { [FIRE]: `o-${seed}` },
          ...(rand() < 0.4 ? { children: { C: specialPaths[Math.floor(rand() * specialPaths.length)] } } : {}),
          ...(rand() < 0.3 ? { inherits: { T: specialPaths[Math.floor(rand() * specialPaths.length)] } } : {}),
        },
      ]);
      const theirsDelta = contentAddressedLayer([
        {
          path: specialPaths[Math.floor(rand() * specialPaths.length)],
          attributes: { [IFCLITE_ATTR.DELETED]: rand() < 0.5 ? true : false, [ACOUSTIC]: `t-${seed}` },
          ...(rand() < 0.4 ? { children: { C: specialPaths[Math.floor(rand() * specialPaths.length)] } } : {}),
          ...(rand() < 0.3 ? { inherits: { T: specialPaths[Math.floor(rand() * specialPaths.length)] } } : {}),
        },
      ]);

      // Mix shared-prefix, reordered-equal-id-prefix, and no-common-prefix stacks
      const noCommon = rand() < 0.2;
      const ancestor = [ancBase];
      const ours = noCommon ? [oursDelta] : [ancBase, oursDelta];
      const theirs = [theirsBase, theirsDelta];

      expect(planThreeWayMerge({ ancestor, ours, theirs }), `ca plan seed ${seed}`).toEqual(
        referencePlan(ancestor, ours, theirs)
      );
      expect(diffLayerStacks(ours, theirs), `ca diff seed ${seed}`).toEqual(
        diffStackStates(extractStackState(ours), extractStackState(theirs))
      );
      expect(
        buildRevertLayer({ base: ancestor, layer: oursDelta, author: AUTHOR, created: '2026-06-10T00:00:00Z' }),
        `ca revert seed ${seed}`
      ).toEqual(referenceRevertLayer(ancestor, oursDelta));
    }
  });
});

/** Expected results written out by hand: the reference above shares the planning code with the fast path. */
describe('fast path results spelled out', () => {
  it('a root deleted on both sides, each side keeping another child, is one conflict', () => {
    const base = layer(
      [
        { path: 'R', attributes: { [FIRE]: 'A' }, children: { a: 'c1', b: 'c2' } },
        { path: 'c1', attributes: { [FIRE]: 'A' } },
        { path: 'c2', attributes: { [FIRE]: 'A' } },
      ],
      'base'
    );
    const deleted = { [IFCLITE_ATTR.DELETED]: true };
    const ours = layer(
      [{ path: 'R', attributes: deleted, children: { a: null } }, { path: 'c1', attributes: { [FIRE]: 'B' } }],
      'ours'
    );
    const theirs = layer(
      [{ path: 'R', attributes: deleted, children: { b: null } }, { path: 'c2', attributes: { [FIRE]: 'C' } }],
      'theirs'
    );
    const plan = planThreeWayMerge({ ancestor: [base], ours: [base, ours], theirs: [base, theirs] });
    expect(plan.conflicts.filter((c) => c.path === 'R').map((c) => [c.kind, c.subtree])).toEqual([
      ['modify-vs-delete', ['c1', 'c2']],
    ]);
  });

  it('a child target written in another Unicode form is no change', () => {
    const base = layer([{ path: 'p', children: { s: '\u00e9' } }], 'base');
    const edit = layer([{ path: 'p', children: { s: 'e\u0301' } }], 'edit');
    expect(planThreeWayMerge({ ancestor: [base], ours: [base], theirs: [base, edit] }).autoOps).toEqual([]);
    expect(diffLayerStacks([base], [base, edit])).toEqual({ added: [], deleted: [], modified: [] });
  });

  it('an element emptied in the shared history keeps its place when both sides fill it', () => {
    const base = layer(
      [{ path: 'e1', attributes: { [FIRE]: 'A' } }, { path: 'e1', attributes: { [FIRE]: null } }],
      'base'
    );
    const side = (value: string) =>
      layer([{ path: 'e2', attributes: { [FIRE]: value } }, { path: 'e1', attributes: { [FIRE]: value } }], value);
    const plan = planThreeWayMerge({ ancestor: [base], ours: [base, side('O')], theirs: [base, side('T')] });
    expect(plan.conflicts.map((c) => c.path)).toEqual(['e1', 'e2']);
  });

  it('files without a header id are compared by content', () => {
    const file = (value: string) =>
      JSON.parse(`{"header":{"ifcxVersion":"ifcx_alpha"},"data":[{"path":"w","attributes":{"custom::a":"${value}"}}]}`) as IfcxFile;
    expect(diffLayerStacks([file('1')], [file('2')]).modified).toEqual([{ path: 'w', components: ['attr:custom::a'] }]);
    expect(diffLayerStacks([file('1')], [file('1')]).modified).toEqual([]);
  });
});
