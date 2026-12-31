/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Steps of an element that is not in the room now, and comes back with an undo or a redo before them (#14874).
 *
 * Someone adds a wall, names it and deletes it. After a rebuild the model knows nothing of the wall, but undoing the
 * deletion brings it back, and then its name can be undone too. Such a step waits: it keeps the number the wall had, and
 * does nothing as long as the wall, or an element its value refers to, is not there.
 */

import type { Mutation } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { entityForPath, pathForEntity } from '@/lib/collab/entity-paths.js';
import type { ViewerState } from '../index.js';
import type { RoomElements } from './mutation-room-element-step.js';
import type { Change, Side } from './mutation-room-slot-steps.js';

interface Waiting {
  /** The absent elements with the numbers they had. */
  ids: ReadonlyMap<string, number>;
  put?: Change['put'];
}
const waiting = new WeakMap<Mutation, Waiting>();

/** Finds what one step needs in the rebuilt model, and notes what the step has to wait for. */
export class StepElements {
  private readonly absent = new Map<string, number>();
  constructor(private readonly mutation: Mutation, private readonly from: IfcDataStore, private readonly to: IfcDataStore, private readonly elements: RoomElements) {}

  get waits(): boolean { return this.absent.size > 0; }

  /** Where the old model had the element `id`, or where it was before an earlier rebuild. */
  pathOf(id: number): string | null {
    return pathForEntity(this.from, id) ?? [...waiting.get(this.mutation)?.ids ?? []].find(([, each]) => each === id)?.[0] ?? null;
  }

  /** The number of the element at `path`; null when it is gone for good. */
  at(path: string): number | null {
    const id = entityForPath(this.to, path) ?? (this.elements.waits(path) ? this.elements.ids.get(path) ?? null : null);
    if (id !== null && entityForPath(this.to, path) === null) this.absent.set(path, id);
    return id;
  }

  /** A step that refers to an absent element can only be read once. Null when this is none, or nothing is absent any more. */
  unread(side: Side, held: Map<string, unknown>): Mutation | 'changed' | null {
    const note = waiting.get(this.mutation);
    if (!note?.put || [...note.ids.keys()].every((path) => entityForPath(this.to, path) !== null)) return null;
    if ([...note.ids.keys()].some((path) => this.at(path) === null)) return 'changed';
    note.put(side === 'after' ? 'before' : 'after', held);
    return { ...this.mutation };
  }

  note(step: Mutation, put = waiting.get(this.mutation)?.put): void {
    if (this.waits) waiting.set(step, { ids: this.absent, put });
  }
}

/** Whether the step still waits for an element that has not come back. */
export function isWaiting(state: ViewerState, mutation: Mutation): boolean {
  const note = waiting.get(mutation);
  if (!note) return false;
  const entities = state.collabSession?.doc.getMap('entities');
  return [...note.ids.keys()].some((path) => !entities?.has(path));
}
