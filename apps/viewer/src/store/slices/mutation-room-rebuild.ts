/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A rebuild of a shared model keeps the local edits the room document does not hold.
 *
 * The rebuilt model comes from the document, so the edit view of the old one has to go. The edits the document lacks are
 * applied again to the new view, each on the same element: found by its place in the room, and so are the records a
 * value refers to. A record the room never got is made again, under a new number. Their undo and redo steps come along,
 * and so do those of the edits the document holds (`StepCarrier`).
 */

import type { MutablePropertyView, Mutation, IfcAttributeValue } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { StoreApi } from 'zustand';
import { entityForPath, pathForEntity } from '@/lib/collab/entity-paths.js';
import { decodeRoomAttributeValue, encodeRoomAttributeValue, referencedExpressIds } from '@/lib/collab/entity-reference-wire.js';
import { attributeNamesForStore, referenceAttributeSlotsForStore } from '@/lib/collab/schema-attribute-names.js';
import { editedAttribute, editsToCarry, noteOrigin, samePlace, wasSent, type CarriedEdit } from '@/lib/collab/sent-edits.js';
import { hasAppearanceHistoryEntry } from '@/lib/appearance/history.js';
import { keepOperationOrder } from '@/lib/model-placement/operation-order.js';
import type { ViewerState } from '../index.js';
import { syncTypeOverride } from './mutation-history-apply.js';
import { StepCarrier } from './mutation-history-carry.js';
import { goneNotice, moveGoneNote, withoutGone, type Direction, type WhyGone } from './mutation-history-gone.js';
import { isGeorefMutation } from './mutation-history-prune.js';
import { refile } from './mutation-history-record.js';
import { noteUnrecorded } from './mutation-replay-log.js';
import { modelEditTarget, type ModelEditTarget } from './mutation-modelling-records.js';
import { revertedMutationIds } from './mutation-inverse-registry.js';

