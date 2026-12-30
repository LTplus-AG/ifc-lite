/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Migrate pending property/quantity edits when an `IfcPropertySet` or
 * `IfcElementQuantity` record's `Name` changes (#15089).
 */

import type { PropertySet, QuantitySet } from '@ifc-lite/data';
import { tryCooperativeOverlay } from './cooperative-overlay-access.js';
import type { MutablePropertyView } from './mutable-property-view.js';
import { isBaseSetMasked, type DeletedSetRecords } from './deleted-set-records.js';
import { recordId } from './detached-sets.js';
import type { NewEntityMap } from './new-entity-map.js';
import { moveFileQuantity, propertyRenameEntries } from './set-rename-ownership.js';
import { overlayRowKey } from './overlay-row-key.js';
import {
  attributeKey,
  type AttributeMutation,
  type IfcAttributeValue,
  type PropertyMutation,
  type QuantityMutation,
} from './types.js';

export type SetRenameKind = 'property' | 'quantity';

/** Thrown when a local rename of a set would cause an edited or deleted member to land in another set of the same name. */
export class SetRenameConflictError extends Error {
  readonly setId: number;
  readonly kind: SetRenameKind;
  readonly oldName: string;
  readonly newName: string;
  readonly entityId: number;
  readonly memberName: string;

  constructor(params: {
    setId: number;
    kind: SetRenameKind;
    oldName: string;
    newName: string;
    entityId: number;
    memberName: string;
  }) {
    const kindLabel = params.kind === 'property' ? 'property set' : 'quantity set';
    super(
      `Cannot rename ${kindLabel} "${params.oldName}" to "${params.newName}": #${params.entityId} already has "${params.memberName}" in another "${params.newName}" set. Choose another name or undo the edit to "${params.memberName}" first.`,
    );
    this.name = 'SetRenameConflictError';
    this.setId = params.setId;
    this.kind = params.kind;
    this.oldName = params.oldName;
    this.newName = params.newName;
    this.entityId = params.entityId;
    this.memberName = params.memberName;
  }
}

export interface SetRenameContext {
  readonly propertyTargets: Map<string, readonly [string, string]>;
  readonly quantityTargets: Map<string, readonly [string, string]>;
  readonly propertyMutations: Map<string, PropertyMutation>;
  readonly quantityMutations: Map<string, QuantityMutation>;
  readonly propertyKeysByEntity: Map<number, Set<string>>;
  readonly quantityKeysByEntity: Map<number, Set<string>>;
  readonly deletedPsets: Set<string>;
  readonly deletedPsetRecords?: DeletedSetRecords;
  readonly deletedQsets: Set<string>;
  readonly deletedQsetRecords?: DeletedSetRecords;
  readonly newPsets: Map<number, Map<string, PropertySet>>;
  readonly newQsets: Map<number, Map<string, QuantitySet>>;
  readonly attributeMutations: Map<string, AttributeMutation>;
  readonly positionalAttrMutations: Map<number, Map<number, IfcAttributeValue>>;
  readonly newEntities: NewEntityMap;
  getBasePropertiesForEntity(entityId: number): PropertySet[];
  getBaseQuantitiesForEntity(entityId: number): QuantitySet[];
  setPropertyMutation(entityId: number, key: string, mutation: PropertyMutation, target: readonly [string, string]): void;
  deletePropertyMutation(entityId: number, key: string): void;
  setQuantityMutation(entityId: number, key: string, mutation: QuantityMutation, target: readonly [string, string]): void;
  deleteQuantityMutation(entityId: number, key: string): void;
  markOverlayChanged(entityId?: number): void;
}

const remoteApplyDepth = new WeakMap<object, number>();

/** Run remote-origin room edits against `view` without refusing set-rename conflicts (#15089). */
export function withRemoteApply<T>(view: object, fn: () => T): T {
  const depth = remoteApplyDepth.get(view) ?? 0;
  remoteApplyDepth.set(view, depth + 1);
  try {
    return fn();
  } finally {
    if (depth === 0) remoteApplyDepth.delete(view);
    else remoteApplyDepth.set(view, depth);
  }
}

/** Whether `view` is currently inside a `withRemoteApply` scope. */
export function isRemoteApply(view: object): boolean {
  return (remoteApplyDepth.get(view) ?? 0) > 0;
}

