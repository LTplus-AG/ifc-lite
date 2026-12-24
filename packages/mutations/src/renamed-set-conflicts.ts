/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Conflict detection, warning formatting, and undone-quantity-row inspection
 * shared by `renamed-set-guard.ts` (#15089 step 1).
 */

import type { PropertySet, QuantitySet } from '@ifc-lite/data';
import { attached, type DetachedSets } from './detached-sets.js';
import { historyForMember } from './indexed-mutation-history.js';
import { overlayRowKey } from './overlay-row-key.js';
import { sameOverlayValue } from './overlay-value-equality.js';
import { computeSetClaims, setPropertyMutations } from './same-name-set-claims.js';
import {
  attributeKey,
  type AttributeMutation, type IfcAttributeValue, type Mutation, type PropertyMutation, type QuantityMutation, type SetOverlaySnapshot,
} from './types.js';

export type SetKind = SetOverlaySnapshot['kind'];
export type SourceSet = (PropertySet | QuantitySet) & { expressId?: number; predefined?: boolean };
export type ConflictReason = 'pending-on-source' | 'pending-on-target' | 'deleted-source' | 'deleted-target';

export interface SetRenameConflict {
  readonly kind: SetKind; readonly recordId: number; readonly entityId: number;
  readonly before: string; readonly after: string; readonly members: readonly string[]; readonly reason: ConflictReason;
}

export interface RenameGuardContext {
  attributeMutations: ReadonlyMap<string, AttributeMutation>; positionalAttrMutations: ReadonlyMap<number, ReadonlyMap<number, IfcAttributeValue>>;
  propertyMutations: ReadonlyMap<string, PropertyMutation>; propertyKeysByEntity: ReadonlyMap<number, ReadonlySet<string>>;
  quantityMutations: ReadonlyMap<string, QuantityMutation>; quantityKeysByEntity: ReadonlyMap<number, ReadonlySet<string>>;
  newPsets: ReadonlyMap<number, ReadonlyMap<string, PropertySet>>; newQsets: ReadonlyMap<number, ReadonlyMap<string, QuantitySet>>;
  deletedPsets: ReadonlySet<string>; deletedQsets: ReadonlySet<string>; detachedSets: DetachedSets;
  mutationHistory?: Mutation[]; deleteQuantityMutation?: (entityId: number, key: string) => void;
  sourcePropertySets(id: number): PropertySet[]; sourceQuantitySets(id: number): QuantitySet[];
  originalPropertySets(id: number): PropertySet[]; originalQuantitySets(id: number): QuantitySet[];
}

function describeConflict(c: SetRenameConflict): string {
  const members = c.members.join(', '), target = c.after === '' ? '""' : `"${c.after}"`;
  if (c.reason === 'pending-on-source') return `Cannot rename set "${c.before}" (#${c.recordId}) to ${target}: #${c.entityId} has pending edits (${members}) on "${c.before}"`;
  if (c.reason === 'pending-on-target') return `Cannot rename set "${c.before}" (#${c.recordId}) to ${target}: #${c.entityId} already has pending edits (${members}) on ${target}`;
  const deleted = c.reason === 'deleted-target' ? c.after : c.before;
  return `Cannot rename set "${c.before}" (#${c.recordId}) to ${target}: "${deleted}" is deleted on #${c.entityId}`;
}

/** Shared exact warning text emitted by both TypeScript and Rust when a rename cannot be refused. */
export function formatRenameWarning(c: SetRenameConflict): string {
  const kept = c.reason === 'pending-on-target' || c.reason === 'deleted-target' ? c.after : c.before;
  const target = c.after === '' ? '""' : `"${c.after}"`;
  return c.members.length > 0
    ? `Renamed set "${c.before}" (#${c.recordId}) to ${target}, leaving pending edits (${c.members.join(', ')}) on #${c.entityId} under "${kept}".`
    : `Renamed set "${c.before}" (#${c.recordId}) to ${target}, leaving a pending set deletion on #${c.entityId} under "${kept}".`;
}

/** Thrown when renaming a set record would orphan or collide with pending edits or deletions. */
export class SetRenameConflictError extends Error {
  readonly conflicts: readonly SetRenameConflict[];
  readonly kind: SetKind; readonly recordId: number; readonly entityId: number;
  readonly before: string; readonly after: string; readonly members: readonly string[]; readonly reason: ConflictReason;
  constructor(conflicts: readonly SetRenameConflict[]) {
    const action = conflicts.every(c => c.reason === 'deleted-source' || c.reason === 'deleted-target')
      ? 'Undo the deletion first, or export and open the exported file.'
      : 'Undo the pending edit first, or export and open the exported file.';
    super(`${conflicts.map(describeConflict).join('; ')}. ${action}`);
    this.name = 'SetRenameConflictError';
    this.conflicts = conflicts;
    ({ kind: this.kind, recordId: this.recordId, entityId: this.entityId, before: this.before, after: this.after, members: this.members, reason: this.reason } = conflicts[0]!);
  }
}

export const recordExpressId = (set: object): number | undefined =>
  'expressId' in set && typeof set.expressId === 'number' && Number.isSafeInteger(set.expressId) && set.expressId > 0 ? set.expressId : undefined;
export const entityOfKey = (key: string): number => Number(key.slice(0, key.indexOf(':')));
export const decodePositionalName = (value: IfcAttributeValue | undefined): string => {
  if (typeof value !== 'string') return '';
  const t = value.trim();
  return t === '$' || t === '*' || /^#\d+$/.test(t) || /^\.[A-Z0-9_]+\.$/i.test(t) ? '' : value;
};
const decodeNamedName = (value: unknown): string => (typeof value === 'string' && value !== '$' ? value : '');

export const liveName = (baseName: string, recordId: number, attrs: RenameGuardContext['attributeMutations'], pos: RenameGuardContext['positionalAttrMutations']): string => {
  const slots = pos.get(recordId);
  if (slots?.has(2)) return decodePositionalName(slots.get(2));
  const named = attrs.get(attributeKey(recordId, 'Name'));
  return named !== undefined ? decodeNamedName(named.value) : baseName;
};

export const predictedAfterName = (recordId: number, attr: string, pendingValue: unknown, pos: RenameGuardContext['positionalAttrMutations']): string =>
  attr === '@2' ? decodePositionalName(pendingValue as IfcAttributeValue)
    : pos.get(recordId)?.has(2) ? decodePositionalName(pos.get(recordId)!.get(2)) : decodeNamedName(pendingValue);

export function liveSetsOf(ctx: RenameGuardContext, kind: SetKind, id: number): SourceSet[] {
  const live: SourceSet[] = kind === 'property'
    ? attached(ctx.detachedSets, id, 'property', ctx.sourcePropertySets(id), () => ctx.originalPropertySets(id))
    : attached(ctx.detachedSets, id, 'quantity', ctx.sourceQuantitySets(id), () => ctx.originalQuantitySets(id));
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

/** Undoing a quantity edit restores its value through a `SET` overlay row rather than deleting the key (#14755). */
export function isUndoneQuantityRow(ctx: RenameGuardContext, entityId: number, setName: string, quantName: string, row: QuantityMutation): boolean {
  if (row.operation !== 'SET' || row.pendingUnit || !ctx.mutationHistory?.length) return false;
  const rows = historyForMember(ctx.mutationHistory, entityId, setName, quantName)
    .filter(r => r.type === 'CREATE_QUANTITY' || r.type === 'UPDATE_QUANTITY' || r.type === 'DELETE_QUANTITY' || r.type === 'DELETE_QUANTITY_SET');
  if (rows.length === 0 || (rows[0]!.type === 'CREATE_QUANTITY' && !rows[0]!.setOverlay) || rows.some(r => !r.undone)) return false;
  const first = rows.find(r => r.type === 'UPDATE_QUANTITY');
  if (!first || !sameOverlayValue(row.value, first.oldValue)) return false;
  if (first.oldQuantityType !== undefined && row.quantityType !== first.oldQuantityType) return false;
  if (first.oldUnitFromFile) return row.unit === undefined && !row.unitRemoved;
  return first.oldUnit === null ? row.unit === undefined : first.oldUnit === undefined || (row.unit === first.oldUnit && !row.unitRemoved);
}

/** Quantity overlay keys under `(entityId, setName)` whose records are all undone and match the file's base value. */
export function undoneQuantityKeysForSet(ctx: RenameGuardContext, entityId: number, setName: string): Array<readonly [key: string, member: string]> {
  return setPropertyMutations(entityId, setName, ctx.quantityKeysByEntity, ctx.quantityMutations)
    .filter(([member, row]) => isUndoneQuantityRow(ctx, entityId, setName, member, row))
    .map(([member]) => [overlayRowKey(entityId, setName, member), member]);
}

export function pendingMembersForSet(ctx: RenameGuardContext, kind: SetKind, entityId: number, setName: string): string[] {
  const names = new Set<string>();
  if (kind === 'property') {
    for (const [member] of setPropertyMutations(entityId, setName, ctx.propertyKeysByEntity, ctx.propertyMutations)) names.add(member);
    for (const p of ctx.newPsets.get(entityId)?.get(setName)?.properties ?? []) names.add(p.name);
  } else {
    for (const [member, row] of setPropertyMutations(entityId, setName, ctx.quantityKeysByEntity, ctx.quantityMutations)) {
      if (!isUndoneQuantityRow(ctx, entityId, setName, member, row)) names.add(member);
    }
    for (const q of ctx.newQsets.get(entityId)?.get(setName)?.quantities ?? []) names.add(q.name);
  }
  return [...names].sort();
}

export function collectConflictsForSets(
  ctx: RenameGuardContext, kind: SetKind, entityId: number, sets: readonly SourceSet[], recordId: number, afterFor: (before: string) => string,
): SetRenameConflict[] {
  const out: SetRenameConflict[] = [], renamed = sets.find(s => recordExpressId(s) === recordId);
  if (!renamed || (kind === 'property' && renamed.predefined)) return out;
  const before = renamed.name, after = afterFor(before);
  if (after === before) return out;
  const deletedSets = kind === 'property' ? ctx.deletedPsets : ctx.deletedQsets;

  if (deletedSets.has(`${entityId}:${before}`)) out.push({ kind, recordId, entityId, before, after, members: [], reason: 'deleted-source' });
  else {
    const allPending = pendingMembersForSet(ctx, kind, entityId, before);
    if (allPending.length > 0) {
      const isEligible = (s: SourceSet) => (kind !== 'property' || !s.predefined) && !deletedSets.has(`${entityId}:${s.name}`);
      const claims = computeSetClaims(sets, (s): readonly { name: string }[] => (kind === 'property' ? (s as PropertySet).properties : (s as QuantitySet).quantities), isEligible);
      const ownerMap = claims.claimingInstanceForMember.get(before), firstBefore = claims.firstInstanceOfSetName.get(before);
      const renamedMembers = new Set(kind === 'property' ? (renamed as PropertySet).properties.map(p => p.name) : (renamed as QuantitySet).quantities.map(q => q.name));
      const owned = allPending.filter(m => { const owner = ownerMap?.get(m); return owner !== undefined ? owner === renamed : renamedMembers.has(m) || firstBefore === renamed; });
      if (owned.length > 0) out.push({ kind, recordId, entityId, before, after, members: owned, reason: 'pending-on-source' });
    }
  }
  if (after !== '') {
    if (deletedSets.has(`${entityId}:${after}`)) out.push({ kind, recordId, entityId, before, after, members: [], reason: 'deleted-target' });
    else {
      const targetPending = pendingMembersForSet(ctx, kind, entityId, after);
      if (targetPending.length > 0) out.push({ kind, recordId, entityId, before, after, members: targetPending, reason: 'pending-on-target' });
    }
  }
  return out;
}

export function collectConflictsForRecord(ctx: RenameGuardContext, owners: Iterable<number>, recordId: number, afterFor: (before: string) => string): SetRenameConflict[] {
  const out: SetRenameConflict[] = [];
  for (const entityId of owners) {
    for (const kind of ['property', 'quantity'] as const) {
      out.push(...collectConflictsForSets(ctx, kind, entityId, liveSetsOf(ctx, kind, entityId), recordId, afterFor));
    }
  }
  return out;
}