type History = Pick<ViewerState, 'undoStacks' | 'redoStacks' | 'changeSets' | 'mutationBatchTags' | 'mutationMeshTranslations'>;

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

  typeOf(id: number): string { return this.old.getNewEntityType(id) ?? this.from.entities.getTypeName(id); }

  /** The edit for the new model, without what the new view works out itself. */
  edit(mutation: Mutation): Mutation | null {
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
    const next = group.map(({ mutation }) => ids.edit(mutation));
    if (next.some((edit) => edit === null)) continue;
    const from = view.getMutationCount();
    try { view.applyMutations(next as Mutation[]); }
    catch (error) { refused(error); continue; }
    const written = view.getMutations(from);
    group.forEach(({ mutation, origin }, index) => {
      const record = written.length === group.length ? written[index]
        : written.find((each) => sameEdit(each, next[index]!) && ![...records.values()].includes(each));
      if (!record) return;
      records.set(mutation.id, record);
      if (origin) noteOrigin(view, [record.id], origin);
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

/** Undo's counterpart of `applyEdits`: what the undone edits are on the new view, which stays as it is. */
function redoSteps(view: MutablePropertyView, redo: readonly Mutation[], ids: Renumbering): Map<string, Mutation> {
  const steps = redo.filter((step) => !isRecordStep(step));
  if (steps.length === 0) return new Map();
  // The last of the stack is redone first.
  const order = steps.map((mutation) => ({ mutation })).reverse();
  return new Map(view.prepareAtomic((draft) => structuredClone([...applyEdits(draft, order, ids)])).result);
}

/** What each step of both stacks is on the rebuilt model, or why it is gone. */
type NextStep = (step: Mutation, direction: Direction) => Mutation | WhyGone;

/** Put the steps back in their order. Those that are gone are told to `withoutGone`, and never part of one user action. */
function restoreHistory(before: History, now: ViewerState, modelId: string, nextOf: NextStep, unsaved: boolean, isSent: (step: Mutation) => boolean): Partial<ViewerState> {
  const tags = new Map(now.mutationBatchTags), moves = new Map(now.mutationMeshTranslations), undone = new Map<string, Mutation>();
  let unsaid: WhyGone | undefined;
  const restore = (old: readonly Mutation[], direction: Direction): Mutation[] => {
    const next = new Map(old.map((step) => [step, nextOf(step, direction)] as const)), broken = new Map<string, WhyGone>();
    for (const [step, result] of next) {
      const batch = before.mutationBatchTags.get(step.id);
      if (typeof result === 'string' && batch !== undefined) broken.set(batch, result);
    }
    const left = withoutGone(old, (step) => {
      const result = next.get(step);
      return typeof result === 'string' ? result : broken.get(before.mutationBatchTags.get(step.id) ?? '');
    }, before.mutationBatchTags, direction);
    unsaid ??= left.unsaid;
    return left.stack.map((step) => {
      const own = next.get(step) as Mutation, batch = before.mutationBatchTags.get(step.id), move = before.mutationMeshTranslations.get(step.id);
      if (own !== step) { moveGoneNote(step, own); refile(step, own); keepOperationOrder(step, own); }
      if (batch !== undefined) tags.set(own.id, batch);
      if (move && isSent(step)) moves.set(own.id, move);
      if (direction === 'undo') undone.set(step.id, own);
      return own;
    });
  };
  const undo = restore(before.undoStacks.get(modelId) ?? [], 'undo'), redo = restore(before.redoStacks.get(modelId) ?? [], 'redo');
  const changeSets = new Map(now.changeSets);
  for (const [id, set] of before.changeSets) {
    const current = changeSets.get(id), stayed = new Map(current?.mutations.map((mutation) => [mutation.id, mutation]));
    if (current && set.mutations.some((mutation) => undone.has(mutation.id))) {
      changeSets.set(id, { ...current, mutations: set.mutations.flatMap((mutation) => undone.get(mutation.id) ?? stayed.get(mutation.id) ?? []) });
    }
  }
  return {
    undoStacks: new Map(now.undoStacks).set(modelId, undo), redoStacks: new Map(now.redoStacks).set(modelId, redo),
    mutationBatchTags: tags, mutationMeshTranslations: moves, changeSets, mutationVersion: now.mutationVersion + 1,
    ...(unsaved ? { dirtyModels: new Set(now.dirtyModels).add(modelId) } : {}),
    ...(unsaid ? { collabGeometryNotice: goneNotice(unsaid) } : {}),
  };
}

/** An add or a delete. */
const isRecordStep = ({ type }: Mutation): boolean => type === 'CREATE_ENTITY' || type === 'DELETE_ENTITY';

/** Whether a later step of `undo` that the room took wrote over a step: the rebuilt model has that later value. */
function overwrites(undo: readonly Mutation[], view: MutablePropertyView, store: IfcDataStore): (step: Mutation) => boolean {
  const order = new Map(undo.map((step, index) => [step, index])), sent = new Map<number, Mutation[]>();
  for (const step of undo) if (wasSent(view, step.id)) sent.set(step.entityId, [...sent.get(step.entityId) ?? [], step]);
  return (step) => (sent.get(step.entityId) ?? []).some((each) => order.get(each)! > (order.get(step) ?? Infinity) && samePlace(each, step, view, store));
}

/** `edits` with those that were undone, came over a rebuild that way, and were redone: the view has no record of them. */
function withRedone(edits: readonly CarriedEdit[], undo: readonly Mutation[], view: MutablePropertyView, overwritten: (step: Mutation) => boolean): CarriedEdit[] {
  const logged = new Set(view.getMutations().map(({ id }) => id)), order = new Map(undo.map(({ id }, index) => [id, index])), all = [...edits];
  for (const mutation of undo) {
    if (logged.has(mutation.id) || wasSent(view, mutation.id) || isRecordStep(mutation) || isGeorefMutation(mutation)
      || mutation.type === 'SESSION_EDIT' || overwritten(mutation)) continue;
    const after = all.findIndex((each) => (order.get(each.mutation.id) ?? -1) > order.get(mutation.id)!);
    all.splice(after < 0 ? all.length : after, 0, { mutation });
  }
  return all;
}

/** An edit as its author knows it: the element's name, and what was changed on it. */
function describeEdit(mutation: Mutation, view: MutablePropertyView, store: IfcDataStore): string {
  const { entityId, psetName, propName, entityType } = mutation, type = view.getNewEntityType(entityId) ?? store.entities.getTypeName(entityId);
  const what = psetName ? [psetName, propName].filter(Boolean).join('.') : editedAttribute(mutation, view, store) ?? entityType;
  const name = store.entities.getName(entityId) || type;
  return what ? `${name} (${what})` : name;
}

/**
 * Exchange the data of a room's model for its rebuilt data, which `install` puts in place, and keep the edits the
 * document does not hold. Names those that had to go, because their element or something they refer to is gone.
 */
export function rebuildKeepingEdits(api: StoreApi<ViewerState>, modelId: string, install: () => void): string[] {
  const get = api.getState, before = get(), old = before.getMutationView(modelId), from = before.models.get(modelId)?.ifcDataStore;
  const reverted = revertedMutationIds(api, modelId);
  const undo = before.undoStacks.get(modelId) ?? [], redo = before.redoStacks.get(modelId) ?? [];
  const overwritten = old && from ? overwrites(undo, old, from) : () => false;
  const edits = old && from ? withRedone(editsToCarry(old, from, reverted), undo, old, overwritten) : [];
  const unsentIds = new Set(edits.filter(({ origin }) => origin === undefined).map(({ mutation }) => mutation.id));
  // An add or a delete that is not among the edits to carry is one the room took, whatever its record was noted as.
  const isSent = (step: Mutation): boolean => !!old && !unsentIds.has(step.id) && (wasSent(old, step.id) || isRecordStep(step));
  // These replay on their own, on the view or the state they were made in.
  const bound = new Set([...undo, ...redo].filter(({ id, type }) => type === 'SESSION_EDIT' || hasAppearanceHistoryEntry(api, id)));
  // Georeference edits stay with the model whatever its elements are numbered.
  before.clearMutationView(modelId, { keepGeoref: true });
  install();
  const steps = [...undo, ...redo].some((step) => !isGeorefMutation(step));
  const target = edits.length > 0 || steps ? modelEditTarget(get(), modelId) : null;
  const lost = (kept: ReadonlyMap<string, Mutation>): string[] => old && from ? [...new Set(edits
    .filter(({ mutation }) => unsentIds.has(mutation.id) && !kept.has(mutation.id))
    .map(({ mutation }) => describeEdit(mutation, old, from)))] : [];
  if (!target || !old || !from) return lost(new Map());
  const ids = new Renumbering(from, target.dataStore, old);
  const records = createRecords(target, edits, old, ids);
  for (const [id, record] of applyEdits(target.view, edits.filter(({ mutation }) => mutation.type !== 'CREATE_ENTITY'), ids)) records.set(id, record);
  for (const [id, { type, entityId }] of records) if (unsentIds.has(id) && type === 'UPDATE_ENTITY_TYPE') syncTypeOverride(get, modelId, entityId);
  const again = redoSteps(target.view, redo.filter((step) => !isGeorefMutation(step) && !bound.has(step)), ids);
  const carrier = new StepCarrier(before, old, from, target.view, target.dataStore);
  const nextOf: NextStep = (step, direction) => {
    if (isGeorefMutation(step)) return step;
    if (bound.has(step)) return 'Lost';
    if (isSent(step)) {
      const next = carrier.carry(step, records.get(step.id)?.id);
      if (typeof next === 'string') return next;
      noteOrigin(target.view, [next.id], 'sent');
      noteUnrecorded(next);
      return next;
    }
    // Its record in the new view would go back to the later value that was sent.
    if (direction === 'undo' && overwritten(step)) return 'Lost';
    const next = (direction === 'undo' ? records : again).get(step.id);
    if (!next) return ids.idOf(step.entityId) === null ? 'Removed' : 'Lost';
    if (direction === 'redo') noteUnrecorded(next);
    return next;
  };
  const unsaved = [...unsentIds].some((id) => records.has(id)) || redo.some((step) => !isSent(step) && again.has(step.id));
  const now = get(), { modelPlacement, referenceRedo } = now;
  api.setState(restoreHistory(before, now, modelId, nextOf, unsaved, isSent));
  // Steps that come back are no new edit, which would end the redo of the moves of whole models.
  api.setState({ modelPlacement, ...(referenceRedo ? { referenceRedo } : {}) });
  return lost(records);
}
