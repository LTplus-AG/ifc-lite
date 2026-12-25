/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Three-way merge: two runs of the two-way comparison joined on identity,
 * iterated over the union of touched (entity, componentKey) pairs.
 *
 * Inputs: ancestor A = the candidate layer's base, ours O = the target
 * ref's state, theirs T = the candidate applied to A. The plan's autoOps
 * apply on top of O; "keep ours" therefore emits nothing.
 *
 * Decision matrix (05 §5.3):
 *
 *   A→O unchanged, A→T changed            → take theirs (auto)
 *   A→O changed,  A→T unchanged           → keep ours (auto)
 *   both changed, equal sub-hash          → fold (auto)
 *   both changed, different               → conflict: concurrent-edit
 *   tombstoned vs changed                 → conflict: delete-vs-modify
 *   changed vs tombstoned                 → conflict: modify-vs-delete
 *   tombstoned vs tombstoned              → fold (auto)
 *
 * Relations use the same matrix over `child:<name>` slots; divergent
 * reparenting surfaces as a `hierarchy` conflict.
 */

import type { IfcxFile } from '@ifc-lite/ifcx';
import { canonicalStringify } from '@ifc-lite/ifcx';
import type {
  ComponentAttributes,
  ComponentKey,
  MergeConflict,
  MergeOp,
  MergePlan,
} from './types.js';
import type { EntityState, StackState } from './component-state.js';
import {
  attributesContentEqual,
  componentEntries,
  extractStackState,
  projectStackStates,
  snapshotOf,
} from './component-state.js';
import { commonPrefixLength3, projectStacks } from './prefix-projection.js';
import { cloneComponentMap, compareRelationPseudo } from './layer-equality.js';
import { opsForComponentChange } from './component-ops.js';
import { escalateShadowedConflicts } from './shadow-escalation.js';

export { opsForComponentChange } from './component-ops.js';

export interface ThreeWayInputs {
  /** The candidate layer's base, ordered weakest first. */
  ancestor: readonly IfcxFile[];
  /** The target ref's state, ordered weakest first. */
  ours: readonly IfcxFile[];
  /** The candidate applied to its base, ordered weakest first. */
  theirs: readonly IfcxFile[];
}

export function planThreeWayMerge(inputs: ThreeWayInputs): MergePlan {
  // Fast path (05 §5.7): when all three stacks share a non-empty prefix,
  // project only affected paths (including tombstone/subtree closures)
  // instead of folding and hashing the full model three times. Falls back
  // to the reference extraction only when the stacks share no prefix.
  // Equivalence is enforced by fast-path-differential.test.ts.
  const k = commonPrefixLength3(inputs.ancestor, inputs.ours, inputs.theirs);
  if (k > 0) {
    if (k === inputs.ancestor.length) {
      const projected = projectStackStates(
        inputs.ancestor,
        inputs.ours.slice(k),
        inputs.theirs.slice(k)
      );
      return planFromStates(projected.a, projected.o, projected.t);
    }
    // Common prefix is shorter than ancestor (e.g. CLI `layer revert`,
    // where `theirs` is the stack before the reverted layer).
    const { sides } = projectStacks(inputs.ancestor.slice(0, k), [
      inputs.ancestor.slice(k),
      inputs.ours.slice(k),
      inputs.theirs.slice(k),
    ]);
    return planFromStates(sides[0], sides[1], sides[2]);
  }
  return planFromStates(
    extractStackState(inputs.ancestor),
    extractStackState(inputs.ours),
    extractStackState(inputs.theirs)
  );
}

export function planFromStates(a: StackState, o: StackState, t: StackState): MergePlan {
  const autoOps: MergeOp[] = [];
  const conflicts: MergeConflict[] = [];
  let touched = 0;

  // Memoized per plan: with the projection sharing untouched component
  // objects across sides, reference equality + this cache keep hashing
  // proportional to the number of actually-edited components.
  const hashes = new WeakMap<ComponentAttributes, string>();
  const hashOf = (attrs: ComponentAttributes | undefined): string | undefined => {
    if (attrs === undefined) return undefined;
    let hash = hashes.get(attrs);
    if (hash === undefined) {
      hash = snapshotOf(attrs).hash;
      hashes.set(attrs, hash);
    }
    return hash;
  };

  const paths = new Set<string>([...a.keys(), ...o.keys(), ...t.keys()]);
  for (const path of paths) {
    const result = mergeEntity(path, a.get(path), o.get(path), t.get(path), hashOf);
    autoOps.push(...result.ops);
    conflicts.push(...result.conflicts);
    touched += result.touched;
  }

  const escalated = escalateShadowedConflicts(a, o, t, autoOps, conflicts);

  return {
    autoOps: escalated.autoOps,
    conflicts: escalated.conflicts,
    stats: {
      touched,
      autoMerged: escalated.autoOps.length,
      conflicting: escalated.conflicts.length,
    },
  };
}

type HashOf = (attrs: ComponentAttributes | undefined) => string | undefined;

