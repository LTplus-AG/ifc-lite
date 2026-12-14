/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Component-state extraction: the "semantic reading" of a layer stack.
 *
 * Flattens an ordered stack of IFCX documents (weakest first, later wins)
 * into per-entity component states keyed by the shared componentKey
 * vocabulary. Unlike the viewer composition path, tombstones are kept
 * visible here (`deleted` flag) — the merge matrix needs to see them.
 */

import type { IfcxFile, IfcxNode } from '@ifc-lite/ifcx';
import { IFCLITE_ATTR, canonicalStringify } from '@ifc-lite/ifcx';
import { stableHash } from '@ifc-lite/diff';
import type { ComponentAttributes, ComponentKey, ComponentSnapshot } from './types.js';
import { resolveComponentKey } from './component-key.js';

export { componentKeyForAttribute } from './component-key.js';

export interface EntityState {
  path: string;
  /** Component values by key, hashes computed lazily via `snapshotOf`. */
  components: Map<ComponentKey, ComponentAttributes>;
  /** Child slots: role name → child path. */
  children: Map<string, string>;
  /** Inheritance slots: role name → inherited path. */
  inherits: Map<string, string>;
  /**
   * Final tombstone state for the path — explicit `ifclite::deleted`
   * opinions plus subtree shadowing (a tombstoned parent deletes its
   * descendants, exactly as composition does).
   */
  deleted: boolean;
  /**
   * True only when the strongest `ifclite::deleted` opinion on THIS path
   * is a tombstone. Shadow deaths (a deleted ancestor) leave it false —
   * the matrix must not emit its own delete op for those: the parent's
   * tombstone already shadows the subtree at composition time, and the
   * parent may itself be in conflict.
   */
  explicitDeleted: boolean;
}

export type StackState = Map<string, EntityState>;

/**
 * Flatten an ordered stack (weakest first) into entity component states.
 * Later opinions shadow earlier ones per attribute; `null` child values
 * remove slots; `ifclite::deleted` resolves to the strongest opinion.
 */
export function extractStackState(layers: readonly IfcxFile[]): StackState {
  const state: StackState = new Map();

  for (const layer of layers) {
    for (const node of layer.data) {
      applyNode(entityFor(state, node.path), node);
    }
  }

  // Drop empty shells created purely by child references.
  dropEmptyShells(state);

  // Entity tombstones shadow child paths: composition removes the whole
  // subtree, so the merge state must see descendants as deleted too —
  // otherwise a candidate deleting a parent while the target edits a
  // descendant would silently miss the delete-vs-modify conflict.
  const queue: string[] = [];
  for (const entity of state.values()) {
    if (entity.deleted) queue.push(entity.path);
  }
  while (queue.length > 0) {
    const path = queue.pop();
    if (path === undefined) break;
    const entity = state.get(path);
    if (!entity) continue;
    for (const childPath of entity.children.values()) {
      const child = state.get(childPath);
      if (child && !child.deleted) {
        child.deleted = true;
        queue.push(childPath);
      }
    }
  }

  return state;
}

/**
 * Shared node-application core for both `applyNode` and `applyNodeCow`.
 *
 * A prior sweep (PR #3099) found the two had drifted: `applyNodeCow`
 * silently omitted the `IFCLITE_ATTR.DELETED` branch that `applyNode` has,
 * safe only because `projectStackStates` bails to `null` (forcing the
 * `extractStackState` fallback) whenever any layer carries a `DELETED`
 * opinion — a live behavioural delta held safe by a caller's guard rather
 * than by anything structural. Parameterising the ONE difference between
 * the two call sites (whether a component object is copied before mutation
 * — required only when the entity may be aliased with another side's
 * untouched state, as in `projectSide`'s clone-on-write fold) makes every
 * other branch — including this one — impossible to omit from just one of
 * them; there is now only one place either could drift from.
 */
