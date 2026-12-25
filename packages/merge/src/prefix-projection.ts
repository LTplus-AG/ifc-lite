/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Tombstone-aware prefix projection for stack states (05 §5.7).
 *
 * Given a shared `prefix` stack and N `suffixes`, projects `prefix` and
 * each `prefix + suffix` onto the minimal subset of entity paths whose
 * composed state can differ or affect shadowed-conflict escalation.
 *
 * Untouched entities and components keep the SAME object references across
 * projected states so downstream matrix/diff/inverse walks skip hashing
 * them via reference equality.
 *
 * Map insertion order of `base` and every `side` is an exact subsequence of
 * `extractStackState`, including entities that were empty shells in `prefix`
 * and later populated in a suffix.
 */

import type { IfcxFile } from '@ifc-lite/ifcx';
import { IFCLITE_ATTR } from '@ifc-lite/ifcx';
import type { EntityState, StackState } from './component-state.js';
import { applyNode, applyNodeCow, entityFor, isEmptyShell } from './component-state.js';

export interface ProjectedStacks {
  base: StackState;
  sides: StackState[];
}

export interface ProjectedStates {
  a: StackState;
  o: StackState;
  t: StackState;
}

/**
 * True when two layers are identical: same document by reference, or by
 * content address (equal blake3 ids imply identical canonical bytes;
 * non-blake3 test ids only count when reference-equal).
 */
export function layersEqual(a: IfcxFile, b: IfcxFile): boolean {
  if (a === b) return true;
  const id = a.header.id;
  return id.startsWith('blake3:') && b.header.id === id;
}

export function commonPrefixLength(a: readonly IfcxFile[], b: readonly IfcxFile[]): number {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && layersEqual(a[i], b[i])) i++;
  return i;
}

export function commonPrefixLength3(
  a: readonly IfcxFile[],
  b: readonly IfcxFile[],
  c: readonly IfcxFile[]
): number {
  const n = Math.min(a.length, b.length, c.length);
  let i = 0;
  while (i < n && layersEqual(a[i], b[i]) && layersEqual(a[i], c[i])) i++;
  return i;
}

function hasDeletedAttr(attrs: Record<string, unknown> | undefined): boolean {
  return attrs !== undefined && Object.prototype.hasOwnProperty.call(attrs, IFCLITE_ATTR.DELETED);
}

function foldPrefixTouched(prefix: readonly IfcxFile[], touched: ReadonlySet<string>): StackState {
  const state: StackState = new Map();
  for (const layer of prefix) {
    for (const node of layer.data) {
      if (!touched.has(node.path)) continue;
      applyNode(entityFor(state, node.path), node);
    }
  }
  return state;
}

function collectEmptyShells(state: StackState): string[] {
  const empty: string[] = [];
  for (const [path, entity] of state) {
    if (isEmptyShell(entity)) empty.push(path);
  }
  return empty;
}

/** Clone-on-write side state: prefix refs shared until a suffix node hits the path. */
function projectSideRaw(
  aRaw: StackState,
  suffix: readonly IfcxFile[],
  emptyInRaw: readonly string[]
): StackState {
  const state: StackState = new Map(aRaw);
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
  // Drop shells that were empty in prefix and stayed empty here, plus shells
  // emptied by this suffix. Keeping emptyInRaw in aRaw until here preserves
  // exact first-appearance Map order when a suffix populates an empty shell.
  for (const path of emptyInRaw) {
    const entity = state.get(path);
    if (entity && isEmptyShell(entity)) state.delete(path);
  }
  for (const path of cloned) {
    const entity = state.get(path);
    if (entity && isEmptyShell(entity)) state.delete(path);
  }
  return state;
}

function finalizeWithoutTombstones(
  aRaw: StackState,
  suffixes: readonly (readonly IfcxFile[])[]
): ProjectedStacks {
  const emptyInRaw = collectEmptyShells(aRaw);
  const sides = suffixes.map((s) => projectSideRaw(aRaw, s, emptyInRaw));
  for (const path of emptyInRaw) aRaw.delete(path);
  return { base: aRaw, sides };
}