/**
 * Attribute-map equality: hash first (cheap, and correct for every real
 * match), `attributesContentEqual` only when the hashes already agree. See
 * that function's docstring for why this indirection exists — the fold and
 * "didn't touch it" decisions below trusted the hash alone before this.
 */
function attrsEqual(
  x: ComponentAttributes | undefined,
  y: ComponentAttributes | undefined,
  hashOf: HashOf
): boolean {
  if (x === y) return true;
  if (hashOf(x) !== hashOf(y)) return false;
  return attributesContentEqual(x, y);
}

interface EntityMergeResult {
  ops: MergeOp[];
  conflicts: MergeConflict[];
  touched: number;
}

function alive(entity: EntityState | undefined): boolean {
  return entity !== undefined && !entity.deleted;
}

function componentsOf(entity: EntityState | undefined): Map<ComponentKey, ComponentAttributes> {
  return entity ? componentEntries(entity) : new Map();
}

function componentsEqual(
  x: Map<ComponentKey, ComponentAttributes>,
  y: Map<ComponentKey, ComponentAttributes>,
  hashOf: HashOf
): boolean {
  if (x.size !== y.size) return false;
  for (const [key, attrs] of x) {
    const other = y.get(key);
    if (!other) return false;
    if (other === attrs) continue;
    const rel = compareRelationPseudo(key, other, attrs);
    if (rel !== undefined) {
      if (!rel) return false;
      continue;
    }
    if (!attrsEqual(other, attrs, hashOf)) return false;
  }
  return true;
}

/** Validate real attribute components on a suffix-deleted/resurrected entity so invalid values still throw. */
function validateEntityComponents(entity: EntityState | undefined): void {
  if (!entity) return;
  for (const attrs of entity.components.values()) canonicalStringify(attrs);
}

