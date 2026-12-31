/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The quantity sets of the file, from their records as the session has them (#15039).
 *
 * The flat reader of the parser passes over what it cannot give a number, and gives a cleared value as 0.
 * Here such a member stays in its set as an open row: its value is `NaN`, and `openMember` says what it is.
 * One set is read at a time, so an unreadable one costs only its own quantities.
 */

import { QuantityType, type Quantity, type QuantitySet } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import {
  effectiveMetadataRecord, extractQuantitiesOnDemand, getInheritanceChainAcrossSchemas, OccurrenceQuantityReadError, type IfcDataStore,
} from '@ifc-lite/parser';

export interface OpenMember {
  /** The name of the member, or `#id` where it has none. */
  label: string;
  reason: 'grouped' | 'unreadable';
  /** The record of a group. */
  groupId?: number;
}

/** The parser reads no more members of one set with the edits of a session. */
const MAX_MEMBERS = 4096;
/** `HasPropertySets` of a type and `Quantities` of a set. */
const REFERENCES = 5;
const VALUE = 3;
/** The only element of the store that reads one set. */
const ONE = 0;

const refOf = (value: unknown): number | null =>
  typeof value === 'number' ? value : typeof value === 'string' && /^#\d+$/.test(value) ? Number(value.slice(1)) : null;
const refsOf = (value: unknown): number[] => (Array.isArray(value) ? value : []).flatMap((ref) => refOf(ref) ?? []);

export class Ifc5QuantityRecords {
  private readonly open = new WeakMap<Quantity, OpenMember>();
  private readonly memberIds = new WeakMap<Quantity, number>();
  private readonly typeClasses = new Map<string, boolean>();
  private readonly setToRead = new Map<number, number[]>();
  private readonly oneSet: IfcDataStore;

  constructor(private readonly store: IfcDataStore, private readonly view: MutablePropertyView | undefined) {
    this.oneSet = Object.create(store, { onDemandQuantityMap: { value: this.setToRead } });
  }

  openMember(quantity: Quantity): OpenMember | undefined {
    return this.open.get(quantity);
  }

  memberId(quantity: Quantity): number | undefined {
    return this.memberIds.get(quantity);
  }

  /** `null` for an element the file has no quantity set for. */
  setsOf(id: number): QuantitySet[] | null {
    const { store } = this;
    if (store.source?.length && store.onDemandQuantityMap) {
      const own = this.setsOfType(id);
      const related = (store.onDemandQuantityMap.get(id) ?? []).filter((setId) => !own.ids.includes(setId));
      if (own.ids.length + related.length > 0) {
        return [...own.ids.flatMap((setId) => (own.readable ? this.read(setId) : this.unreadable(setId))), ...[...new Set(related)].flatMap((setId) => this.read(setId))];
      }
    }
    const table = store.quantities?.getForEntity(id) ?? [];
    return table.length > 0 ? table : null;
  }

  /** The sets a type names itself, without a relationship. */
  private setsOfType(id: number): { ids: number[]; readable: boolean } {
    const type = this.store.entities.getTypeName(id);
    let isType = this.typeClasses.get(type);
    if (isType === undefined) this.typeClasses.set(type, isType = getInheritanceChainAcrossSchemas(type).includes('IfcTypeObject'));
    if (!isType) return { ids: [], readable: true };
    const current = effectiveMetadataRecord(this.store, id, this.view)?.attributes[REFERENCES] ?? null;
    const readable = current === null || Array.isArray(current);
    return { ids: [...new Set(refsOf(readable ? current : effectiveMetadataRecord(this.store, id)?.attributes[REFERENCES]))], readable };
  }

  private flat(setId: number, view?: MutablePropertyView): Quantity[] {
    this.setToRead.set(ONE, [setId]);
    return extractQuantitiesOnDemand(this.oneSet, ONE, view)[0]?.quantities ?? [];
  }

  private read(setId: number): QuantitySet[] {
    const set = this.setRecord(setId);
    if (!set) return [];
    try {
      return this.asSet(setId, set, this.members(setId, set[REFERENCES], this.flat(setId, this.view), this.view));
    } catch (error) {
      if (!(error instanceof OccurrenceQuantityReadError)) throw error;
      return this.unreadable(setId);
    }
  }

  /** A set whose members the session cannot read any more: those of the file are named. */
  private unreadable(setId: number): QuantitySet[] {
    const set = this.setRecord(setId);
    if (!set) return [];
    const inFile = this.members(setId, effectiveMetadataRecord(this.oneSet, setId)?.attributes[REFERENCES], this.flat(setId));
    return this.asSet(setId, set, inFile.map((quantity) => this.openRow({ label: this.open.get(quantity)?.label ?? quantity.name, reason: 'unreadable' }, quantity)));
  }

  private setRecord(setId: number): readonly unknown[] | null {
    const set = effectiveMetadataRecord(this.oneSet, setId, this.view);
    return set?.type.toUpperCase() === 'IFCELEMENTQUANTITY' ? set.attributes : null;
  }

  private asSet(setId: number, [globalId, , name]: readonly unknown[], quantities: Quantity[]): QuantitySet[] {
    if (quantities.length === 0) return [];
    const set = { name: typeof name === 'string' ? name : '', ...(typeof globalId === 'string' ? { globalId } : {}), quantities };
    // The session finds a set it took off an element by this id.
    return [Object.defineProperty(set, 'expressId', { value: setId })];
  }

  /**
   * An edit in the quantity panel finds the member under the name of `row` and gives it a value again.
   * Without `row` nothing finds it: a group or a member without a name is no quantity the panel could edit.
   */
  private openRow(member: OpenMember, row: Quantity = { name: `\0${member.label}`, type: QuantityType.Count, value: 0 }): Quantity {
    const quantity = { ...row, value: Number.NaN };
    this.open.set(quantity, member);
    return quantity;
  }

  /** `flat`, with an open row for each member that has no number there. */
  private members(setId: number, refs: unknown, flat: Quantity[], view?: MutablePropertyView): Quantity[] {
    const rest = (): Quantity => this.openRow({ label: `#${setId}`, reason: 'unreadable' });
    if (!Array.isArray(refs)) return refs === null || refs === undefined ? flat : [rest()];
    const cleared = (row: Quantity): Quantity => this.openRow({ label: row.name, reason: 'unreadable' }, row);
    if (refs.length === flat.length && !flat.some(({ value }) => value === 0)) {
      for (let i = 0; i < refs.length; i++) {
        const id = refOf(refs[i]);
        if (id !== null) this.memberIds.set(flat[i], id);
      }
      return flat;
    }
    if (refs.length > MAX_MEMBERS) return [...flat.map((row) => (row.value === 0 ? cleared(row) : row)), rest()];

    let next = 0;
    return refs.flatMap((ref: unknown) => {
      const id = refOf(ref);
      if (id === null) return rest();
      const member = effectiveMetadataRecord(this.oneSet, id, view);
      if (!member) return view?.isDeleted(id) ? [] : this.openRow({ label: `#${id}`, reason: 'unreadable' });
      const [name, value] = [member.attributes[0], member.attributes[VALUE]];
      const isNamed = typeof name === 'string' && name !== '';
      if (member.type.toUpperCase() === 'IFCPHYSICALCOMPLEXQUANTITY') return this.openRow({ label: isNamed ? name : `#${id}`, reason: 'grouped', groupId: id });
      // The flat reader passes over a member without a name, and over a number that is too large.
      if (!isNamed) return this.openRow({ label: `#${id}`, reason: 'unreadable' });
      if (flat[next]?.name !== name) return cleared({ name, type: QuantityType.Count, value: 0 });
      const row = flat[next++];
      if (typeof value === 'number' && Number.isFinite(value)) {
        this.memberIds.set(row, id);
        return row;
      }
      return cleared(row);
    });
  }
}
