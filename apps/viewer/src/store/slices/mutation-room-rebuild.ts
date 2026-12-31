/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A rebuild of a shared model keeps the local edits the room document does not hold.
 *
 * The rebuilt model comes from the document, so the edit view of the old one has to go. The edits the document lacks are
 * applied again to the new view, each on the same element: found by its place in the room, and so are the records a
 * value refers to. A record the room never got is made again, under a new number. Their undo and redo steps come along,
 * and so do those of edits the document holds, as far as `mutation-room-sent-steps.ts` can still replay them.
 * The author's own hosted creation steps refer to existing rows after a rebuild. They stay as they are when they are all
 * of their action. Any other action that made or deleted something has one step for all of it (#14874).
 */

import type { MutablePropertyView, Mutation, IfcAttributeValue } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { StoreApi } from 'zustand';
import { hostedHistory } from '@/lib/collab/room-hosted';
import { entityForPath, pathForEntity } from '@/lib/collab/entity-paths.js';
import { decodeRoomAttributeValue, encodeRoomAttributeValue, referencedExpressIds } from '@/lib/collab/entity-reference-wire.js';
import { attributeNamesForStore, referenceAttributeSlotsForStore, roomAttributeEntityType } from '@/lib/collab/schema-attribute-names.js';
import { describeEdit, droppedEditKey } from '@/lib/collab/dropped-edits-notice.js';
import { forgetRemesh } from '@/lib/remesh/remesh-registry.js';
import { droppedByRemoteSetDelete, editedAttribute, editsToCarry, noteOrigin, rememberSentMembers, wasSent, type CarriedEdit } from '@/lib/collab/sent-edits.js';
import type { ViewerState } from '../index.js';
import { applyUndoToView, syncTypeOverride } from './mutation-history-apply.js';
import { modelEditTarget, type ModelEditTarget } from './mutation-modelling-records.js';
import { bottomGapLike, gapOver } from './mutation-history-gap.js';
import { isGeorefMutation } from './mutation-history-prune.js';
import { keptSteps, markMissing, targetOf } from './mutation-room-kept-steps.js';
import { sentSteps, standFor, type SentSteps } from './mutation-room-sent-steps.js';
import { markReverted, revertedMutationIds } from './mutation-inverse-registry.js';

type History = Pick<ViewerState, 'undoStacks' | 'redoStacks' | 'changeSets' | 'activeChangeSetId' | 'mutationBatchTags'>;

/** Says where a record of the old model is in the new one; null when it is gone, or the room never had it. */
class Renumbering {
  readonly created = new Map<number, number>();
  constructor(private readonly from: IfcDataStore, private readonly to: IfcDataStore, private readonly old: MutablePropertyView) {}

  idOf(id: number): number | null {
    const added = this.created.get(id);
    if (added !== undefined) return added;
    const path = pathForEntity(this.from, id);
    return path ? entityForPath(this.to, path) : null;
  }

  /** `value` with its references renumbered, or undefined when it refers to something that is gone. */
  value(type: string, slot: number, value: unknown): { value: unknown } | undefined {
    const mayRefer = referenceAttributeSlotsForStore(this.from, type)[slot] ?? false;
    const wire = encodeRoomAttributeValue(this.from, value, mayRefer, (id) => this.created.has(id) ? null : pathForEntity(this.from, id));
    for (const id of referencedExpressIds(wire, mayRefer)) if (!this.created.has(id)) return undefined;
    const own = this.created.size === 0 ? wire : renumber(wire, mayRefer, this.created);
    const decoded = decodeRoomAttributeValue(this.to, own);
    return decoded.ok ? { value: decoded.value } : undefined;
  }

  typeOf(id: number): string { return roomAttributeEntityType(this.from, this.old, id); }

  /** The edit for the new model as `view` has it so far, without what the new view works out itself. */
  edit(mutation: Mutation, view: MutablePropertyView): Mutation | null {
    const entityId = this.idOf(mutation.entityId);
    if (entityId === null) return null;
    const { setOverlay: _overlay, setExpressId: _record, ...edit } = mutation;
    const moved: Mutation = { ...edit, entityId };
    if (mutation.type !== 'UPDATE_ATTRIBUTE' && mutation.type !== 'UPDATE_POSITIONAL_ATTRIBUTE') return moved;
    const type = this.typeOf(mutation.entityId), name = editedAttribute(mutation, this.old, this.from);
    const value = this.value(type, attributeNamesForStore(this.from, type).indexOf(name ?? ''), mutation.newValue);
    if (!value) return null;
    // The value to undo to is what the new model has there now.
    delete moved.oldValue;
    if (mutation.type === 'UPDATE_ATTRIBUTE') { // A raw write finds the value before it itself, a named one has to be told.
      const before = view.getAttributeMutationsForEntity(entityId).find((each) => each.name === mutation.attributeName);
      if (before) moved.oldValue = before.value;
    }
    return { ...moved, newValue: value.value as Mutation['newValue'] };
  }
}

function renumber(value: unknown, mayRefer: boolean, ids: ReadonlyMap<number, number>): unknown {
  if (!mayRefer) return value;
  if (Array.isArray(value)) return value.map((item) => renumber(item, true, ids));
  const id = typeof value === 'string' && value[0] === '#' ? ids.get(Number(value.slice(1))) : undefined;
  return id === undefined ? value : `#${id}`;
}

const sameEdit = (a: Mutation, b: Mutation): boolean => a.entityId === b.entityId && a.psetName === b.psetName
  && a.propName === b.propName && a.attributeName === b.attributeName;

/** Edits recorded together must be applied together: a rename is two records. */
function groupsOf(edits: readonly CarriedEdit[]): CarriedEdit[][] {
  const groups: CarriedEdit[][] = [], renames = new Map<string, CarriedEdit[]>();
  for (const edit of edits) {
    const operation = edit.mutation.renamedPath?.operation, group = operation === undefined ? undefined : renames.get(operation);
    if (group) { group.push(edit); continue; }
    const next = [edit];
    if (operation !== undefined) renames.set(operation, next);
    groups.push(next);
  }
  return groups;
}

/** One edit that cannot be kept must not cost the others theirs. The caller names it to its author. */
const refused = (error: unknown): void => console.warn('[collab] a local edit could not be kept over a rebuild:', error);

/** Apply `edits` to `view`. Gives the new record of each old one; an edit that is refused is left out. */
function applyEdits(view: MutablePropertyView, edits: readonly CarriedEdit[], ids: Renumbering): Map<string, Mutation> {
  const records = new Map<string, Mutation>();
  for (const group of groupsOf(edits)) {
    const next = group.map(({ mutation }) => ids.edit(mutation, view));
    if (next.some((edit) => edit === null)) continue;
    const from = view.getMutationCount();
    try { view.applyMutations(next as Mutation[]); }
    catch (error) { refused(error); continue; }
    const written = view.getMutations(from);
    group.forEach(({ mutation, origin, sentNames }, index) => {
      const record = written.length === group.length ? written[index]
        : written.find((each) => sameEdit(each, next[index]!) && ![...records.values()].includes(each));
      if (!record) return;
      records.set(mutation.id, record);
      if (origin) noteOrigin(view, [record.id], origin);
      if (sentNames) rememberSentMembers(view, record.id, sentNames);
    });
  }
  return records;
}

/** Records the room never got. They are made first, in their order: a record refers to earlier ones. */
function createRecords(target: ModelEditTarget, edits: readonly CarriedEdit[], old: MutablePropertyView, ids: Renumbering): Map<string, Mutation> {
  const records = new Map<string, Mutation>();
  for (const { mutation, origin } of edits) {
    const added = mutation.type === 'CREATE_ENTITY' && !origin ? old.readNewEntity(mutation.entityId) : null;
    if (!added) continue;
    const attributes = added.attributes.map((value, slot) => ids.value(added.type, slot, value));
    if (attributes.some((each) => each === undefined)) continue;
    const from = target.view.getMutationCount();
    try {
      const { expressId } = target.editor.addEntity(added.type, attributes.map((each) => each!.value as IfcAttributeValue));
      ids.created.set(mutation.entityId, expressId);
    } catch (error) { refused(error); continue; }
    records.set(mutation.id, target.view.getMutations(from)[0]);
  }
  return records;
}

/**
 * Undo's counterpart of `applyEdits`: carry the undone edits too, applied and taken back again. The new view then holds
 * their records as the old one did, out of effect: a redo brings back an edit that later rebuilds and exports see.
 * Those with a step in `sent` are not carried, since the room has them. Gives the new record of each old one.
 */
function carryUndone(api: StoreApi<ViewerState>, modelId: string, view: MutablePropertyView, redo: readonly Mutation[], ids: Renumbering,
  unsent: (mutation: Mutation) => boolean, sent: SentSteps, kept: Offered): Map<string, Mutation> {
  // An element that is made or deleted again is not carried. What is redone before and after it is (#14874).
  const carried = (mutation: Mutation) => unsent(mutation) && mutation.type !== 'CREATE_ENTITY' && mutation.type !== 'DELETE_ENTITY';
  const steps = kept(redo, (mutation) => sent.steps.has(mutation.id) || carried(mutation));
  // The last of the stack is redone first.
  const order = redo.filter((mutation) => steps.has(mutation) && carried(mutation)).map((mutation) => ({ mutation })).reverse();
  let records = new Map<string, Mutation>();
  try {
    if (order.length > 0) records = view.runAtomic((draft) => {
      const applied = structuredClone(applyEdits(draft, order, ids));
      for (const record of [...applied.values()].reverse()) applyUndoToView(api.getState, api.setState, modelId, draft, record);
      return applied;
    });
  } catch (error) { refused(error); }
  for (const mutation of steps) {
    const step = sent.steps.get(mutation.id);
    if (step) records.set(mutation.id, step);
  }
  markReverted(api, modelId, records.values(), true);
  // One that was refused is not offered, and neither is what depends on it.
  const offered = kept(redo, ({ id }) => records.has(id));
  for (const mutation of redo) if (!offered.has(mutation)) records.delete(mutation.id);
  return records;
}

/** The steps of a stack that are offered when those that `stays` names are. Records of a move go with its one step. */
type Offered = (stack: readonly Mutation[], stays: (mutation: Mutation) => boolean) => ReadonlySet<Mutation>;

/** Put the carried steps back where they were among those that stayed. `unsaved` tells whether the room lacks one. */
function restoreHistory(before: History, now: ViewerState, modelId: string, carried: ReadonlyMap<string, Mutation>, sent: SentSteps,
  undone: ReadonlyMap<string, Mutation>, unsaved: boolean, offered: Offered): Partial<ViewerState> {
  const merge = (old: readonly Mutation[], next: ReadonlyMap<string, Mutation>, kept: readonly Mutation[]): Mutation[] => {
    const stayed = new Map(kept.map((mutation) => [mutation.id, mutation]));
    return old.flatMap((mutation) => next.get(mutation.id) ?? stayed.get(mutation.id) ?? []);
  };
  /** The stack of `old` with the `next` records, and what is missing in it marked. */
  const rebuilt = (old: readonly Mutation[], stayed: readonly Mutation[], next: ReadonlyMap<string, Mutation>, stays: (id: string) => boolean) => {
    const staying = new Map(stayed.map((mutation) => [mutation.id, mutation]));
    // A georeference edit does not depend on the elements. Whoever took one out has said so.
    const stack = bottomGapLike(old.filter((mutation) => !isGeorefMutation(mutation) || staying.has(mutation.id)), old);
    const kept = new Set([...offered(stack, ({ id }) => stays(id) || staying.has(id)), ...stack.filter(({ id }) => staying.has(id))]);
    const steps = merge(stack.filter((mutation) => kept.has(mutation)), next, stayed);
    for (const mutation of stack) standFor(next.get(mutation.id), mutation);
    markMissing(stack, steps, kept, before.mutationBatchTags, ({ id }) => next.get(id) ?? staying.get(id),
      ({ id }) => stays(id) || staying.has(id) || sent.absorbed.has(id) ? undefined : sent.changed.has(id) ? 'changed' : 'rebuilt');
    return { kept, steps };
  };
  const stack = before.undoStacks.get(modelId) ?? [], records = new Map([...sent.steps, ...carried]);
  const undo = rebuilt(stack, now.undoStacks.get(modelId) ?? [], records, (id) => records.has(id) && !sent.covered.has(id));
  const redo = rebuilt(before.redoStacks.get(modelId) ?? [], now.redoStacks.get(modelId) ?? [], undone, (id) => undone.has(id));
  // A change set keeps an edit that is still local, with or without its step.
  for (const mutation of stack) if (sent.steps.has(mutation.id) && !undo.kept.has(mutation)) records.delete(mutation.id);
  const tags = new Map(now.mutationBatchTags);
  for (const [old, { id }] of [...records, ...undone]) {
    const batch = before.mutationBatchTags.get(old);
    if (batch !== undefined) tags.set(id, batch);
  }
  const changeSets = new Map(now.changeSets);
  for (const [id, set] of before.changeSets) {
    const current = changeSets.get(id);
    if (current && set.mutations.some((mutation) => records.has(mutation.id))) {
      changeSets.set(id, { ...current, mutations: merge(set.mutations, records, current.mutations) });
    }
  }
  return {
    undoStacks: new Map(now.undoStacks).set(modelId, undo.steps),
    redoStacks: new Map(now.redoStacks).set(modelId, redo.steps),
    mutationBatchTags: tags, changeSets, mutationVersion: now.mutationVersion + 1,
    ...(unsaved && { dirtyModels: new Set(now.dirtyModels).add(modelId) }),
  };
}

/** Those of the hosted creations `steps` that are all of their action. A door that also got a type is not among them. */
function wholeActions(steps: readonly Mutation[], stack: readonly Mutation[], tags: ReadonlyMap<string, string>): Mutation[] {
  const hosted = new Set(steps), mixed = new Set(stack.filter((step) => !hosted.has(step)).map(({ id }) => tags.get(id)));
  return steps.filter(({ id }) => { const tag = tags.get(id); return tag === undefined || !mixed.has(tag); });
}

/**
 * Exchange the data of a room's model for its rebuilt data, which `install` puts in place, and keep the edits the
 * document does not hold. Names those that had to go, because their element or something they refer to is gone.
 */
export function rebuildKeepingEdits(api: StoreApi<ViewerState>, modelId: string, install: () => void): string[] {
  const get = api.getState, before = get(), old = before.getMutationView(modelId), from = before.models.get(modelId)?.ifcDataStore;
  const session = before.collabSession;
  const creations = (stack: readonly Mutation[] = [], isUndone: boolean): Mutation[] => from?.sharedFile && session
    ? wholeActions(hostedHistory(from, session, stack, isUndone), stack, before.mutationBatchTags) : [];
  const hosted = creations(before.undoStacks.get(modelId), false), removed = new Set(creations(before.redoStacks.get(modelId), true));
  const reverted = revertedMutationIds(api, modelId);
  const droppedBySet = old ? droppedByRemoteSetDelete(old, reverted) : [];
  const edits = old && from ? editsToCarry(old, from, reverted) : [];
  const unsentIds = new Set(edits.filter(({ origin }) => origin === undefined).map(({ mutation }) => mutation.id));
  const undone = (before.redoStacks.get(modelId) ?? []).filter(({ id }) => reverted.has(id));
  // Georeference edits stay with the model whatever its elements are numbered.
  before.clearMutationView(modelId, { keepGeoref: true });
  install();
  const stacks = [before.undoStacks.get(modelId) ?? [], before.redoStacks.get(modelId) ?? []];
  const target = edits.length > 0 || hosted.length > 0 || removed.size > 0 || stacks.some((stack) => gapOver(stack) || stack.some((mutation) => !isGeorefMutation(mutation))) ? modelEditTarget(get(), modelId) : null;
  const lost = (kept: ReadonlyMap<string, Mutation>): string[] => {
    if (!old || !from) return [];
    const byKey = new Map<string, string>();
    for (const mutation of [
      ...droppedBySet,
      ...edits.filter(({ mutation }) => unsentIds.has(mutation.id) && !kept.has(mutation.id)).map(({ mutation }) => mutation),
    ]) {
      const key = droppedEditKey(modelId, mutation);
      if (!byKey.has(key)) byKey.set(key, describeEdit(mutation, old, from));
    }
    return [...byKey.values()];
  };
  if (!target || !old || !from) return lost(new Map());
  const ids = new Renumbering(from, target.dataStore, old);
  // Before anything is written: these are compared with what the room gave.
  const asTheyAre = new Set([...hosted, ...removed]), others = (stack: readonly Mutation[]) => stack.filter((step) => !asTheyAre.has(step));
  const sent = sentSteps(others(stacks[0]), others(undone), {
    old, from, target, session: before.collabSession, tags: before.mutationBatchTags,
    placeOf: (id) => get().readCollabPlacement(modelId, id),
    meshesOf: (id) => before.removedMeshes.get(`${modelId}:${id}`)?.meshes,
    removedOf: (id) => before.removedNewEntities.get(`${modelId}:${id}`),
  });
  const targets = new Map(stacks.flat().map((mutation) => [mutation, targetOf(mutation, old, from)]));
  const offered: Offered = (stack, stays) => keptSteps(stack, (mutation) => stays(mutation) || sent.absorbed.has(mutation.id), before.mutationBatchTags, (mutation) => targets.get(mutation)!);
  const records = createRecords(target, edits, old, ids);
  for (const [id, record] of applyEdits(target.view, edits.filter(({ mutation }) => mutation.type !== 'CREATE_ENTITY'), ids)) records.set(id, record);
  const redo = carryUndone(api, modelId, target.view, undone, ids, ({ id }) => !wasSent(old, id) && !sent.covered.has(id), sent, offered);
  // A sent edit that was written again keeps the record it has now.
  for (const [id, step] of sent.steps) {
    step.id = records.get(id)?.id ?? id;
    const batch = before.mutationBatchTags.get(id);
    if (batch !== undefined) forgetRemesh(get, batch);
  }
  noteOrigin(target.view, [...sent.steps.values()].map(({ id }) => id), 'sent');
  for (const id of records.keys()) if (!unsentIds.has(id)) records.delete(id);
  for (const step of hosted) if (ids.idOf(step.entityId) === step.entityId) records.set(step.id, step);
  for (const step of offered(stacks[1], (each) => redo.has(each.id) || removed.has(each))) if (removed.has(step)) redo.set(step.id, step);
  for (const { type, entityId } of records.values()) if (type === 'UPDATE_ENTITY_TYPE') syncTypeOverride(get, modelId, entityId);
  const unsaved = records.size > 0 || [...redo.keys()].some((id) => !sent.steps.has(id));
  api.setState((now) => restoreHistory(before, now, modelId, records, sent, redo, unsaved, offered));
  return lost(records);
}