function mergeEntity(
  path: string,
  aEntity: EntityState | undefined,
  oEntity: EntityState | undefined,
  tEntity: EntityState | undefined,
  hashOf: HashOf
): EntityMergeResult {
  // Fast exit when all three sides share the exact same EntityState ref.
  if (aEntity === oEntity && aEntity === tEntity) return { ops: [], conflicts: [], touched: 0 };

  const aAlive = alive(aEntity);
  const oAlive = alive(oEntity);
  const tAlive = alive(tEntity);

  // Both sides agree the entity is gone (or never both created it): fold.
  // Component edits under a double-sided tombstone are unobservable and
  // fold with the deletion.
  if (!oAlive && !tAlive) return { ops: [], conflicts: [], touched: aAlive ? 1 : 0 };

  const aComponents = componentsOf(aEntity);
  const oComponents = oEntity === aEntity ? aComponents : componentsOf(oEntity);
  const tComponents = tEntity === aEntity ? aComponents : componentsOf(tEntity);

  // A change is a component edit OR an alive-state flip: a resurrection
  // carries no component delta but is still a change (05 §5.3) — comparing
  // components alone would silently drop it (or worse, re-delete it).
  const oChanged = oEntity !== aEntity && (oAlive !== aAlive || !componentsEqual(aComponents, oComponents, hashOf));
  const tChanged = tEntity !== aEntity && (tAlive !== aAlive || !componentsEqual(aComponents, tComponents, hashOf));

  // Validate real components on any suffix-touched/deleted entity (at least one
  // side differs from ancestor by ref) so invalid values (Infinity, >512 nested
  // arrays) still throw instead of being masked by CoW component sharing.
  validateEntityComponents(aEntity);
  if (oEntity !== aEntity) validateEntityComponents(oEntity);
  if (tEntity !== aEntity && tEntity !== oEntity) validateEntityComponents(tEntity);

  // Theirs didn't touch it (same alive-state, same components as the
  // ancestor): whatever ours did stands. Covers ours-only adds, edits,
  // deletes AND resurrections.
  if (!tChanged) return { ops: [], conflicts: [], touched: oChanged ? 1 : 0 };

  // Ours didn't touch it: take theirs wholesale.
  if (!oChanged) {
    if (oAlive && !tAlive) {
      // Theirs stripped it to an empty shell (nulled every attribute and
      // slot; the extraction drops such entities, no tombstone): express
      // that as removal opinions. A tombstone here would shadow-kill
      // children theirs kept alive.
      if (tEntity === undefined) {
        return {
          ops: opsForComponentDelta(path, aComponents, new Map(), oComponents, hashOf),
          conflicts: [],
          touched: 1,
        };
      }
      // Shadow-only deaths (a deleted ancestor node, not a tombstone on
      // this path) emit nothing: the parent's own merge decision carries
      // the subtree at composition time. Emitting here would re-delete a
      // child the target reparented, or pre-empt a parent still in
      // conflict.
      if (tEntity.deleted && !tEntity.explicitDeleted) {
        return { ops: [], conflicts: [], touched: 1 };
      }
      return { ops: [{ op: 'tombstone-entity', path }], conflicts: [], touched: 1 };
    }
    // Theirs is alive: added, resurrected, and/or edited.
    const ops: MergeOp[] = [];
    if (oEntity?.deleted === true || aEntity?.deleted === true) {
      ops.push({ op: 'resurrect-entity', path });
    }
    ops.push(...opsForComponentDelta(path, aComponents, tComponents, oComponents, hashOf));
    return { ops, conflicts: [], touched: 1 };
  }

  // Both changed. Convergent outcomes fold.
  if (oAlive === tAlive && componentsEqual(oComponents, tComponents, hashOf)) {
    return { ops: [], conflicts: [], touched: 1 };
  }

  // Ours deleted (or still dead) while theirs edited/resurrected.
  if (!oAlive && tAlive) {
    return {
      ops: [],
      conflicts: [
        {
          kind: 'delete-vs-modify',
          path,
          theirs: snapshotOf(cloneComponentMap(tComponents)),
          // Ours' opinions stay in the stack under the tombstone and become
          // visible again on resurrect — resolutions need them to null out.
          ours: snapshotOf(cloneComponentMap(oComponents)),
          ...(aAlive ? { base: snapshotOf(cloneComponentMap(aComponents)) } : {}),
        },
      ],
      touched: 1,
    };
  }

  // Ours edited/resurrected while theirs deleted.
  if (oAlive && !tAlive) {
    return {
      ops: [],
      conflicts: [
        {
          kind: 'modify-vs-delete',
          path,
          ours: snapshotOf(cloneComponentMap(oComponents)),
          ...(aAlive ? { base: snapshotOf(cloneComponentMap(aComponents)) } : {}),
          // A shell-strip (no tombstone) records an empty theirs state so
          // a theirs-resolution emits removal opinions, not a tombstone
          // that would shadow-kill children theirs kept alive.
          ...(tEntity === undefined ? { theirs: snapshotOf({}) } : {}),
        },
      ],
      touched: 1,
    };
  }

  // Both alive: component-level matrix over the union of touched keys.
  const ops: MergeOp[] = [];
  const conflicts: MergeConflict[] = [];
  let touched = 0;
  const keys = new Set<ComponentKey>([
    ...aComponents.keys(),
    ...oComponents.keys(),
    ...tComponents.keys(),
  ]);

  for (const key of keys) {
    const aAttrs = aComponents.get(key);
    const oAttrs = oComponents.get(key);
    const tAttrs = tComponents.get(key);
    // Reference equality first (shared objects from the projection fast
    // path); only genuinely diverging references pay for hashing.
    if (aAttrs === oAttrs && aAttrs === tAttrs) continue;
    const oRel = compareRelationPseudo(key, aAttrs, oAttrs);
    const tRel = compareRelationPseudo(key, aAttrs, tAttrs);
    const oChanged = aAttrs === oAttrs ? false : oRel !== undefined ? !oRel : !attrsEqual(aAttrs, oAttrs, hashOf);
    const tChanged = aAttrs === tAttrs ? false : tRel !== undefined ? !tRel : !attrsEqual(aAttrs, tAttrs, hashOf);
    if (!oChanged && !tChanged) continue;
    touched += 1;

    if (oChanged && !tChanged) continue; // keep ours
    const otRel = compareRelationPseudo(key, oAttrs, tAttrs);
    if (oChanged && tChanged && (oAttrs === tAttrs || (otRel !== undefined ? otRel : attrsEqual(oAttrs, tAttrs, hashOf)))) continue; // fold

    if (!oChanged && tChanged) {
      ops.push(...opsForComponentChange(path, key, aAttrs, tAttrs, oAttrs));
      continue;
    }

    // Both changed, different values. Shallow-clone component records so
    // conflict snapshots never alias across sides.
    conflicts.push({
      kind: key.startsWith('child:') || key.startsWith('inherit:') ? 'hierarchy' : 'concurrent-edit',
      path,
      componentKey: key,
      ...(aAttrs ? { base: snapshotOf({ ...aAttrs }) } : {}),
      ...(oAttrs ? { ours: snapshotOf({ ...oAttrs }) } : {}),
      ...(tAttrs ? { theirs: snapshotOf({ ...tAttrs }) } : {}),
    });
  }

  return { ops, conflicts, touched };
}

/**
 * Ops that transform an entity's components from the ancestor state to the
 * theirs state, given that ours matches the ancestor per entity-level
 * change detection. Emits only genuinely differing keys.
 */
function opsForComponentDelta(
  path: string,
  ancestor: Map<ComponentKey, ComponentAttributes>,
  theirs: Map<ComponentKey, ComponentAttributes>,
  ours: Map<ComponentKey, ComponentAttributes>,
  hashOf: HashOf
): MergeOp[] {
  const ops: MergeOp[] = [];
  const keys = new Set<ComponentKey>([...ancestor.keys(), ...theirs.keys()]);
  for (const key of keys) {
    const aAttrs = ancestor.get(key);
    const tAttrs = theirs.get(key);
    if (aAttrs === tAttrs) continue;
    const rel = compareRelationPseudo(key, aAttrs, tAttrs);
    if (rel === true) continue;
    if (rel === undefined && aAttrs !== undefined && tAttrs !== undefined && attrsEqual(aAttrs, tAttrs, hashOf)) continue;
    ops.push(...opsForComponentChange(path, key, aAttrs, tAttrs, ours.get(key)));
  }
  return ops;
}
