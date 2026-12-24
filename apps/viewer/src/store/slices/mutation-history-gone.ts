/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Undo and redo steps that someone else's change took away (#14874).
 *
 * A step goes when someone else changed the same value, or removed the element: an undo would overwrite their work.
 * The step below it then lies on top, and the next undo would take that back instead, an older edit nobody meant. So
 * the step below keeps a note of what is gone above it. The first undo that reaches it says why nothing is undone and
 * clears the note (`sayWhyNot`); the next one takes the older edit back. With nothing below there is nothing to
 * mistake: undo is not offered, and a notice says so at once.
 */

import type { Mutation, MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { toast } from '@/components/ui/toast';
import { resolve } from '@/i18n/registry';
import { editedAttribute, type SentPart } from '@/lib/collab/sent-edits.js';
import type { StoreApi } from 'zustand';
import type { ViewerState } from '../index.js';
import { transientMutationDenialReason } from '../mutation-permission.js';
import { dropFromChangeSets } from './mutation-history-record.js';
import { movedEntityOf } from './mutation-room-history.js';

/** Why a step is gone: someone else changed the same thing, or removed it, or the rebuilt model cannot take it. */
export type WhyGone = 'Theirs' | 'Removed' | 'Lost';
export type Direction = 'undo' | 'redo';
/** What someone else changed on an element. */
export type RemoteChange = SentPart | { kind: 'placement' };

const stackOf = { undo: 'undoStacks', redo: 'redoStacks' } as const;
/** The steps right below one that is gone. Keyed by the step, which the stacks move as is. */
const goneAbove: Record<Direction, WeakMap<Mutation, WhyGone>> = { undo: new WeakMap(), redo: new WeakMap() };

/** `next` takes the place of `step` in a stack. */
export function moveGoneNote(step: Mutation, next: Mutation): void {
  if (step === next) return;
  for (const notes of Object.values(goneAbove)) {
    const why = notes.get(step);
    if (why) notes.set(next, why);
  }
}

/**
 * The steps of `stack` that stay, oldest first, with a note where one is gone from above. `unsaid` is why the lowest
 * ones are gone, which no step is left to say, or why part of a batch is, whose undo does not touch it.
 */
export function withoutGone(stack: readonly Mutation[], goneWhy: (step: Mutation) => WhyGone | undefined,
  tags: ReadonlyMap<string, string>, direction: Direction): { stack: Mutation[]; unsaid?: WhyGone } {
  const kept: Mutation[] = [], notes = goneAbove[direction], reasons = stack.map(goneWhy);
  const batchesLeft = new Set(stack.filter((_, index) => !reasons[index]).map(({ id }) => tags.get(id)));
  batchesLeft.delete(undefined);
  let unsaid: WhyGone | undefined;
  stack.forEach((step, index) => {
    const why = reasons[index];
    if (!why) { kept.push(step); return; }
    const below = kept.at(-1), above = notes.get(step);
    if (above && below && !notes.has(below)) notes.set(below, above);
    if (!below || batchesLeft.has(tags.get(step.id))) unsaid = why;
    else notes.set(below, why);
  });
  return { stack: kept, unsaid };
}

/** For a step that is gone without a step below it to say so. */
export const goneNotice = (why: WhyGone): string => resolve(`notices.edit.history${why}`);

/**
 * The check behind every undo and redo: whether the step the user means is gone. Then this says why, once, and
 * nothing may be replayed.
 */
export function sayWhyNot(state: ViewerState, modelId: string, direction: Direction): boolean {
  const top = state[stackOf[direction]].get(modelId)?.at(-1), why = top && goneAbove[direction].get(top);
  if (!why || transientMutationDenialReason()) return false;
  goneAbove[direction].delete(top);
  toast.info(resolve(`notices.edit.${direction}${why}`));
  return true;
}

/**
 * Undo the step on top for a caller that means that very step and not the user's last change: a cancelled preview, the
 * button on the notice of one edit. What is gone above it is no reason to keep it. The step below then keeps the note.
 */
export function undoTopStep(store: Pick<StoreApi<ViewerState>, 'getState' | 'setState'>, modelId: string): void {
  const topStep = () => store.getState().undoStacks.get(modelId)?.at(-1), notes = goneAbove.undo;
  const step = topStep(), why = step && notes.get(step);
  if (why) notes.delete(step);
  store.getState().undo(modelId);
  if (!why) return;
  const top = topStep();
  if (!top) store.setState({ collabGeometryNotice: goneNotice(why) });
  else if (!notes.has(top)) notes.set(top, why);
}

/** Whether undoing or redoing `step` would write what `change` wrote. */
function touches(step: Mutation, change: RemoteChange, view: MutablePropertyView | null, store: IfcDataStore | undefined): boolean {
  const { type, psetName, propName } = step;
  // Taking an element back takes everything on it.
  if (change.kind === 'record' || type === 'CREATE_ENTITY' || type === 'DELETE_ENTITY') return true;
  // A step on a whole set writes each of its members.
  const member = (kind: string, name?: string) => type.includes(kind) && psetName === (change as { set: string }).set
    && (name === undefined || propName === undefined || propName === name);
  if (change.kind === 'property') return member('PROPERTY', change.name);
  if (change.kind === 'property-set') return member('PROPERTY');
  if (change.kind === 'quantity') return member('QUANTITY', change.name);
  if (!type.includes('ATTRIBUTE')) return false;
  if (!view || !store) return true;
  const own = editedAttribute(step, view, store);
  return change.kind === 'placement' ? own === 'ObjectPlacement' : own === change.name.replace(/^bsi::ifc::prop::/, '');
}

/**
 * Someone else changed `entityId`: take out the steps that would overwrite it. Without `change` it is not known what
 * changed, and every step on the element goes.
 */
export function historyWithoutTheirs(s: ViewerState, modelId: string, entityId: number, change?: RemoteChange): Partial<ViewerState> {
  const view = s.getMutationView?.(modelId) ?? null, store = s.models.get(modelId)?.ifcDataStore ?? s.ifcDataStore ?? undefined;
  const tags = s.mutationBatchTags, undo = s.undoStacks.get(modelId) ?? [], redo = s.redoStacks.get(modelId) ?? [];
  // A move's mutation is its placement point's, so a recorded move of this entity goes too, with the rest of its
  // batch: an undo of half a move would revert its regenerated rooms or refits and leave the element moved (#10810).
  // So does a batch that adds or deletes records: undoing what is left of an add would take the placement and shape
  // out from under the element the peer changed (#14700). Any other batch keeps the members the peer did not touch.
  const hit = (m: Mutation): boolean => movedEntityOf(m) === entityId
    ? !change || change.kind === 'placement' || change.kind === 'record'
    : m.entityId === entityId && (!change || touches(m, change, view, store));
  const isWhole = (m: Mutation): boolean => movedEntityOf(m) !== undefined || m.type === 'CREATE_ENTITY' || m.type === 'DELETE_ENTITY';
  const hits = new Set([...undo, ...redo].filter(hit));
  if (hits.size === 0) return {};
  const whole = new Set([...undo, ...redo].filter(isWhole).map(({ id }) => tags.get(id)));
  const batches = new Set([...hits].map(({ id }) => tags.get(id)).filter((tag) => tag !== undefined && whole.has(tag)));
  const why: WhyGone = change?.kind === 'record' ? 'Removed' : 'Theirs';
  const goneWhy = (m: Mutation): WhyGone | undefined => hits.has(m) || batches.has(tags.get(m.id)) ? why : undefined;
  const nextUndo = withoutGone(undo, goneWhy, tags, 'undo'), nextRedo = withoutGone(redo, goneWhy, tags, 'redo');
  const removed = [...undo, ...redo].filter(goneWhy), mutationBatchTags = new Map(tags), mutationMeshTranslations = new Map(s.mutationMeshTranslations);
  for (const { id } of removed) {
    mutationBatchTags.delete(id);
    mutationMeshTranslations.delete(id);
  }
  const unsaid = nextUndo.unsaid ?? nextRedo.unsaid;
  return {
    undoStacks: new Map(s.undoStacks).set(modelId, nextUndo.stack), redoStacks: new Map(s.redoStacks).set(modelId, nextRedo.stack),
    mutationBatchTags, mutationMeshTranslations, ...(unsaid ? { collabGeometryNotice: goneNotice(unsaid) } : {}),
    // Whatever left this model's undo stack also leaves its change sets.
    ...dropFromChangeSets(s, undo.filter(goneWhy)),
  };
}
