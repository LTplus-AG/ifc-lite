/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Undo and redo steps of edits the room holds, for its rebuilt model (#14874).
 *
 * The rebuilt model has these edits already, so nothing is applied; only the steps come along. A step that goes back
 * to what the file has, as the first edit of a value does, would now go back to the edited value. So each step is
 * given both sides in full: what was there before the edit, and what the edit left. That is decided by what kind of
 * place an edit writes, not by what sends it. All else a step holds, its types and units, stays as it is.
 *
 * A step whose undo the room would not get is not kept: the next rebuild would silently bring the edit back.
 */

import type { MutablePropertyView, Mutation } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { pathForEntity } from '@/lib/collab/entity-paths.js';
import { withStepReferences } from '@/lib/collab/entity-reference-wire.js';
import { referenceAttributeSlotsForStore } from '@/lib/collab/schema-attribute-names.js';
import type { ViewerState } from '../index.js';
import type { WhyGone } from './mutation-history-gone.js';
import { carryPublished, movedEntityOf, publishedHere } from './mutation-room-history.js';
import { noteRoomRecord, recordInRoom, type RoomDoc } from './mutation-room-records.js';
import { isTurnedRecord } from './mutation-room-slots.js';
import { writeSetAgain } from './mutation-replay-log.js';

type BothSides = NonNullable<Mutation['setOverlay']>;

/** Records that were deleted here, by number, with their place in the room: the model does not have them. */
const deletedHere = new WeakMap<IfcDataStore, Map<number, string>>();

const isUnset = (value: unknown): value is null | undefined => value === null || value === undefined;

export class StepCarrier {
  private readonly doc: RoomDoc | undefined;
  private past: MutablePropertyView | undefined;
  private scratch: MutablePropertyView | undefined;

  constructor(private readonly state: ViewerState, private readonly old: MutablePropertyView, private readonly from: IfcDataStore,
    private readonly view: MutablePropertyView, private readonly to: IfcDataStore) {
    this.doc = state.collabSession?.doc;
  }

  private pathOf(id: number): string | null { return pathForEntity(this.from, id) ?? deletedHere.get(this.from)?.get(id) ?? null; }

  /** The number of record `id` in the rebuilt model; its old one while it is deleted here and can come back. */
  private readonly idOf = (id: number): number | null => {
    const path = this.pathOf(id), next = path === null ? null : recordInRoom(this.doc, this.to, path, id);
    if (next !== null && pathForEntity(this.to, next) === null) {
      const known = deletedHere.get(this.to) ?? new Map<number, string>();
      deletedHere.set(this.to, known.set(next, path!));
    }
    return next;
  };

  private typeOf(id: number): string { return this.old.getNewEntityType(id) ?? this.from.getEntity?.(id)?.type ?? this.from.entities.getTypeName(id); }

  /** `value` with its references renumbered; undefined when one of them is gone. */
  private refer(value: unknown, mayRefer: boolean): unknown {
    if (!mayRefer) return value;
    if (Array.isArray(value)) {
      const items = value.map((item) => this.refer(item ?? null, true));
      if (items.includes(undefined)) return undefined;
      return items.every((item, index) => item === value[index]) ? value : items;
    }
    const id = typeof value === 'string' ? /^#(\d+)$/.exec(value)?.[1] : undefined;
    if (id === undefined) return value;
    const next = this.idOf(Number(id));
    return next === null ? undefined : next === Number(id) ? value : `#${next}`;
  }

  /** The step itself when nothing about it changes: what else is known about a step hangs on the object. */
  private renew(step: Mutation, patch: Partial<Mutation>): Mutation {
    const changed = (Object.keys(patch) as Array<keyof Mutation>).some((key) => patch[key] !== step[key]);
    if (!changed) return step;
    const next = { ...step, ...patch };
    carryPublished(step, next, this.idOf);
    return next;
  }

  /** `step` for the rebuilt model, or why it cannot be taken back or repeated there. `id`: of its record in the new
   * view, when the edit had to be written there again. */
  carry(step: Mutation, id = step.id): Mutation | WhyGone {
    if (this.pathOf(step.entityId) === null) return 'Lost';
    const entityId = this.idOf(step.entityId), moved = movedEntityOf(step);
    if (entityId === null || (moved !== undefined && this.idOf(moved) === null)) return 'Removed';
    const at = { id, entityId };
    if (step.type === 'CREATE_ENTITY' || step.type === 'DELETE_ENTITY') {
      const next = this.renew(step, at);
      noteRoomRecord(next, this.pathOf(step.entityId)!, this.typeOf(step.entityId));
      return next;
    }
    if (step.type === 'UPDATE_POSITIONAL_ATTRIBUTE') return this.slotStep(step, at);
    if (!publishedHere(this.state, step)) return 'Lost';
    if (step.setOverlay) return this.setStep(step, at, step.setOverlay);
    if (step.type === 'UPDATE_ATTRIBUTE') return this.attributeStep(step, at);
    if (step.type === 'UPDATE_ENTITY_TYPE') return this.renew(step, { ...at, oldValue: step.oldValue ?? this.from.getEntity?.(step.entityId)?.type ?? null });
    return this.renew(step, at);
  }

  private attributeStep(step: Mutation, at: Partial<Mutation>): Mutation | WhyGone {
    const { attributePrior } = publishedHere(this.state, step) ?? {};
    if (attributePrior === undefined) return 'Lost';
    // `$` is an attribute without a value. Without an old value an undo would leave what the model has.
    return this.renew(step, { ...at, oldValue: step.oldValue ?? attributePrior ?? '$' });
  }

  /** A place in a record. The first edit of one has no old value: it is the one in the record. */
  private slotStep(step: Mutation, at: Partial<Mutation>): Mutation | WhyGone {
    const type = this.typeOf(step.entityId), slot = Number(step.attributeName?.slice(1));
    // The room has a turn as the element's placement, and nothing publishes its undo.
    if (movedEntityOf(step) === undefined && isTurnedRecord(type)) return 'Lost';
    const mayRefer = referenceAttributeSlotsForStore(this.from, type)[slot] ?? false;
    let before: unknown = step.oldValue;
    if (isUnset(before) && !step.oldValueCleared) {
      const record = this.old.readNewEntity(step.entityId) ?? this.from.getEntity?.(step.entityId);
      if (!record) return 'Lost';
      before = withStepReferences(record.attributes[slot], mayRefer);
    }
    const oldValue = this.refer(before ?? null, mayRefer), newValue = this.refer(step.newValue ?? null, mayRefer);
    if (oldValue === undefined || newValue === undefined) return 'Removed';
    return this.renew(step, { ...at, oldValue: oldValue as Mutation['oldValue'], newValue: newValue as Mutation['newValue'],
      ...(oldValue === null ? { oldValueCleared: true as const } : {}) });
  }

  /** A step on a whole set holds the rows of the edit view on both sides. They say nothing on the rebuilt model, so
   * the set is read as it was then and written on a copy of the new view. */
  private setStep(step: Mutation, at: { id: string; entityId: number }, { before, after }: BothSides): Mutation | WhyGone {
    try { return this.renew(step, { ...at, setOverlay: { before: this.setAgain(before, at.entityId), after: this.setAgain(after, at.entityId) } }); }
    catch (error) {
      console.warn('[collab] an undo step could not be kept over a rebuild:', error);
      return 'Lost';
    }
  }

  private setAgain(snapshot: BothSides['before'], entityId: number): BothSides['before'] {
    const past = this.past ??= this.old.snapshotForInspection(), scratch = this.scratch ??= this.view.snapshotForInspection();
    past.restoreSetOverlay(snapshot);
    const written = writeSetAgain(past, snapshot, scratch, entityId);
    if (!written.setOverlay) throw new Error(`"${snapshot.setName}" gave no copy of itself`);
    return written.setOverlay.after;
  }
}
