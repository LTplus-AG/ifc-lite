/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The one way an edit enters history (#6232 D4), and how undo / redo move it
 * between change sets.
 *
 * `recordHistory` pushes the edit onto its model's undo stack, clears the
 * redo branch, marks the model dirty, bumps `mutationVersion`, and files the
 * edit in the active change set. With no active set, the first edit starts
 * one called "Unsaved changes" (the `ChangeSetManager.addMutation` rule in
 * `@ifc-lite/mutations`). Undo takes an edit out of its set; redo files it
 * back into the set it came from, or into the active set if that one was
 * discarded meanwhile.
 */

import { ChangeSetManager, generateChangeSetId, type ChangeSet, type Mutation, type MutationType } from '@ifc-lite/mutations';
import type { ViewerState } from '../index.js';
import { appendHistory } from './mutation-history-append.js';

export const UNSAVED_CHANGE_SET_NAME = 'Unsaved changes';

type ChangeSetState = Pick<ViewerState, 'changeSets' | 'activeChangeSetId'>;
type HistoryState = ChangeSetState & Pick<ViewerState, 'undoStacks' | 'redoStacks' | 'dirtyModels' | 'mutationVersion'>;
type ChangeSetPatch = Partial<ChangeSetState>;
export type HistoryPatch = Pick<HistoryState, 'undoStacks' | 'redoStacks' | 'dirtyModels' | 'mutationVersion'> & ChangeSetPatch;

/**
 * The set each recorded edit was filed in. Keyed by the mutation object,
 * which the stacks move as is, so it survives undo and serves redo; nothing
 * outlives the history that holds the mutation.
 */
const filedIn = new WeakMap<Mutation, string>();

/** `next` stands for `mutation` from now on, so undo and redo move it out of and into the same set. */
export function fileLike(next: Mutation | undefined, mutation: Mutation): void {
  const id = filedIn.get(mutation);
  if (next && id !== undefined) filedIn.set(next, id);
}

export function newChangeSet(name: string): ChangeSet {
  return { id: generateChangeSetId(), name, createdAt: Date.now(), mutations: [], applied: false };
}

/** Push `mutations` as the newest edit of `modelId`, and file them in the active change set. */
export function recordHistory(s: HistoryState, modelId: string, mutations: readonly Mutation[]): HistoryPatch {
  return {
    undoStacks: new Map(s.undoStacks).set(modelId, appendHistory(s.undoStacks.get(modelId) ?? [], mutations)),
    redoStacks: new Map(s.redoStacks).set(modelId, []),
    dirtyModels: new Set(s.dirtyModels).add(modelId),
    mutationVersion: s.mutationVersion + 1,
    ...fileInChangeSet(s, mutations),
  };
}

export interface HistoryEdit { modelId: string; mutation: Mutation }

/** {@link recordHistory} for the edits of one action, in the order they were made and possibly to several models. */
export function recordHistories(s: HistoryState, edits: readonly HistoryEdit[]): HistoryPatch {
  const byModel = new Map<string, Mutation[]>();
  for (const { modelId, mutation } of edits) {
    const mutations = byModel.get(modelId);
    if (mutations) mutations.push(mutation);
    else byModel.set(modelId, [mutation]);
  }
  const undoStacks = new Map(s.undoStacks);
  const redoStacks = new Map(s.redoStacks);
  const dirtyModels = new Set(s.dirtyModels);
  for (const [modelId, mutations] of byModel) {
    undoStacks.set(modelId, appendHistory(undoStacks.get(modelId) ?? [], mutations));
    redoStacks.set(modelId, []);
    dirtyModels.add(modelId);
  }
  return { undoStacks, redoStacks, dirtyModels, mutationVersion: s.mutationVersion + 1,
    ...fileInChangeSet(s, edits.map((edit) => edit.mutation)) };
}

/** File `mutations` in `targetId` if that set exists, else in the active set (started if there is none). */
function fileInChangeSet(s: ChangeSetState, mutations: readonly Mutation[], targetId?: string): ChangeSetPatch {
  if (mutations.length === 0) return {};
  const changeSets = new Map(s.changeSets);
  let activeChangeSetId = s.activeChangeSetId;
  let target = targetId === undefined ? undefined : changeSets.get(targetId);
  if (!target) {
    target = activeChangeSetId === null ? undefined : changeSets.get(activeChangeSetId);
    if (!target) {
      target = newChangeSet(UNSAVED_CHANGE_SET_NAME);
      activeChangeSetId = target.id;
    }
  }
  changeSets.set(target.id, { ...target, mutations: appendHistory(target.mutations, mutations) });
  for (const mutation of mutations) filedIn.set(mutation, target.id);
  return { changeSets, activeChangeSetId };
}

/**
 * Forget edits that history no longer holds (cleared, pruned with a removed
 * model, invalidated by a peer, released with an appearance command): they
 * leave every change set, so a set never lists an edit that cannot be undone
 * or redone. Every site that removes entries from the stacks other than by
 * undo / redo calls this (undo / redo use `moveChangeSetEntries`).
 */
export function dropFromChangeSets(s: ChangeSetState, gone: Iterable<Mutation> | ReadonlySet<string>): ChangeSetPatch {
  const ids = gone instanceof Set ? gone : new Set([...(gone as Iterable<Mutation>)].map((mutation) => mutation.id));
  if (ids.size === 0) return {};
  let changeSets: Map<string, ChangeSet> | null = null;
  for (const set of s.changeSets.values()) {
    if (!set.mutations.some((mutation) => ids.has(mutation.id))) continue;
    changeSets ??= new Map(s.changeSets);
    changeSets.set(set.id, { ...set, mutations: set.mutations.filter((mutation) => !ids.has(mutation.id)) });
  }
  return changeSets ? { changeSets } : {};
}

/** The stacks of `modelId` emptied (its undo entries also leave their change sets). */
export function clearModelHistory(s: HistoryState, modelId: string): Pick<HistoryState, 'undoStacks' | 'redoStacks'> & ChangeSetPatch {
  return {
    undoStacks: new Map(s.undoStacks).set(modelId, []),
    redoStacks: new Map(s.redoStacks).set(modelId, []),
    ...dropFromChangeSets(s, s.undoStacks.get(modelId) ?? []),
  };
}

/** Undo takes `moved` out of their change sets; redo files them back where they were. */
export function moveChangeSetEntries(s: ChangeSetState, moved: readonly Mutation[], direction: 'undo' | 'redo'): ChangeSetPatch {
  if (direction === 'undo') {
    const bySet = new Map<string, Set<Mutation>>();
    for (const mutation of moved) {
      const id = filedIn.get(mutation);
      if (id !== undefined && s.changeSets.has(id)) bySet.set(id, (bySet.get(id) ?? new Set()).add(mutation));
    }
    if (bySet.size === 0) return {};
    const changeSets = new Map(s.changeSets);
    for (const [id, gone] of bySet) {
      const set = changeSets.get(id)!;
      changeSets.set(id, { ...set, mutations: set.mutations.filter((mutation) => !gone.has(mutation)) });
    }
    return { changeSets };
  }
  // Redo pops the redo stack newest-undone first, which is the original order.
  // One append per target set: a Bulk batch can be thousands of edits.
  const byTarget = new Map<string | undefined, Mutation[]>();
  for (const mutation of moved) {
    const id = filedIn.get(mutation);
    const key = id !== undefined && s.changeSets.has(id) ? id : undefined;
    const run = byTarget.get(key);
    if (run) run.push(mutation);
    else byTarget.set(key, [mutation]);
  }
  let state: ChangeSetState = s;
  for (const [id, mutations] of byTarget) state = { ...state, ...fileInChangeSet(state, mutations, id) };
  return { changeSets: state.changeSets, activeChangeSetId: state.activeChangeSetId };
}

const mutationTypes = {
  CREATE_PROPERTY: true, UPDATE_PROPERTY: true, DELETE_PROPERTY: true,
  CREATE_PROPERTY_SET: true, DELETE_PROPERTY_SET: true, DETACH_PROPERTY_SET: true, DETACH_QUANTITY_SET: true,
  CREATE_QUANTITY: true, UPDATE_QUANTITY: true, DELETE_QUANTITY: true, DELETE_QUANTITY_SET: true,
  UPDATE_ATTRIBUTE: true, UPDATE_POSITIONAL_ATTRIBUTE: true, UPDATE_ENTITY_TYPE: true,
  CREATE_ENTITY: true, DELETE_ENTITY: true, SESSION_EDIT: true,
} satisfies Record<MutationType, true>;

function hasName(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

// Set and member names may be empty: the property writers accept them, and an
// exported set must import again.
function isSetOrMemberName(value: unknown): value is string {
  return typeof value === 'string';
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

// NaN and the infinities are values too, and a change set file holds them (#15630).
// Files of older versions have null instead.
function isQuantityValue(value: unknown): boolean {
  return value === null || typeof value === 'number';
}

function isPropertyValue(value: unknown): boolean {
  const pending = [value];
  while (pending.length > 0) {
    const entry = pending.pop();
    if (Array.isArray(entry)) {
      for (const member of entry) pending.push(member);
    } else if (entry !== null && typeof entry !== 'string' && typeof entry !== 'boolean' && typeof entry !== 'number') {
      return false;
    }
  }
  return true;
}

function hasSetMembers(value: unknown, isValue: (value: unknown) => boolean): boolean {
  return Array.isArray(value) && value.every((member: unknown) => {
    if (!member || typeof member !== 'object' || Array.isArray(member)) return false;
    const { name, value: memberValue } = member as Record<string, unknown>;
    return isSetOrMemberName(name) && isValue(memberValue);
  });
}

function hasMutationFields(type: MutationType, row: Record<string, unknown>): boolean {
  const hasSet = isSetOrMemberName(row.psetName);
  const hasMember = hasSet && isSetOrMemberName(row.propName);
  switch (type) {
    case 'CREATE_PROPERTY':
    case 'UPDATE_PROPERTY':
      return hasMember && isPropertyValue(row.newValue);
    case 'DELETE_PROPERTY':
    case 'DELETE_QUANTITY':
      return hasMember;
    case 'CREATE_PROPERTY_SET':
      return hasSet && hasSetMembers(row.newValue, isPropertyValue);
    case 'DETACH_PROPERTY_SET':
    case 'DETACH_QUANTITY_SET':
      return hasSet && hasName(row.setGlobalId) && row.setGlobalId.trim().length > 0;
    case 'DELETE_PROPERTY_SET':
    case 'DELETE_QUANTITY_SET':
      return hasSet && row.setGlobalId === undefined;
    case 'CREATE_QUANTITY':
      // Whole-set creation and single-member creation share this history type.
      return row.propName === undefined
        ? hasSet && hasSetMembers(row.newValue, isQuantityValue)
        : hasMember && isQuantityValue(row.newValue);
    case 'UPDATE_QUANTITY':
      return hasMember && isQuantityValue(row.newValue);
    case 'UPDATE_ATTRIBUTE':
      return hasName(row.attributeName) && isPropertyValue(row.newValue);
    case 'UPDATE_POSITIONAL_ATTRIBUTE':
      // STEP positional values also carry typed, literal and real markers.
      return typeof row.attributeName === 'string' && /^@\d+$/.test(row.attributeName) && Object.hasOwn(row, 'newValue');
    case 'UPDATE_ENTITY_TYPE':
      return hasName(row.entityType);
    case 'CREATE_ENTITY':
      // Created-entity records can carry their IFC class in either field.
      return hasName(row.attributeName) || hasName(row.entityType);
    case 'DELETE_ENTITY':
      return true;
    case 'SESSION_EDIT':
      return hasName(row.sessionKind);
  }
}

function isChangeSetMutation(value: unknown): value is Mutation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return typeof row.id === 'string'
    && typeof row.type === 'string' && Object.hasOwn(mutationTypes, row.type)
    && isFiniteNumber(row.timestamp)
    && typeof row.modelId === 'string'
    && typeof row.entityId === 'number' && Number.isSafeInteger(row.entityId) && row.entityId >= 0
    && [row.psetName, row.propName, row.attributeName, row.sessionKind].every(field => field === undefined || typeof field === 'string')
    && hasMutationFields(row.type as MutationType, row);
}

/** The file of a change set, as `ChangeSetManager` writes it: plain JSON would turn NaN and the infinities into null (#15630). */
export function writeChangeSetFile(changeSet: ChangeSet): string {
  const manager = new ChangeSetManager();
  const copy = manager.createChangeSet(changeSet.name);
  // The manager keeps its own id for the copy, while the file names the set's.
  const key = copy.id;
  Object.assign(copy, changeSet);
  return manager.exportChangeSet(key);
}

/**
 * Read a file of {@link writeChangeSetFile} or `ChangeSetManager`, whose
 * reader restores non-finite numbers. A new id avoids clashing with the set
 * it was exported from. Null when the text is not a change set.
 */
export function parseChangeSetFile(json: string): ChangeSet | null {
  // The reader checks no field, so none is trusted before the checks below.
  let changeSet: { name?: unknown; createdAt?: unknown; mutations?: unknown };
  try {
    changeSet = new ChangeSetManager().importChangeSet(json);
  } catch (error) {
    console.warn('Not a change set file:', error);
    return null;
  }
  if (typeof changeSet.name !== 'string' || !Array.isArray(changeSet.mutations)
    || !changeSet.mutations.every(isChangeSetMutation)) return null;
  return {
    id: generateChangeSetId(),
    name: changeSet.name,
    createdAt: typeof changeSet.createdAt === 'number' ? changeSet.createdAt : Date.now(),
    mutations: changeSet.mutations,
    applied: false,
  };
}
