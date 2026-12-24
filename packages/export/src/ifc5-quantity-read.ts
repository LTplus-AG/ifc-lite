/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The quantities of an element for an IFCX export, as the session shows them, and those that cannot be read (#15039). */

import type { QuantitySet } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { effectiveMetadataRecord, extractQuantitiesOnDemand, OccurrenceQuantityReadError, type IfcDataStore } from '@ifc-lite/parser';

const COMPLEX_QUANTITY = 'IFCPHYSICALCOMPLEXQUANTITY';

export interface QuantityRead {
  sets: readonly QuantitySet[];
  /** Quantities that are in the model and not in `sets`. */
  missing: readonly { setName: string; quantityName: string; reason: 'grouped' | 'unreadable' }[];
}

const refsOf = (value: unknown): number[] => (Array.isArray(value) ? value : []).flatMap((ref) => {
  const id = typeof ref === 'number' ? ref : typeof ref === 'string' && /^#\d+$/.test(ref) ? Number(ref.slice(1)) : null;
  return id === null ? [] : [id];
});

export class Ifc5QuantityReader {
  /** The view, if it can answer for single records: older integrations can supply shims that cannot. */
  private readonly records: MutablePropertyView | undefined;
  private readonly hasComplex: boolean;

  constructor(private readonly store: IfcDataStore, private readonly view: MutablePropertyView | null) {
    const records = typeof view?.getPositionalMutationsForEntity === 'function' ? view : undefined;
    this.records = records;
    // @raw-entity-enumeration-ok only asks whether the model can have such a record; each one is read through the view
    this.hasComplex = Boolean(store.entityIndex?.byType.get(COMPLEX_QUANTITY)?.length || (records && (
      records.getNewEntitiesOfType?.(COMPLEX_QUANTITY).next().done === false
      || [...records.getTypeMutations?.().values() ?? []].some(({ newType }) => newType.toUpperCase() === COMPLEX_QUANTITY))));
  }

  /** The records of the file, with edits of the records themselves if asked for; also where the parser deferred them. */
  private fromRecords(id: number, edited: boolean): QuantitySet[] {
    return this.store.source?.length && this.store.onDemandQuantityMap?.has(id)
      ? extractQuantitiesOnDemand(this.store, id, edited ? this.records : undefined) : this.store.quantities?.getForEntity(id) ?? [];
  }

  private sets(entityId: number): readonly QuantitySet[] {
    const { view } = this;
    if (typeof view?.getQuantitiesForEntity !== 'function') return this.fromRecords(entityId, true);
    // The reader of the session comes first: it also has the quantities of new elements and of edited shapes.
    return view.getQuantitiesForEntity(entityId, view.hasQuantityBase?.() ? undefined : (id) => this.fromRecords(id, true));
  }

  read(entityId: number): QuantityRead {
    const grouped = this.hasComplex ? this.complex(entityId) : [];
    try {
      return { sets: this.sets(entityId), missing: grouped };
    } catch (error) {
      if (!(error instanceof OccurrenceQuantityReadError)) throw error;
      const known = this.fromRecords(this.baseOf(entityId), false);
      if (known.length === 0) throw error;
      const unreadable = known.flatMap(({ name: setName, quantities }) => quantities.map(({ name }) => ({ setName, quantityName: name, reason: 'unreadable' as const })));
      return { sets: [], missing: [...unreadable, ...grouped] };
    }
  }

  private baseOf(entityId: number): number {
    return this.view?.resolveBaseEntityId?.(entityId) ?? entityId;
  }

  /** The flat reader passes over an `IfcPhysicalComplexQuantity`, and over a set that has nothing else. */
  private complex(entityId: number): QuantityRead['missing'] {
    return (this.store.onDemandQuantityMap?.get(this.baseOf(entityId)) ?? []).flatMap((setId) => {
      const set = effectiveMetadataRecord(this.store, setId, this.records);
      const setName = typeof set?.attributes[2] === 'string' ? set.attributes[2] : '';
      if (set?.type.toUpperCase() !== 'IFCELEMENTQUANTITY' || this.view?.isQuantitySetDeleted?.(entityId, setName)) return [];
      return refsOf(set.attributes[5]).flatMap((id) => {
        const member = effectiveMetadataRecord(this.store, id, this.records);
        if (member?.type.toUpperCase() !== COMPLEX_QUANTITY) return [];
        const name = member.attributes[0];
        return [{ setName, quantityName: typeof name === 'string' && name ? name : `#${id}`, reason: 'grouped' as const }];
      });
    });
  }
}