function propagateTombstonesCow(state: StackState, sharedWith: StackState): void {
  const queue: string[] = [];
  for (const entity of state.values()) {
    if (entity.deleted) queue.push(entity.path);
  }
  while (queue.length > 0) {
    const path = queue.pop();
    const entity = path === undefined ? undefined : state.get(path);
    if (!entity) continue;
    for (const childPath of entity.children.values()) {
      const child = state.get(childPath);
      if (!child || child.deleted) continue;
      if (sharedWith.get(childPath) === child) {
        const copy: EntityState = { ...child, deleted: true };
        state.set(childPath, copy);
      } else {
        child.deleted = true;
      }
      queue.push(childPath);
    }
  }
}

interface SuffixScan {
  touched: Set<string>;
  deletePaths: Set<string>;
  childPaths: Set<string>;
  children: Map<string, Set<string>>;
  hasDeleteTrue: boolean;
}

function scanSuffixes(suffixes: readonly (readonly IfcxFile[])[]): SuffixScan {
  const touched = new Set<string>();
  const deletePaths = new Set<string>();
  const childPaths = new Set<string>();
  const children = new Map<string, Set<string>>();
  let hasDeleteTrue = false;

  for (const suffix of suffixes) {
    for (const layer of suffix) {
      for (const node of layer.data) {
        touched.add(node.path);
        if (hasDeletedAttr(node.attributes)) {
          deletePaths.add(node.path);
          if (node.attributes?.[IFCLITE_ATTR.DELETED] === true) hasDeleteTrue = true;
        }
        if (node.children) {
          childPaths.add(node.path);
          let set = children.get(node.path);
          for (const child of Object.values(node.children)) {
            if (child === null) continue;
            if (!set) {
              set = new Set();
              children.set(node.path, set);
            }
            set.add(child);
          }
        }
      }
    }
  }
  return { touched, deletePaths, childPaths, children, hasDeleteTrue };
}

function scanPrefixGraph(prefix: readonly IfcxFile[]): {
  ancChildren: Map<string, Map<string, string>>;
  ancExplicitDel: Set<string>;
} {
  const ancChildren = new Map<string, Map<string, string>>();
  const ancExplicitDel = new Set<string>();
  for (const layer of prefix) {
    for (const node of layer.data) {
      if (node.children) {
        let cmap = ancChildren.get(node.path);
        for (const [slot, child] of Object.entries(node.children)) {
          if (child === null) {
            cmap?.delete(slot);
            if (cmap && cmap.size === 0) ancChildren.delete(node.path);
          } else {
            if (!cmap) {
              cmap = new Map();
              ancChildren.set(node.path, cmap);
            }
            cmap.set(slot, child);
          }
        }
      }
      if (hasDeletedAttr(node.attributes)) {
        if (node.attributes?.[IFCLITE_ATTR.DELETED] === true) ancExplicitDel.add(node.path);
        else ancExplicitDel.delete(node.path);
      }
    }
  }
  return { ancChildren, ancExplicitDel };
}

function buildAncestorParents(
  ancChildren: Map<string, Map<string, string>>
): Map<string, string | Set<string>> {
  const parents = new Map<string, string | Set<string>>();
  for (const [parent, cmap] of ancChildren) {
    for (const child of cmap.values()) {
      const existing = parents.get(child);
      if (existing === undefined) {
        parents.set(child, parent);
      } else if (typeof existing === 'string') {
        if (existing !== parent) parents.set(child, new Set([existing, parent]));
      } else {
        existing.add(parent);
      }
    }
  }
  return parents;
}

