/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Parent and child edges of the IFC5 tree, and how relation endpoints are read (see ifc5-tree-scope.ts). */

import { authoredEntityRefs } from './effective-index.js';

/** One kind of relation (decomposition or containment) as edges in both directions. */
export interface RelationEdges {
  childrenByParent: Map<number, number[]>;
  parentsByChild: Map<number, number[]>;
  parentSetsByChild: Map<number, Set<number>>;
  /** The relation records that place each child. */
  relationsByChild: Map<number, number[]>;
}

export function newEdges(): RelationEdges {
  return { childrenByParent: new Map(), parentsByChild: new Map(), parentSetsByChild: new Map(), relationsByChild: new Map() };
}
function parsedSingleRef(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;
}

function parsedRefs(value: unknown): number[] {
  if (Array.isArray(value)) return value.flatMap(parsedRefs);
  const id = parsedSingleRef(value);
  return id === undefined ? [] : [id];
}

function authoredKnownRefs(value: unknown): number[] {
  const found: number[] = [];
  const pending: unknown[] = [value];
  const seen = new WeakSet<object>();
  while (pending.length > 0) {
    const current = pending.pop();
    if (Array.isArray(current)) {
      if (seen.has(current)) continue;
      seen.add(current);
      for (let i = current.length - 1; i >= 0; i--) pending.push(current[i]);
      continue;
    }
    const numeric = parsedSingleRef(current);
    found.push(...(numeric === undefined
      ? authoredEntityRefs(current as Parameters<typeof authoredEntityRefs>[0])
      : [numeric]));
  }
  return found;
}

export function refs(value: unknown, authored: boolean): number[] {
  return authored ? authoredKnownRefs(value) : parsedRefs(value);
}

function appendChild(edges: RelationEdges, parentId: number, childId: number): void {
  if (parentId === childId) return;
  const children = edges.childrenByParent.get(parentId) ?? [];
  children.push(childId); // duplicates are harmless to the visited-set closure
  edges.childrenByParent.set(parentId, children);
}

function appendCandidate(edges: RelationEdges, childId: number, parentId: number): void {
  if (parentId === childId) return;
  const seen = edges.parentSetsByChild.get(childId) ?? new Set<number>();
  if (seen.has(parentId)) return;
  seen.add(parentId);
  edges.parentSetsByChild.set(childId, seen);
  const parents = edges.parentsByChild.get(childId) ?? [];
  parents.push(parentId);
  edges.parentsByChild.set(childId, parents);
}

/** `relation`: the record that states the edge. The relations of an IFCX file have none. */
export function addEdge(edges: RelationEdges, parentId: number, childId: number, relation?: number): void {
  appendChild(edges, parentId, childId);
  appendCandidate(edges, childId, parentId);
  if (relation === undefined) return;
  const relations = edges.relationsByChild.get(childId);
  if (relations) relations.push(relation);
  else edges.relationsByChild.set(childId, [relation]);
}
