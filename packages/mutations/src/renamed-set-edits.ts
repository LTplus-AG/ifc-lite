/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Keeps pending property and quantity edits with their set when the set is
 * renamed through its own `Name` attribute (named or positional `@2`), alone,
 * on undo/redo, in merges, and across shared rooms (#15089).
 */

import type { PropertySet, QuantitySet } from '@ifc-lite/data';
import { attached, type DetachedSets } from './detached-sets.js';
import {
  applyRenameMoves, conflictMessage, isUnrefused, SetRenameConflictError,
  type MoveTargetContext, type PlannedMove, type SetRenameConflictInfo,
} from './renamed-set-moves.js';
import { computeSetClaims, setPropertyMutations } from './same-name-set-claims.js';
import type { JournalScope } from './settled-journal.js';
import {
  attributeKey, propertyKey, quantityKey,
  type AttributeMutation, type IfcAttributeValue, type SetOverlaySnapshot,
} from './types.js';

export {
  applyRenameMoves, runWithoutRenameRefusal, SetRenameConflictError,
  type PlannedMove, type SetRenameConflictInfo, type SetRenameConflictReason,
} from './renamed-set-moves.js';

type Kind = SetOverlaySnapshot['kind'];
type SourceSet = (PropertySet | QuantitySet) & { expressId?: number; predefined?: boolean };

export interface RenamedEditContext extends MoveTargetContext {
  attributeMutations: Map<string, AttributeMutation>;
  positionalAttrMutations: Map<number, Map<number, IfcAttributeValue>>;
  deletedPsets: Set<string>;
  deletedQsets: Set<string>;
  detachedSets: DetachedSets;
  quantityKeysByEntity: Map<number, Set<string>>;
  originalPropertySets(id: number): PropertySet[];
  originalQuantitySets(id: number): QuantitySet[];
}

/** Non-enumerable native EXPRESS id attached by on-demand set extractors. */
export function recordExpressId(set: object): number | undefined {
  return 'expressId' in set && typeof set.expressId === 'number'
    && Number.isSafeInteger(set.expressId) && set.expressId > 0
    ? set.expressId
    : undefined;
}

function decodePositionalName(value: IfcAttributeValue | undefined): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (trimmed === '$' || trimmed === '*' || /^#\d+$/.test(trimmed) || /^\.[A-Z0-9_]+\.$/i.test(trimmed)) return '';
  return value;
}

const decodeNamedName = (value: unknown): string => (typeof value === 'string' && value !== '$' ? value : '');

function liveName(
  baseName: string,
  recordId: number,
  attrs: ReadonlyMap<string, AttributeMutation>,
  pos: ReadonlyMap<number, ReadonlyMap<number, IfcAttributeValue>>,
): string {
  const slots = pos.get(recordId);
  if (slots?.has(2)) return decodePositionalName(slots.get(2));
  const named = attrs.get(attributeKey(recordId, 'Name'));
  return named !== undefined ? decodeNamedName(named.value) : baseName;
}

function predictedAfterName(
  recordId: number,
  scope: JournalScope,
  pendingValue: unknown,
  pos: ReadonlyMap<number, ReadonlyMap<number, IfcAttributeValue>>,
): string {
  if (scope[1] === '@2') return decodePositionalName(pendingValue as IfcAttributeValue);
  const slots = pos.get(recordId);
  if (slots?.has(2)) return decodePositionalName(slots.get(2));
  return decodeNamedName(pendingValue);
}

/** Attached sets of `id` under their current live names (works for live and file-only extractors). */
export function liveSetsOf(ctx: RenamedEditContext, kind: Kind, id: number): SourceSet[] {
  const raw = kind === 'property' ? ctx.sourcePropertySets(id) : ctx.sourceQuantitySets(id);
  const live = attached(
    ctx.detachedSets, id, kind, raw,
    () => (kind === 'property' ? ctx.originalPropertySets(id) : ctx.originalQuantitySets(id)),
  );
  return live.map(set => {
    const expressId = recordExpressId(set);
    if (expressId === undefined) return set as SourceSet;
    const name = liveName(set.name, expressId, ctx.attributeMutations, ctx.positionalAttrMutations);
    if (name === set.name) return set as SourceSet;
    const copy = { ...set, name };
    Object.defineProperty(copy, 'expressId', { value: expressId });
    return copy as SourceSet;
  });
}

interface EditOwners { shape: number; edits: number; read: Set<number>; byRecord: Map<number, Set<number>> }
const ownerCache = new WeakMap<object, EditOwners>();

function editOwners(view: object, ctx: RenamedEditContext, [shape, edits]: readonly [number, number]): EditOwners {
  const last = ownerCache.get(view), kept = last?.shape === shape ? last : undefined;
  if (kept?.edits === edits) return kept;
  const owners: EditOwners = kept ?? { shape, edits, read: new Set(), byRecord: new Map() };
  ownerCache.set(view, owners);
  owners.edits = edits;
  for (const id of new Set([...ctx.propertyKeysByEntity.keys(), ...ctx.quantityKeysByEntity.keys()])) {
    if (owners.read.has(id)) continue;
    owners.read.add(id);
    for (const set of [...ctx.sourcePropertySets(id), ...ctx.sourceQuantitySets(id)]) {
      const expressId = recordExpressId(set);
      if (expressId === undefined) continue;
      let ids = owners.byRecord.get(expressId);
      if (!ids) owners.byRecord.set(expressId, ids = new Set());
      ids.add(id);
    }
  }
  return owners;
}

const memberNamesOf = (kind: Kind, set: PropertySet | QuantitySet): readonly string[] =>
  kind === 'property' ? (set as PropertySet).properties.map(p => p.name) : (set as QuantitySet).quantities.map(q => q.name);

function pendingRows(ctx: RenamedEditContext, kind: Kind, entityId: number, setName: string): Array<{ memberName: string; key: string }> {
  if (kind === 'property') {
    return setPropertyMutations(entityId, setName, ctx.propertyKeysByEntity, ctx.propertyMutations, ctx.propertyTargets)
      .map(([memberName]) => ({ memberName, key: propertyKey(entityId, setName, memberName) }))
      .filter(({ key }) => ctx.propertyMutations.has(key));
  }
  const keys = ctx.quantityKeysByEntity.get(entityId);
  if (!keys) return [];
  const prefix = `${entityId}:${setName}:`;
  const rows: Array<{ memberName: string; key: string }> = [];
  for (const key of keys) {
    if (!ctx.quantityMutations.has(key)) continue;
    const target = ctx.quantityTargets.get(key);
    if (target) {
      if (target[0] !== setName) continue;
      rows.push({ memberName: target[1], key });
    } else if (key.startsWith(prefix)) {
      rows.push({ memberName: key.slice(prefix.length), key });
    }
  }
  return rows;
}

/** Partition pending member edits owned by `recordId` on `(entityId, kind)` into movable entries and conflicts. */
export function planEntitySetRename(
  ctx: RenamedEditContext,
  kind: Kind,
  entityId: number,
  recordId: number,
  beforeSets: readonly SourceSet[],
  afterSets: readonly SourceSet[],
  beforeName: string,
  afterName: string,
): { move: PlannedMove | null; conflicts: SetRenameConflictInfo[] } {
  const conflicts: SetRenameConflictInfo[] = [];
  if (afterName === beforeName) return { move: null, conflicts };
  const deletedSets = kind === 'property' ? ctx.deletedPsets : ctx.deletedQsets;
  if (deletedSets.has(`${entityId}:${beforeName}`)) return { move: null, conflicts };

  const renamedIndex = beforeSets.findIndex(s => recordExpressId(s) === recordId);
  if (renamedIndex < 0) return { move: null, conflicts };
  const renamedSet = beforeSets[renamedIndex];
  if (kind === 'property' && renamedSet.predefined) return { move: null, conflicts };

  const pending = pendingRows(ctx, kind, entityId, beforeName);
  if (pending.length === 0) return { move: null, conflicts };

  const isEligible = (s: SourceSet) => (kind !== 'property' || !s.predefined) && !deletedSets.has(`${entityId}:${s.name}`);
  const claims = computeSetClaims(
    beforeSets,
    s => (kind === 'property' ? (s as PropertySet).properties : (s as QuantitySet).quantities),
    isEligible,
  );
  const memberOwners = claims.claimingInstanceForMember.get(beforeName);
  const firstBefore = claims.firstInstanceOfSetName.get(beforeName);
  const renamedMembers = new Set(memberNamesOf(kind, renamedSet));
  const owned = pending.filter(({ memberName }) => {
    const owner = memberOwners?.get(memberName);
    return owner !== undefined ? owner === renamedSet : renamedMembers.has(memberName) || firstBefore === renamedSet;
  });
  if (owned.length === 0) return { move: null, conflicts };

  if (afterName === '') {
    conflicts.push({ kind, recordId, entityId, before: beforeName, after: afterName, members: owned.map(o => o.memberName), reason: 'empty-name' });
    return { move: null, conflicts };
  }
  if (deletedSets.has(`${entityId}:${afterName}`)) {
    conflicts.push({ kind, recordId, entityId, before: beforeName, after: afterName, members: owned.map(o => o.memberName), reason: 'deleted-target' });
    return { move: null, conflicts };
  }

  const mutations = kind === 'property' ? ctx.propertyMutations : ctx.quantityMutations;
  const newSets = kind === 'property' ? ctx.newPsets : ctx.newQsets;
  const newSetAtAfter = newSets.get(entityId)?.get(afterName);
  const newSetMembers = new Set(newSetAtAfter ? memberNamesOf(kind, newSetAtAfter) : []);
  const renamedAfterIndex = afterSets.findIndex(s => recordExpressId(s) === recordId);
  const otherAfterSets = afterSets
    .map((set, index) => ({ set, index }))
    .filter(({ set }) => recordExpressId(set) !== recordId && set.name === afterName && isEligible(set));

  const entries: PlannedMove['entries'] = [];
  const memberConflicts: string[] = [];
  const addedConflicts: string[] = [];
  for (const { memberName, key: oldKey } of owned) {
    const newKey = kind === 'property'
      ? propertyKey(entityId, afterName, memberName)
      : quantityKey(entityId, afterName, memberName);
    const collidesExisting = newKey !== oldKey && mutations.has(newKey);
    const collidesOtherSet = newSetMembers.has(memberName)
      || otherAfterSets.some(({ set }) => memberNamesOf(kind, set).includes(memberName));
    if (collidesExisting || collidesOtherSet) {
      memberConflicts.push(memberName);
      continue;
    }
    if (!renamedMembers.has(memberName) && renamedAfterIndex >= 0
      && otherAfterSets.some(({ index }) => index < renamedAfterIndex)) {
      addedConflicts.push(memberName);
      continue;
    }
    entries.push({ memberName, oldKey, newKey });
  }
  if (memberConflicts.length) conflicts.push({ kind, recordId, entityId, before: beforeName, after: afterName, members: memberConflicts, reason: 'member-conflict' });
  if (addedConflicts.length) conflicts.push({ kind, recordId, entityId, before: beforeName, after: afterName, members: addedConflicts, reason: 'added-member-conflict' });
  return {
    move: entries.length ? { kind, entityId, before: beforeName, after: afterName, entries } : null,
    conflicts,
  };
}

/** Run `rename` (which may change `Name` / `@2` of `recordId`), moving pending edits with it (#15089). */
export function renameBesideEdits<T>(
  view: object,
  context: () => RenamedEditContext,
  revisions: readonly [number, number],
  recordId: number,
  scope: JournalScope,
  rename: () => T,
  canRefuse: boolean,
  pendingValue?: unknown,
): T {
  const ctx = context();
  const hasEdits = ctx.propertyKeysByEntity.size > 0 || ctx.quantityKeysByEntity.size > 0;
  const owners = hasEdits ? editOwners(view, ctx, revisions).byRecord.get(recordId) : undefined;
  if (!owners || owners.size === 0) return rename();

  const concerned = [...owners].flatMap(id => (['property', 'quantity'] as const).flatMap(kind => {
    const beforeSets = liveSetsOf(ctx, kind, id);
    const renamed = beforeSets.find(set => recordExpressId(set) === recordId);
    return renamed ? [{ id, kind, beforeSets, before: renamed.name }] : [];
  }));
  if (concerned.length === 0) return rename();

  const strict = canRefuse && !isUnrefused(view);
  if (strict) {
    for (const { id, kind, beforeSets, before } of concerned) {
      const after = predictedAfterName(recordId, scope, pendingValue, ctx.positionalAttrMutations);
      if (after === before) continue;
      const afterSets = beforeSets.map(s => {
        if (recordExpressId(s) !== recordId) return s;
        const copy = { ...s, name: after };
        Object.defineProperty(copy, 'expressId', { value: recordId });
        return copy as SourceSet;
      });
      const { conflicts } = planEntitySetRename(ctx, kind, id, recordId, beforeSets, afterSets, before, after);
      if (conflicts.length > 0) throw new SetRenameConflictError(conflicts[0]);
    }
  }

  const result = rename();
  const afterCtx = context();
  const moves: PlannedMove[] = [];
  for (const { id, kind, beforeSets, before } of concerned) {
    const afterSets = liveSetsOf(afterCtx, kind, id);
    const after = afterSets.find(set => recordExpressId(set) === recordId)?.name;
    if (after === undefined || after === before) continue;
    const { move, conflicts } = planEntitySetRename(afterCtx, kind, id, recordId, beforeSets, afterSets, before, after);
    if (move) moves.push(move);
    for (const conflict of conflicts) {
      console.warn(`[renamed-set-edits] Kept pending edit(s) under "${conflict.before}" after renaming #${recordId} to "${conflict.after}": ${conflictMessage(conflict)}`);
    }
  }
  if (moves.length > 0) applyRenameMoves(afterCtx, moves);
  return result;
}