/** Prior names observed for set record `setId` on `view` before renames in this session. */
export function getPriorSetNames(view: MutablePropertyView, setId: number): ReadonlySet<string> {
  return new Set(tryCooperativeOverlay(view)?.capture().priorSetNames.get(setId));
}

function recordPriorSetName({ priorSetNames: bySet }: RenameState, setId: number, oldName: string): void {
  let names = bySet.get(setId);
  if (!names) bySet.set(setId, names = new Set());
  names.add(oldName);
}

type RenameState = Pick<SetRenameContext, 'attributeMutations' | 'positionalAttrMutations' | 'newEntities'
  | 'propertyKeysByEntity' | 'quantityKeysByEntity'> & { priorSetNames: Map<number, Set<string>> };

/** A runtime object is retained by the attribute writer, but cannot name a set (#13360). */
export function namedSetValue(value: unknown): string {
  return typeof value === 'string' && value.trim() !== '$' ? value : '';
}

export function readOverrideName(ctx: Pick<RenameState, 'attributeMutations' | 'positionalAttrMutations' | 'newEntities'>, setId: number): string | undefined {
  const named = ctx.attributeMutations.get(attributeKey(setId, 'Name'));
  if (named !== undefined) return namedSetValue(named.value);
  const positional = ctx.positionalAttrMutations.get(setId)?.get(2);
  if (positional !== undefined) {
    return typeof positional === 'string' ? positional : '';
  }
  const created = ctx.newEntities.peek(setId);
  if (created) {
    const raw = created.attributes[2];
    return typeof raw === 'string' ? raw : '';
  }
  return undefined;
}

interface GenericSet {
  readonly name: string;
  readonly predefined?: boolean;
  readonly members: readonly string[];
  readonly expressId?: number;
}

interface PendingEntry {
  readonly key: string;
  readonly memberName: string;
  readonly propertyMut?: PropertyMutation;
  readonly remaining?: PropertyMutation;
  readonly quantityMut?: QuantityMutation;
  readonly isNewMember: boolean;
}

interface OwnerPlan {
  readonly kind: SetRenameKind;
  readonly ownerId: number;
  readonly oldName: string;
  readonly targetIndex: number;
  readonly liveSets: readonly GenericSet[];
  readonly entries: readonly PendingEntry[];
}

function toGenericPset(set: PropertySet): GenericSet {
  return {
    name: set.name,
    predefined: set.predefined,
    members: set.properties.map(p => p.name),
    expressId: recordId(set),
  };
}

function toGenericQset(set: QuantitySet): GenericSet {
  return {
    name: set.name,
    members: set.quantities.map(q => q.name),
    expressId: recordId(set),
  };
}

function memberOwnedByTarget(
  liveSets: readonly GenericSet[],
  targetSet: GenericSet,
  setId: number,
  memberName: string,
): boolean {
  const sameOld = liveSets.filter(s => s.name === targetSet.name);
  if (sameOld.length <= 1) return true;
  const firstWithMember = sameOld.find(s => s.members.includes(memberName));
  if (firstWithMember) return firstWithMember.expressId === setId;
  return sameOld[0].expressId === setId;
}

