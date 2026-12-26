/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { effectiveReferencers } from '@ifc-lite/export';
import type { Mutation, MutablePropertyView } from '@ifc-lite/mutations';
import { getAttributeNamesAcrossSchemas, type IfcDataStore } from '@ifc-lite/parser';
import { getModelForRef } from '@/sdk/adapters/model-compat';
import type { ViewerState } from '../index.js';

/** Whether a live record names `id`, an added one. Only added records and edited slots can, and the view indexes
 * both, so the file is searched for none that nothing could name. */
function isNamed(store: IfcDataStore, view: MutablePropertyView, id: number): boolean {
  if (view.getNewEntitiesReferencing(id).next().done && view.getAttributeOverrideReferenceCandidates(id).length === 0) return false;
  return effectiveReferencers(store, view)(id).length > 0;
}

/** An undo that would leave a record pointing at an element that is gone. */
export class ElementInUseError extends Error {}

/** The records these values may refer to. As the view's own index does, a relationship's bare numbers count too. */
function addReferences(into: Set<number>, type: string, attributes: readonly unknown[]): void {
  const pending: unknown[] = [attributes], relates = /^IFCREL/i.test(type);
  for (let value = pending.pop(); value !== undefined; value = pending.pop()) {
    if (Array.isArray(value)) for (const item of value) pending.push(item ?? null);
    else if (typeof value === 'string') { if (/^\s*#\d+\s*$/.test(value)) into.add(Number(value.trim().slice(1))); }
    else if (relates && typeof value === 'number') into.add(value);
  }
}

/**
 * What undoing the creations of one step must leave (#14700). A step is undone newest record first, so whatever still
 * names a record when its turn comes is not part of the step: a copy or a group whose own step is gone from the history.
 *
 * The view's index answers for a small step. It reads again each record someone holds the values of whenever it is asked,
 * so for a slab of thousands of points the other records are read once instead.
 */
export class PartsInUse {
  private named: Set<number> | undefined;
  private readonly byIndex: boolean;
  /** What the parts left so far refer to, which stays with them. */
  private readonly held = new Set<number>();

  constructor(private readonly store: IfcDataStore | undefined, private readonly view: MutablePropertyView | undefined,
    private readonly created: ReadonlySet<number>) {
    this.byIndex = !view || view.getReferenceLookupSize() * created.size <= view.getNewEntityCount();
  }

  private namedByOthers(view: MutablePropertyView): Set<number> {
    const named = new Set<number>();
    for (const { expressId, type, attributes } of view.readNewEntities()) if (!this.created.has(expressId)) addReferences(named, type, attributes);
    return named;
  }

  /** Whether to leave this record: a placement, shape or other part (a record without a GlobalId) that is in use.
   * Throws for an element that is, since neither it nor what names it can go. */
  mustStay(id: number): boolean {
    const { store, view } = this;
    if (!store || !view || !view.hasNewEntity(id)) return false;
    const inUse = this.held.has(id);
    if (!inUse) {
      const named = this.byIndex ? !view.getNewEntitiesReferencing(id).next().done : (this.named ??= this.namedByOthers(view)).has(id);
      if (!named && view.getAttributeOverrideReferenceCandidates(id).length === 0) return false;
      if (effectiveReferencers(store, view)(id).length === 0) return false;
    }
    const record = view.readNewEntity(id)!;
    if (!inUse) {
      if (getAttributeNamesAcrossSchemas(record.type)[0] === 'GlobalId') throw new ElementInUseError(`#${id} is still in use`);
    }
    addReferences(this.held, record.type, record.attributes);
    return true;
  }
}

/** Whether a record these reversals removed is still named by a live one (#14700): a newer copy shares its source's
 * shape, a newer element stands on the placement an older add gave its storey, a newer group holds the element. */
export function leavesRecordInUse(state: ViewerState, reverted: readonly Mutation[]): boolean {
  return reverted.some(({ type, modelId, entityId }) => {
    const store = getModelForRef(state, modelId)?.ifcDataStore, view = state.mutationViews.get(modelId);
    return type === 'CREATE_ENTITY' && !!store && !!view && !view.hasNewEntity(entityId) && isNamed(store, view, entityId);
  });
}
