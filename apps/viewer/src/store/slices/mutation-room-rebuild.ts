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
 * The author's own hosted creation steps refer to existing rows after a rebuild.
 */

import type { MutablePropertyView, Mutation, IfcAttributeValue } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { StoreApi } from 'zustand';
import { hostedHistory } from '@/lib/collab/room-hosted';
import { entityForPath, pathForEntity } from '@/lib/collab/entity-paths.js';
import { decodeRoomAttributeValue, encodeRoomAttributeValue, referencedExpressIds } from '@/lib/collab/entity-reference-wire.js';
import { attributeNamesForStore, referenceAttributeSlotsForStore, roomAttributeEntityType } from '@/lib/collab/schema-attribute-names.js';
import { describeEdit, droppedEditKey } from '@/lib/collab/dropped-edits-notice.js';
import { droppedByRemoteSetDelete, editedAttribute, editsToCarry, noteOrigin, rememberSentMembers, sentByUs, wasSent, type CarriedEdit } from '@/lib/collab/sent-edits.js';
import type { ViewerState } from '../index.js';
import { applyUndoToView, syncTypeOverride } from './mutation-history-apply.js';
import { modelEditTarget, type ModelEditTarget } from './mutation-modelling-records.js';
import { sentSteps, standFor } from './mutation-room-sent-steps.js';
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
 * The steps of a stack that can still be offered: those above the last one that is gone, and never part of one user
 * action. A step below it would be undone in its place, and take back something else than the user means.
 */
function offered(stack: readonly Mutation[], stays: (mutation: Mutation) => boolean, tags: ReadonlyMap<string, string>): Mutation[] {
  let gone = stack.length - 1;
  while (gone >= 0 && stays(stack[gone])) gone--;
  const batch = gone < 0 ? undefined : tags.get(stack[gone].id);
  return stack.slice(gone + 1).filter(({ id }) => batch === undefined || tags.get(id) !== batch);
}

/**
 * Undo's counterpart of `applyEdits`: carry the undone edits too, applied and taken back again. The new view then holds
 * their records as the old one did, out of effect: a redo brings back an edit that later rebuilds and exports see.
 * Those in `sent` are not carried, since the room has them. Gives the new record of each old one.
 */
function carryUndone(api: StoreApi<ViewerState>, modelId: string, view: MutablePropertyView, redo: readonly Mutation[], ids: Renumbering,
  unsent: (mutation: Mutation) => boolean, sent: ReadonlyMap<string, Mutation>, tags: ReadonlyMap<string, string>): Map<string, Mutation> {
  // An element that is made or deleted again is not carried. What is redone before it is (#14874).
  const carried = (mutation: Mutation) => unsent(mutation) && mutation.type !== 'CREATE_ENTITY' && mutation.type !== 'DELETE_ENTITY';
  const steps = offered(redo, (mutation) => sent.has(mutation.id) || carried(mutation), tags);
  if (steps.length === 0) return new Map();
  // The last of the stack is redone first.
  const order = steps.filter(({ id }) => !sent.has(id)).map((mutation) => ({ mutation })).reverse();
  let records: Map<string, Mutation>;
  try {
    records = view.runAtomic((draft) => {
      const applied = structuredClone(applyEdits(draft, order, ids));
      for (const record of [...applied.values()].reverse()) applyUndoToView(api.getState, api.setState, modelId, draft, record);
      return applied;
    });
  } catch (error) { refused(error); return new Map(); }
  for (const { id } of steps) if (sent.has(id)) records.set(id, sent.get(id)!);
  markReverted(api, modelId, records.values(), true);
  // One that was refused is not offered, and neither are those after it.
  const kept = new Set(offered(steps, ({ id }) => records.has(id), tags).map(({ id }) => id));
  for (const id of records.keys()) if (!kept.has(id)) records.delete(id);
  return records;
}