function applyNodeToEntity(entity: EntityState, node: IfcxNode, options: { cow: boolean }): void {
  if (node.children) {
    for (const [name, child] of Object.entries(node.children)) {
      if (child === null) entity.children.delete(name);
      else entity.children.set(name, child);
    }
  }
  if (node.inherits) {
    for (const [role, target] of Object.entries(node.inherits)) {
      if (target === null) entity.inherits.delete(role);
      else entity.inherits.set(role, target);
    }
  }
  if (!node.attributes) return;
  for (const [key, value] of Object.entries(node.attributes)) {
    if (key === IFCLITE_ATTR.DELETED) {
      entity.deleted = value === true;
      entity.explicitDeleted = value === true;
      continue;
    }
    if (key.startsWith(IFCLITE_ATTR.DERIVED)) continue;
    const componentKey = resolveComponentKey(entity.components, key, value);
    const existing = entity.components.get(componentKey) ?? {};
    const component: ComponentAttributes = options.cow ? { ...existing } : existing;
    if (value === null) {
      delete component[key];
      if (Object.keys(component).length === 0) {
        entity.components.delete(componentKey);
        continue;
      }
    } else {
      component[key] = value;
    }
    entity.components.set(componentKey, component);
  }
}

export function applyNode(entity: EntityState, node: IfcxNode): void {
  applyNodeToEntity(entity, node, { cow: false });
}

// ---------------------------------------------------------------------------
// Prefix projection (the 05 §5.7 fast path)
// ---------------------------------------------------------------------------

export interface ProjectedStates {
  a: StackState;
  o: StackState;
  t: StackState;
}

/**
 * Project the three stack states onto the paths actually touched by the
 * ours/theirs suffixes — when `ours` and `theirs` share `ancestor` as a
 * prefix, every other path is byte-identical across all three states and
 * contributes nothing to the merge matrix. Untouched entities/components
 * keep the SAME object references on every side, so the matrix can skip
 * hashing them entirely.
 *
 * Returns null — caller must use full extraction — whenever any layer
 * carries an `ifclite::deleted` opinion: tombstones shadow whole subtrees
 * through the children graph, and that propagation is global, not
 * per-path. Restricting the fast path to tombstone-free stacks keeps it
 * provably equivalent to `extractStackState` (see the differential fuzz).
 */
export function projectStackStates(
  ancestor: readonly IfcxFile[],
  oursSuffix: readonly IfcxFile[],
  theirsSuffix: readonly IfcxFile[]
): ProjectedStates | null {
  const touched = new Set<string>();
  for (const suffix of [oursSuffix, theirsSuffix]) {
    for (const layer of suffix) {
      for (const node of layer.data) {
        if (node.attributes?.[IFCLITE_ATTR.DELETED] !== undefined) return null;
        touched.add(node.path);
      }
    }
  }

  // Restricted ancestor fold: only touched paths get materialized. The
  // tombstone scan rides the same pass so a delete-bearing history aborts
  // before any per-side work.
  const a: StackState = new Map();
  for (const layer of ancestor) {
    for (const node of layer.data) {
      if (node.attributes?.[IFCLITE_ATTR.DELETED] !== undefined) return null;
      if (!touched.has(node.path)) continue;
      applyNode(entityFor(a, node.path), node);
    }
  }
  dropEmptyShells(a);

  return {
    a,
    o: projectSide(a, oursSuffix),
    t: projectSide(a, theirsSuffix),
  };
}

/** Clone-on-write side state: ancestor refs shared until a suffix node hits the path. */
function projectSide(a: StackState, suffix: readonly IfcxFile[]): StackState {
  const state: StackState = new Map(a);
  const cloned = new Set<string>();
  for (const layer of suffix) {
    for (const node of layer.data) {
      let entity = state.get(node.path);
      if (entity && !cloned.has(node.path)) {
        entity = {
          path: entity.path,
          components: new Map(entity.components),
          children: new Map(entity.children),
          inherits: new Map(entity.inherits),
          deleted: entity.deleted,
          explicitDeleted: entity.explicitDeleted,
        };
        state.set(node.path, entity);
      } else if (!entity) {
        entity = entityFor(state, node.path);
      }
      cloned.add(node.path);
      applyNodeCow(entity, node);
    }
  }
  // Shell equivalence: a suffix that nulls every attribute away leaves an
  // entity the reference extraction would drop — drop it here too. Only
  // cloned entities can have changed, so only they need the check.
  for (const path of cloned) {
    const entity = state.get(path);
    if (entity && isEmptyShell(entity)) state.delete(path);
  }
  return state;
}

