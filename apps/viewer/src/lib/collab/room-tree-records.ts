/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcxNode } from '@ifc-lite/ifcx';
import { PROPERTY } from './room-tree-index';
import { isTreeRelation } from './tree-relations';

/** What the relationship records of a readable snapshot refer to, by path. */
export type TreeReferences = Map<string, Readonly<Record<string, unknown>>>;

/**
 * Remember what the relationship records of `nodes` refer to. A readable snapshot has each element in one place, with
 * its records saying the same, also when the document itself is not that far yet (#14789).
 */
export function keepTreeReferences(into: TreeReferences, nodes: readonly IfcxNode[]): void {
  for (const { path, attributes } of nodes) {
    const kind = attributes?.['bsi::ifc::class'];
    if (!attributes || !kind || typeof kind !== 'object' || !('code' in kind) || typeof kind.code !== 'string' || !isTreeRelation(kind.code)) continue;
    into.set(path, Object.fromEntries(Object.entries(attributes).filter(([name, value]) => name.startsWith(PROPERTY) && typeof value === 'object')));
  }
}

/** An entity of the document with the references of the snapshot, which can have a record that the document lacks. */
export function withTreeReferences<T extends { attributes: Record<string, unknown> }>(
  entity: T | undefined, references: Readonly<Record<string, unknown>> | undefined,
): { attributes: Record<string, unknown> } | undefined {
  return references ? { ...entity, attributes: { ...entity?.attributes, ...references } } : entity;
}