/** Put the carried steps back where they were among those that stayed. `unsaved` tells whether the room lacks one. */
function restoreHistory(before: History, now: ViewerState, modelId: string, carried: ReadonlyMap<string, Mutation>, sent: ReadonlyMap<string, Mutation>,
  covered: ReadonlySet<string>, undone: ReadonlyMap<string, Mutation>, unsaved: boolean): Partial<ViewerState> {
  const merge = (old: readonly Mutation[], kept: readonly Mutation[]): Mutation[] => {
    const stayed = new Map(kept.map((mutation) => [mutation.id, mutation]));
    return old.flatMap((mutation) => records.get(mutation.id) ?? stayed.get(mutation.id) ?? []);
  };
  const stack = before.undoStacks.get(modelId) ?? [], records = new Map([...carried, ...sent]), stayed = now.undoStacks.get(modelId) ?? [];
  const staying = new Set(stayed.map(({ id }) => id));
  const steps = new Set(offered(stack, ({ id }) => (records.has(id) && !covered.has(id)) || staying.has(id), before.mutationBatchTags));
  // A change set keeps an edit that is still local, with or without its step.
  for (const mutation of stack) if (sent.has(mutation.id) && !steps.has(mutation)) records.delete(mutation.id);
  const undo = merge(stack.filter((mutation) => steps.has(mutation) || staying.has(mutation.id)), stayed);
  const tags = new Map(now.mutationBatchTags);
  for (const [old, { id }] of [...records, ...undone]) {
    const batch = before.mutationBatchTags.get(old);
    if (batch !== undefined) tags.set(id, batch);
  }
  const redoStack = before.redoStacks.get(modelId) ?? [], redo = redoStack.flatMap(({ id }) => undone.get(id) ?? []);
  for (const mutation of stack) standFor(records.get(mutation.id), mutation);
  for (const mutation of redoStack) standFor(undone.get(mutation.id), mutation);
  const changeSets = new Map(now.changeSets);
  for (const [id, set] of before.changeSets) {
    const current = changeSets.get(id);
    if (current && set.mutations.some((mutation) => records.has(mutation.id))) {
      changeSets.set(id, { ...current, mutations: merge(set.mutations, current.mutations) });
    }
  }
  return {
    undoStacks: new Map(now.undoStacks).set(modelId, undo),
    redoStacks: redo.length > 0 ? new Map(now.redoStacks).set(modelId, [...now.redoStacks.get(modelId) ?? [], ...redo]) : now.redoStacks,
    mutationBatchTags: tags, changeSets, mutationVersion: now.mutationVersion + 1,
    ...(unsaved && { dirtyModels: new Set(now.dirtyModels).add(modelId) }),
  };
}

/**
 * Exchange the data of a room's model for its rebuilt data, which `install` puts in place, and keep the edits the
 * document does not hold. Names those that had to go, because their element or something they refer to is gone.
 */
export function rebuildKeepingEdits(api: StoreApi<ViewerState>, modelId: string, install: () => void): string[] {
  const get = api.getState, before = get(), old = before.getMutationView(modelId), from = before.models.get(modelId)?.ifcDataStore;
  const session = before.collabSession;
  const hosted = from?.sharedFile && session ? hostedHistory(from, session, before.undoStacks.get(modelId) ?? [], false) : [];
  const removed = new Set(from?.sharedFile && session ? hostedHistory(from, session, before.redoStacks.get(modelId) ?? [], true) : []);
  const reverted = revertedMutationIds(api, modelId);
  const droppedBySet = old ? droppedByRemoteSetDelete(old, reverted) : [];
  const edits = old && from ? editsToCarry(old, from, reverted) : [];
  const unsentIds = new Set(edits.filter(({ origin }) => origin === undefined).map(({ mutation }) => mutation.id));
  const undone = (before.redoStacks.get(modelId) ?? []).filter(({ id }) => reverted.has(id));
  // Georeference edits stay with the model whatever its elements are numbered.
  before.clearMutationView(modelId, { keepGeoref: true });
  install();
  const steps = before.undoStacks.get(modelId) ?? [];
  const target = edits.length > 0 || undone.length > 0 || hosted.length > 0 || removed.size > 0 || (old && steps.some(({ id }) => sentByUs(old, id)))
    ? modelEditTarget(get(), modelId) : null;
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
  const sent = sentSteps(steps, undone, { old, from, target, idOf: (id) => ids.idOf(id), session: before.collabSession });
  const records = createRecords(target, edits, old, ids);
  for (const [id, record] of applyEdits(target.view, edits.filter(({ mutation }) => mutation.type !== 'CREATE_ENTITY'), ids)) records.set(id, record);
  const redo = carryUndone(api, modelId, target.view, undone, ids, ({ id }) => !wasSent(old, id) && !sent.covered.has(id), sent.steps, before.mutationBatchTags);
  // A sent edit that was written again keeps the record it has now.
  for (const [id, step] of sent.steps) step.id = records.get(id)?.id ?? id;
  noteOrigin(target.view, [...sent.steps.values()].map(({ id }) => id), 'sent');
  const redone = new Set(undone.map(({ id }) => id)), kept = new Map([...sent.steps].filter(([id]) => !redone.has(id)));
  for (const id of records.keys()) if (!unsentIds.has(id)) records.delete(id);
  for (const step of hosted) if (ids.idOf(step.entityId) === step.entityId) records.set(step.id, step);
  for (const step of offered(before.redoStacks.get(modelId) ?? [], m => removed.has(m), before.mutationBatchTags)) redo.set(step.id, step);
  for (const { type, entityId } of records.values()) if (type === 'UPDATE_ENTITY_TYPE') syncTypeOverride(get, modelId, entityId);
  const unsaved = records.size > 0 || [...redo.keys()].some((id) => !sent.steps.has(id));
  if (unsaved || kept.size > 0 || redo.size > 0) api.setState((now) => restoreHistory(before, now, modelId, records, kept, sent.covered, redo, unsaved));
  return lost(records);
}
