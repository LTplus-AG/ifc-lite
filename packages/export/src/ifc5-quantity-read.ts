/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The quantities of an element for an IFCX export, as the session shows them, and those that cannot be read (#15039). */

import type { Quantity, QuantitySet } from '@ifc-lite/data';
import type { MutablePropertyView, QuantityBaseRevision } from '@ifc-lite/mutations';
import { OccurrenceQuantityReadError, type IfcDataStore } from '@ifc-lite/parser';
import { writableQuantitySets, type QuantityRefusal } from './quantity-values.js';
import { Ifc5QuantityRecords, type OpenMember } from './ifc5-quantity-records.js';
import { copySetIdentity, setRecordId } from './step-overlay-property-base.js';

/**
 * Where a value comes from, which decides its unit:
 * `file`: a record of the file, or the user's own edit of it.
 * `derived`: the session measured it from the shape.
 * `entered`: the user typed it over a measured one.
 */
export type QuantityOrigin = 'file' | 'derived' | 'entered';

const FILE: readonly QuantityOrigin[] = ['file'];

export interface QuantityRow {
  setName: string;
  quantity: Quantity;
  /** Every origin the value can have. More than one where the session does not say which it is. */
  origins: readonly QuantityOrigin[];
  /** The quantity is in the model, and has no number to write. */
  missing?: OpenMember['reason'];
}

type OriginsOf = (setName: string, quantity: Quantity) => readonly QuantityOrigin[] | undefined;

const measuredOrEntered = (view: MutablePropertyView, entityId: number, setName: string, name: string): QuantityOrigin =>
  view.getQuantityMutation?.(entityId, setName, name) ? 'entered' : 'derived';

export class Ifc5QuantityReader {
  private readonly records: Ifc5QuantityRecords;
  /** The sets of the file that the session measured again after an edit of the shape; `null` where it cannot list them. */
  private remeasured: ReadonlyMap<number, readonly QuantityBaseRevision[]> | null | undefined;

  constructor(
    private readonly store: IfcDataStore, private readonly view: MutablePropertyView | null,
    private readonly report?: QuantityRefusal,
  ) {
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
    if (typeof view?.getQuantitiesForEntity !== 'function') return this.rows(entityId, inFile ?? [], undefined, undefined, inFile ?? undefined);
    if (inFile) {
      const sets = view.getQuantitiesForEntity(entityId, () => inFile);
      return entityId === baseId ? this.withRemeasured(view, entityId, sets, inFile) : this.rows(entityId, sets, undefined, undefined, inFile);
    }
    const sets = view.getQuantitiesForEntity(entityId);
    if (!isNew) return this.rows(entityId, sets);
    const typedSets = new Set(view.getQuantitiesForEntity(entityId, () => []).map(({ name }) => name));
    return this.rows(entityId, sets, (setName, { name }) => (typedSets.has(setName) ? FILE : [measuredOrEntered(view, entityId, setName, name)]));
  }

  private rows(
    entityId: number, sets: QuantitySet[], originsOf?: OriginsOf, inDoubt?: ReadonlySet<Quantity>,
    inFile?: readonly QuantitySet[],
  ): QuantityRow[] {
    const groups = new Set<number>();
    // Compare the final measured/edited projection against the opened file,
    // before applying SI conversion. A restored member has file units.
    const { view } = this;
    let writable = sets;
    if (view) {
      let sourceRecords: Ifc5QuantityRecords | undefined;
      let linked: Map<Quantity, number> | undefined;
      writable = writableQuantitySets(view, entityId, sets, () => {
        sourceRecords = new Ifc5QuantityRecords(this.store, undefined);
        if (inFile) linked = this.linkMemberIds(view, entityId, inFile, sets);
        return sourceRecords.setsOf(view.resolveBaseEntityId?.(entityId) ?? entityId) ?? [];
      }, this.report, 'IFCX', q => linked?.get(q) ?? this.records.memberId(q) ?? sourceRecords?.memberId(q));
    }
    return writable.flatMap(({ name: setName, quantities }) => quantities.flatMap((quantity): QuantityRow[] => {
      const open = this.records.openMember(quantity);
      const origins = originsOf?.(setName, quantity) ?? FILE;
      if (!open) return [{ setName, quantity, origins, missing: inDoubt?.has(quantity) ? 'unreadable' : undefined }];
      if (open.groupId !== undefined) {
        if (groups.has(open.groupId)) return [];
        groups.add(open.groupId);
      }
      return [{ setName, quantity: { ...quantity, name: open.label }, origins, missing: open.reason }];
    }));
  }

  /**
   * The rows of `entityId`, with what the session measured again in place of the record's value. Only its own list says
   * so. Without the list no row is replaced: where the session shows another value than the record, it is named.
   */
  private withRemeasured(view: MutablePropertyView, entityId: number, sets: QuantitySet[], inFile: readonly QuantitySet[]): QuantityRow[] {
    const listed = this.remeasuredSets(view);
    const revisions = listed?.get(entityId);
    if (listed && !revisions) return this.rows(entityId, sets, undefined, undefined, inFile);
    let shown: QuantitySet[];
    try {
      shown = [...view.getQuantitiesForEntity(entityId)];
    } catch (error) {
      // An unreadable record: the session shows nothing at all for this element, so there is nothing measured to take over.
      if (!(error instanceof OccurrenceQuantityReadError)) throw error;
      return this.rows(entityId, sets, undefined, undefined, inFile);
    }
    const revisionOf = new Map<QuantitySet, QuantityBaseRevision>();
    for (const revision of revisions ?? []) {
      const set = sets.find(({ name, globalId }) => name === revision.setName && (revision.globalId === undefined || revision.globalId === globalId));
      if (set) revisionOf.set(set, revision);
    }
    const origins = new Map<Quantity, readonly QuantityOrigin[]>();
    const inDoubt = new Set<Quantity>();
    const tagged = (quantity: Quantity, possible: readonly QuantityOrigin[]): Quantity => {
      origins.set(quantity, possible);
      return quantity;
    };
    const result = sets.map((set) => {
      const revision = revisionOf.get(set);
      const at = revisions && !revision ? -1 : shown.findIndex(({ name, globalId }) => name === set.name && globalId === set.globalId);
      if (at < 0) return set;
      const own = [...set.quantities];
      const quantities = shown.splice(at, 1)[0].quantities.map((quantity) => {
        const ownAt = own.findIndex(({ name }) => name === quantity.name);
        const before = ownAt < 0 ? undefined : own.splice(ownAt, 1)[0];
        if (before && revision?.measured?.includes(quantity.name) === false) return before;
        const measured = measuredOrEntered(view, entityId, set.name, quantity.name);
        if (before && !revision?.measured) {
          const isSame = this.records.openMember(before)
            // The session shows a cleared value as 0.
            ? !revision || quantity.value === 0
            : before.type === quantity.type && before.value === quantity.value;
          // Nobody says whether the number is the one of the record, or came out the same.
          if (isSame) return tagged(before, ['file', measured]);
        }
        if (!revision) inDoubt.add(quantity);
        return tagged(quantity, [measured]);
      });
      // What the session does not measure any more is out of date, and goes with its list.
      const rest = own.filter((quantity) => !revision || this.records.openMember(quantity));
      if (!revision) for (const quantity of rest) inDoubt.add(quantity);
      return copySetIdentity(set, { ...set, quantities: [...quantities, ...rest] });
    });
    return this.rows(entityId, result, (_setName, quantity) => origins.get(quantity), inDoubt, inFile);
  }

  /** Carry native member record ids onto rows that overlay edits or remeasurement cloned from `inFile`. */
  private linkMemberIds(
    view: MutablePropertyView, entityId: number, inFile: readonly QuantitySet[], sets: readonly QuantitySet[],
  ): Map<Quantity, number> {
    const ids = new Map<Quantity, number>();
    const bySetId = new Map<number, QuantitySet>();
    const byGuid = new Map<string, QuantitySet>();
    const byName = new Map<string, QuantitySet[]>();
    for (const set of inFile) {
      const id = setRecordId(set);
      if (id !== undefined && !bySetId.has(id)) bySetId.set(id, set);
      if (set.globalId && !byGuid.has(set.globalId)) byGuid.set(set.globalId, set);
      const group = byName.get(set.name) ?? [];
      group.push(set);
      byName.set(set.name, group);
    }
    const positions = new Map<string, number>();
    for (const set of sets) {
      const index = positions.get(set.name) ?? 0;
      positions.set(set.name, index + 1);
      const setId = setRecordId(set);
      if (view.isQuantitySetDeleted?.(entityId, set.name, setId)) continue;
      const base = (setId !== undefined ? bySetId.get(setId) : undefined)
        ?? (set.globalId ? byGuid.get(set.globalId) : byName.get(set.name)?.[index]);
      if (!base) continue;
      const direct = new Set(set.quantities);
      const pending = new Map<string, number[]>();
      for (const q of base.quantities) {
        if (direct.has(q)) continue;
        const id = this.records.memberId(q);
        if (id === undefined) continue;
        const queue = pending.get(q.name);
        if (queue) queue.push(id);
        else pending.set(q.name, [id]);
      }
      for (const q of set.quantities) {
        if (this.records.memberId(q) !== undefined) continue;
        const id = pending.get(q.name)?.shift();
        if (id !== undefined) ids.set(q, id);
      }
    }
    return ids;
  }

  private remeasuredSets(view: MutablePropertyView): ReadonlyMap<number, readonly QuantityBaseRevision[]> | null {
    if (this.remeasured !== undefined) return this.remeasured;
    const sets = new Map<number, QuantityBaseRevision[]>();
    try {
      for (const revision of view.getQuantityBaseRevisions?.() ?? []) {
        const known = sets.get(revision.entityId);
        if (known) known.push(revision);
        else sets.set(revision.entityId, [revision]);
      }
      this.remeasured = sets;
    } catch (error) {
      // One unreadable record stops the list. Then no element has a proof that its values are current.
      if (!(error instanceof OccurrenceQuantityReadError)) throw error;
      this.remeasured = null;
    }
    return this.remeasured;
  }
}