function collectOwnerPlans(ctx: SetRenameContext, setId: number, overrideName: string | undefined): OwnerPlan[] {
  const plans: OwnerPlan[] = [];
  for (const ownerId of ctx.propertyKeysByEntity.keys()) {
    const base = ctx.getBasePropertiesForEntity(ownerId);
    const liveSets = base
      .filter(s => !s.predefined && !isBaseSetMasked(ctx.deletedPsets, ctx.deletedPsetRecords, ownerId, s))
      .map(toGenericPset);
    const targetIndex = liveSets.findIndex(s => s.expressId === setId);
    if (targetIndex < 0) continue;
    const targetSet = liveSets[targetIndex];
    const oldName = overrideName ?? targetSet.name;
    const entries: PendingEntry[] = [];
    for (const entry of propertyRenameEntries(ctx, ownerId, base, setId, oldName)) {
      entries.push({ ...entry, isNewMember: !targetSet.members.includes(entry.memberName) });
    }
    if (entries.length > 0) plans.push({ kind: 'property', ownerId, oldName, targetIndex, liveSets, entries });
  }
  for (const ownerId of ctx.quantityKeysByEntity.keys()) {
    const base = ctx.getBaseQuantitiesForEntity(ownerId);
    const liveSets = base
      .filter(s => !isBaseSetMasked(ctx.deletedQsets, ctx.deletedQsetRecords, ownerId, s))
      .map(toGenericQset);
    const targetIndex = liveSets.findIndex(s => s.expressId === setId);
    if (targetIndex < 0) continue;
    const targetSet = liveSets[targetIndex];
    const oldName = overrideName ?? targetSet.name;
    const entries: PendingEntry[] = [];
    const retained: PendingEntry[] = [];
    const current = liveSets.map(set => set.expressId === undefined ? set
      : { ...set, name: readOverrideName(ctx, set.expressId) ?? set.name });
    for (const key of ctx.quantityKeysByEntity.get(ownerId) ?? []) {
      const target = ctx.quantityTargets.get(key);
      if (!target || (target[0] !== oldName && target[0] !== targetSet.name)) continue;
      const memberName = target[1];
      const quantityMut = ctx.quantityMutations.get(key);
      if (!quantityMut) continue;
      // Retained edits predate name reuse. Later writes at the same name
      // belong to the live claimant, unless the file owner still holds it.
      if (quantityMut.retainedSetId !== undefined) {
        if (quantityMut.retainedSetId !== setId) continue;
      } else if (liveSets.some((s, i) => s.name === target[0] && current[i].name === target[0])) {
        if (target[0] !== targetSet.name || !memberOwnedByTarget(liveSets, targetSet, setId, memberName)) continue;
      } else if (current.some(s => s.name === target[0])) {
        if (target[0] !== oldName || !memberOwnedByTarget(current, current[targetIndex], setId, memberName)) continue;
      } else if (!memberOwnedByTarget(liveSets, targetSet, setId, memberName)) continue;
      (target[0] === oldName ? entries : retained).push({
        key,
        memberName,
        quantityMut,
        isNewMember: !targetSet.members.includes(memberName),
      });
    }
    // Check both addresses against the live destination. Keep the native
    // address in its own plan so the post-write file-reader guard applies.
    for (const [address, rows] of [[oldName, entries], [targetSet.name, retained]] as const) {
      if (rows.length) plans.push({ kind: 'quantity', ownerId, oldName: address, targetIndex, liveSets: current, entries: rows });
    }
  }
  return plans;
}

function hasMemberConflict(
  ctx: SetRenameContext,
  plan: OwnerPlan,
  entry: PendingEntry,
  setId: number,
  newName: string,
): boolean {
  const { kind, ownerId, liveSets, targetIndex } = plan;
  const { memberName, isNewMember } = entry;
  const otherNewSets = liveSets.filter(s => s.expressId !== setId && s.name === newName);
  if (otherNewSets.some(s => s.members.includes(memberName))) return true;
  if (isNewMember && liveSets.some((s, i) => i < targetIndex && s.expressId !== setId && s.name === newName)) {
    return true;
  }
  const destKey = overlayRowKey(ownerId, newName, memberName);
  if (kind === 'property') {
    if (ctx.propertyMutations.has(destKey)) return true;
    if (ctx.newPsets.get(ownerId)?.get(newName)?.properties.some(p => p.name === memberName)) return true;
  } else {
    // A file-only reader can retain this very edit at the destination.
    // The live sibling checks above still apply when returning to that key.
    if (destKey !== entry.key && ctx.quantityMutations.has(destKey)) return true;
    if (ctx.newQsets.get(ownerId)?.get(newName)?.quantities.some(q => q.name === memberName)) return true;
  }
  return false;
}

function resolveAfterName(ctx: SetRenameContext, plan: OwnerPlan, setId: number, overrideAfter: string | undefined): string {
  if (overrideAfter !== undefined) return overrideAfter;
  const base = plan.kind === 'property'
    ? ctx.getBasePropertiesForEntity(plan.ownerId)
    : ctx.getBaseQuantitiesForEntity(plan.ownerId);
  return base.find(s => recordId(s) === setId)?.name ?? '';
}

/**
 * Wrap a write or removal of `Name` (or positional slot 2) on `setId`.
 * Moves pending edits of every owning entity to the new set name, or refuses
 * local edits that would collide with another set's member of the same name.
 */