function entityFor(state: StackState, path: string): EntityState {
  let entity = state.get(path);
  if (!entity) {
    entity = {
      path,
      components: new Map(),
      children: new Map(),
      inherits: new Map(),
      deleted: false,
      explicitDeleted: false,
    };
    state.set(path, entity);
  }
  return entity;
}

function isEmptyShell(entity: EntityState): boolean {
  return (
    entity.components.size === 0 &&
    entity.children.size === 0 &&
    entity.inherits.size === 0 &&
    !entity.deleted
  );
}

function dropEmptyShells(state: StackState): void {
  for (const [path, entity] of state) {
    if (isEmptyShell(entity)) state.delete(path);
  }
}

/**
 * `applyNode` for cloned side entities: component objects are copied
 * before mutation so ancestor-shared references are never written through
 * — reference equality stays a valid "unchanged" signal in the matrix.
 * Delegates to `applyNodeToEntity` (see its docstring) so every other
 * branch — the DELETED tombstone, the DERIVED skip, child/inherit slot
 * handling — stays structurally identical to `applyNode`, not merely
 * copy-pasted and hoped to stay in sync.
 */
export function applyNodeCow(entity: EntityState, node: IfcxNode): void {
  applyNodeToEntity(entity, node, { cow: true });
}

/** Hash + value snapshot for conflict records and fold detection. */
export function snapshotOf(attributes: ComponentAttributes): ComponentSnapshot {
  return { hash: stableHash(canonicalStringify(attributes)), attributes };
}

/**
 * Exact content equality between two attribute maps — not merely hash
 * equality.
 *
 * Every caller in this package (`three-way.ts`, `state-diff.ts`,
 * `inverse.ts`) uses `snapshotOf`'s hash to decide a merge outcome: fold two
 * edits together, treat a side as "didn't touch it", or skip emitting a
 * revert op. `stableHash` is a 64-bit FNV-1a hash — strong, but explicitly
 * not cryptographic (see its docstring in `@ifc-lite/diff`) — and unlike
 * `packages/diff`'s content-match pass, which requires an independent
 * signal (component sub-hash agreement, often a geometry hash too) before
 * trusting a `dataHash` match, none of the hash comparisons in this package
 * had any fallback. A collision would silently fold two genuinely different
 * edits — one vanishes with no conflict raised — or silently skip reverting
 * a component that actually changed.
 *
 * Call this only after the hash already compared equal: it's the expensive
 * half of a cheap-then-exact check, not a replacement for hashing. Callers
 * keep the fast hash comparison as the common-case rejection and add this
 * as the verifying fallback exactly where the two lines currently agree.
 */
export function attributesContentEqual(
  x: ComponentAttributes | undefined,
  y: ComponentAttributes | undefined,
): boolean {
  if (x === y) return true;
  if (x === undefined || y === undefined) return false;
  return canonicalStringify(x) === canonicalStringify(y);
}

/**
 * Unified view used by the matrix: real components plus `child:<name>` /
 * `inherit:<role>` pseudo-components whose single attribute is the
 * referenced path. Both are relation edges, so divergent edits surface
 * as `hierarchy` conflicts.
 */
export function componentEntries(entity: EntityState): Map<ComponentKey, ComponentAttributes> {
  const entries = new Map<ComponentKey, ComponentAttributes>(entity.components);
  for (const [name, child] of entity.children) {
    entries.set(`child:${name}`, { child });
  }
  for (const [role, target] of entity.inherits) {
    entries.set(`inherit:${role}`, { inherit: target });
  }
  return entries;
}