function expandTouchedForTombstones(
  scan: SuffixScan,
  ancChildren: Map<string, Map<string, string>>,
  ancExplicitDel: Set<string>
): void {
  // 1) Explicit tombstones + shadow-dead descendants in prefix.
  const ancDead = new Set<string>(ancExplicitDel);
  const ancQ = [...ancExplicitDel];
  while (ancQ.length > 0) {
    const p = ancQ.pop();
    const cmap = p === undefined ? undefined : ancChildren.get(p);
    if (!cmap) continue;
    for (const child of cmap.values()) {
      if (!ancDead.has(child)) {
        ancDead.add(child);
        ancQ.push(child);
      }
    }
  }

  // 2) Downward closure from suffix delete/undelete roots and dead prefix
  // nodes whose children changed in a suffix. Live child edits on live nodes
  // cannot flip any tombstone state, so they do not pull in whole subtrees.
  const downSeen = new Set<string>();
  const downQ: string[] = [];
  const pushDown = (p: string): void => {
    if (!downSeen.has(p)) {
      downSeen.add(p);
      downQ.push(p);
    }
  };
  for (const p of scan.deletePaths) pushDown(p);
  for (const p of scan.childPaths) {
    if (ancDead.has(p)) pushDown(p);
  }
  while (downQ.length > 0) {
    const p = downQ.pop();
    if (p === undefined) break;
    scan.touched.add(p);
    const cmap = ancChildren.get(p);
    if (cmap) for (const child of cmap.values()) pushDown(child);
    const sc = scan.children.get(p);
    if (sc) for (const child of sc) pushDown(child);
  }

  // 3) Upward closure for any touched path that may be dead in prefix or any
  // suffix: pulls its prefix parent chain so shadow propagation (e.g. a
  // second deleted parent) and escalateShadowedConflicts see exact parents
  // and insertion order. Reverse parent map is built lazily.
  const upQ: string[] = [];
  const upSeen = new Set<string>();
  for (const p of scan.touched) {
    if (ancDead.has(p) || downSeen.has(p)) {
      upSeen.add(p);
      upQ.push(p);
    }
  }
  if (upQ.length === 0) return;

  const ancParents = buildAncestorParents(ancChildren);
  const visitParent = (parent: string): void => {
    scan.touched.add(parent);
    if (!upSeen.has(parent) && (ancDead.has(parent) || downSeen.has(parent))) {
      upSeen.add(parent);
      upQ.push(parent);
    }
  };
  while (upQ.length > 0) {
    const p = upQ.pop();
    const parents = p === undefined ? undefined : ancParents.get(p);
    if (parents === undefined) continue;
    if (typeof parents === 'string') visitParent(parents);
    else for (const parent of parents) visitParent(parent);
  }
}

/**
 * Project `prefix` and each `prefix + suffix` onto the minimal set of paths
 * that can differ or participate in shadowed-conflict escalation.
 */
export function projectStacks(
  prefix: readonly IfcxFile[],
  suffixes: readonly (readonly IfcxFile[])[]
): ProjectedStacks {
  const scan = scanSuffixes(suffixes);
  if (scan.touched.size === 0) {
    return { base: new Map(), sides: suffixes.map(() => new Map()) };
  }

  // Single-pass tombstone-free fast path when no suffix carries a delete opinion.
  if (scan.deletePaths.size === 0) {
    const aRaw: StackState = new Map();
    let sawPrefixDelete = false;
    outer: for (const layer of prefix) {
      for (const node of layer.data) {
        if (hasDeletedAttr(node.attributes)) {
          sawPrefixDelete = true;
          break outer;
        }
        if (!scan.touched.has(node.path)) continue;
        applyNode(entityFor(aRaw, node.path), node);
      }
    }
    if (!sawPrefixDelete) {
      return finalizeWithoutTombstones(aRaw, suffixes);
    }
  }

  // Lightweight pass over prefix: track ONLY children edges and explicit deletes.
  const { ancChildren, ancExplicitDel } = scanPrefixGraph(prefix);
  if (ancExplicitDel.size === 0 && !scan.hasDeleteTrue) {
    return finalizeWithoutTombstones(foldPrefixTouched(prefix, scan.touched), suffixes);
  }

  expandTouchedForTombstones(scan, ancChildren, ancExplicitDel);

  const aRaw = foldPrefixTouched(prefix, scan.touched);
  const emptyInRaw = collectEmptyShells(aRaw);
  const sides = suffixes.map((s) => projectSideRaw(aRaw, s, emptyInRaw));

  const base: StackState = new Map(aRaw);
  for (const path of emptyInRaw) base.delete(path);

  propagateTombstonesCow(base, aRaw);
  for (const side of sides) propagateTombstonesCow(side, aRaw);
  return { base, sides };
}

/**
 * Project the three stack states onto the paths affected by the ours/theirs
 * suffixes when both sides share `ancestor` as a prefix. Works for both
 * tombstone-free and tombstone-bearing histories.
 */
export function projectStackStates(
  ancestor: readonly IfcxFile[],
  oursSuffix: readonly IfcxFile[],
  theirsSuffix: readonly IfcxFile[]
): ProjectedStates {
  const { base, sides } = projectStacks(ancestor, [oursSuffix, theirsSuffix]);
  return { a: base, o: sides[0], t: sides[1] };
}