export function withSetNameChange<T>(
  view: object,
  state: RenameState,
  context: () => SetRenameContext,
  setId: number,
  isNameSlot: boolean,
  nonRefusable: boolean,
  nextValue: string | null | undefined,
  applyWrite: () => T,
): T {
  if (!isNameSlot) return applyWrite();
  const overrideBefore = readOverrideName(state, setId);
  // Undo of a Name still records aliases for late room events. Only pending
  // member edits need the full overlay context (#15033).
  const ctx = state.propertyKeysByEntity.size || state.quantityKeysByEntity.size ? context() : undefined;
  const plans = ctx ? collectOwnerPlans(ctx, setId, overrideBefore) : [];

  if (ctx && nextValue !== undefined && !nonRefusable && !isRemoteApply(view)) {
    const candidateName = nextValue === null ? '' : nextValue;
    for (const plan of plans) {
      const liveName = overrideBefore ?? plan.oldName;
      if (liveName === candidateName) continue;
      for (const entry of plan.entries) {
        if (hasMemberConflict(ctx, plan, entry, setId, candidateName)) {
          throw new SetRenameConflictError({
            setId,
            kind: plan.kind,
            oldName: liveName,
            newName: candidateName,
            entityId: plan.ownerId,
            memberName: entry.memberName,
          });
        }
      }
    }
  }

  const result = applyWrite();
  const overrideAfter = readOverrideName(state, setId);

  // Undo may restore the file name before any member edit has arrived.
  // A later room event can still address the override we just removed.
  if (overrideBefore && overrideBefore !== overrideAfter) {
    recordPriorSetName(state, setId, overrideBefore);
  }

  if (!ctx) return result;
  for (const plan of plans) {
    const newName = nextValue !== undefined
      ? (nextValue ?? '')
      : resolveAfterName(ctx, plan, setId, overrideAfter);
    if (plan.oldName && newName && plan.oldName !== newName) {
      recordPriorSetName(state, setId, plan.oldName);
    }
    if (plan.oldName === newName) continue;
    // A file-only quantity reader still joins edits by the native name.
    // STEP's withCurrentSetNames reconciles that set with the renamed record.
    const after = plan.kind === 'quantity' ? ctx.getBaseQuantitiesForEntity(plan.ownerId)
      .find(set => recordId(set) === setId) : undefined;
    if (after?.name === plan.oldName) {
      for (const entry of plan.entries) {
        if (entry.quantityMut && entry.quantityMut.retainedSetId !== setId) {
          ctx.setQuantityMutation(plan.ownerId, entry.key, { ...entry.quantityMut, retainedSetId: setId }, [plan.oldName, entry.memberName]);
        }
      }
      continue;
    }
    let movedAny = false;
    for (const entry of plan.entries) {
      if (hasMemberConflict(ctx, plan, entry, setId, newName)) {
        const kindLabel = plan.kind === 'property' ? 'property set' : 'quantity set';
        console.warn(
          `[ifc-lite] Set rename of ${kindLabel} #${setId} ("${plan.oldName}" -> "${newName}") left edit "${entry.memberName}" on #${plan.ownerId} under "${plan.oldName}" because another "${newName}" set already has "${entry.memberName}".`,
        );
        continue;
      }
      const destKey = overlayRowKey(plan.ownerId, newName, entry.memberName);
      if (plan.kind === 'property' && entry.propertyMut) {
        if (entry.remaining) {
          ctx.setPropertyMutation(plan.ownerId, entry.key, entry.remaining, [plan.oldName, entry.memberName]);
        } else {
          ctx.deletePropertyMutation(plan.ownerId, entry.key);
          ctx.propertyTargets.delete(entry.key);
        }
        ctx.setPropertyMutation(plan.ownerId, destKey, {
          ...entry.propertyMut, setRenameSources: [...new Set([...(entry.propertyMut.setRenameSources ?? []), plan.oldName])],
        }, [newName, entry.memberName]);
      } else if (plan.kind === 'quantity' && entry.quantityMut) {
        if (after) moveFileQuantity(ctx, plan.ownerId, plan.oldName, newName, entry.memberName, entry.quantityMut, after);
        ctx.deleteQuantityMutation(plan.ownerId, entry.key);
        ctx.quantityTargets.delete(entry.key);
        ctx.setQuantityMutation(plan.ownerId, destKey, {
          ...entry.quantityMut, setRenameSources: [...new Set([...(entry.quantityMut.setRenameSources ?? []), plan.oldName])],
        }, [newName, entry.memberName]);
      }
      movedAny = true;
    }
    if (movedAny) ctx.markOverlayChanged(plan.ownerId);
  }
  return result;
}
