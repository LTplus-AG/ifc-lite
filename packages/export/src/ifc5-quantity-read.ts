/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The quantities of an element for an IFCX export, as the session shows them, and those that cannot be read (#15039). */

import type { Quantity, QuantitySet } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { OccurrenceQuantityReadError, type IfcDataStore } from '@ifc-lite/parser';
import { Ifc5QuantityRecords, type OpenMember } from './ifc5-quantity-records.js';

/**
 * Where a value comes from that is no value of the file:
 * `derived`: the session measured it from the shape.
 * `entered`: the user typed it over a measured one.
 */
export type QuantityOrigin = 'derived' | 'entered';

export interface QuantityRow {
  setName: string;
  quantity: Quantity;
  origin?: QuantityOrigin;
  /** The quantity is in the model, and has no number to write. */
  missing?: OpenMember['reason'];
}

type OriginOf = (setName: string, quantity: Quantity) => QuantityOrigin | undefined;

export class Ifc5QuantityReader {
  private readonly records: Ifc5QuantityRecords;
  /** The sets of the file that the session measured again after an edit of the shape; `null` where it cannot list them. */
  private remeasured: ReadonlyMap<number, ReadonlySet<string>> | null | undefined;

  constructor(store: IfcDataStore, private readonly view: MutablePropertyView | null) {
    // Older integrations can supply shims that cannot answer for single records.
    this.records = new Ifc5QuantityRecords(store, typeof view?.getPositionalMutationsForEntity === 'function' ? view : undefined);
  }

  /**
   * The records of the file come first, with their edits: the reader of a session may know only the file, and it
   * says nothing about a member it cannot read. The session's own edits of quantities come on top.
   */
  read(entityId: number): QuantityRow[] {
    const { view } = this;
    const baseId = view?.resolveBaseEntityId?.(entityId) ?? entityId;
    const isNew = Boolean(view?.getNewEntity?.(baseId));
    const inFile = isNew ? null : this.records.setsOf(baseId);
    if (typeof view?.getQuantitiesForEntity !== 'function') return this.rows(inFile ?? []);
    if (inFile) {
      const sets = view.getQuantitiesForEntity(entityId, () => inFile);
      return entityId === baseId ? this.withRemeasured(view, entityId, sets) : this.rows(sets);
    }
    const sets = view.getQuantitiesForEntity(entityId);
    if (!isNew) return this.rows(sets);
    const typedSets = new Set(view.getQuantitiesForEntity(entityId, () => []).map(({ name }) => name));
    return this.rows(sets, (setName, { name }) => (typedSets.has(setName) ? undefined
      : view.getQuantityMutation?.(entityId, setName, name) ? 'entered' : 'derived'));
  }

  private rows(sets: readonly QuantitySet[], originOf?: OriginOf): QuantityRow[] {
    const groups = new Set<number>();
    return sets.flatMap(({ name: setName, quantities }) => quantities.flatMap((quantity): QuantityRow[] => {
      const open = this.records.openMember(quantity);
      if (!open) return [{ setName, quantity, origin: originOf?.(setName, quantity) }];
      if (open.groupId !== undefined) {
        if (groups.has(open.groupId)) return [];
        groups.add(open.groupId);
      }
      return [{ setName, quantity: { ...quantity, name: open.label }, missing: open.reason }];
    }));
  }

  /** The sets of `entityId` that the session measured again: a value that differs from the record's is measured. */
  private withRemeasured(view: MutablePropertyView, entityId: number, sets: readonly QuantitySet[]): QuantityRow[] {
    const names = this.remeasuredSets(view)?.get(entityId);
    if (this.remeasured && !names) return this.rows(sets);
    let shown: readonly QuantitySet[];
    try {
      shown = view.getQuantitiesForEntity(entityId);
    } catch (error) {
      // An unreadable record: the session shows nothing at all for this element, so there is nothing measured to take over.
      if (!(error instanceof OccurrenceQuantityReadError)) throw error;
      return this.rows(sets);
    }
    const measured = new WeakSet<Quantity>();
    return this.rows(sets.map((set) => {
      const now = !names || names.has(set.name) ? shown.find(({ name, globalId }) => name === set.name && globalId === set.globalId) : undefined;
      if (!now) return set;
      const own = [...set.quantities];
      const quantities = now.quantities.map((quantity) => {
        const at = own.findIndex(({ name }) => name === quantity.name);
        const before = at < 0 ? undefined : own.splice(at, 1)[0];
        // The session shows a cleared value as 0.
        if (before && before.type === quantity.type && (before.value === quantity.value || (quantity.value === 0 && this.records.openMember(before)))) return before;
        measured.add(quantity);
        return quantity;
      });
      return { ...set, quantities: [...quantities, ...own.filter((quantity) => this.records.openMember(quantity))] };
    }), (_setName, quantity) => (measured.has(quantity) ? 'derived' : undefined));
  }

  private remeasuredSets(view: MutablePropertyView): ReadonlyMap<number, ReadonlySet<string>> | null {
    if (this.remeasured !== undefined) return this.remeasured;
    const sets = new Map<number, Set<string>>();
    try {
      for (const { entityId, setName } of view.getQuantityBaseRevisions?.() ?? []) sets.set(entityId, (sets.get(entityId) ?? new Set()).add(setName));
      this.remeasured = sets;
    } catch (error) {
      // One unreadable record stops the list. Then each element is compared with what the session shows for it.
      if (!(error instanceof OccurrenceQuantityReadError)) throw error;
      this.remeasured = null;
    }
    return this.remeasured;
  }
}
