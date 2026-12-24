/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Conflict error, non-refusal scope marker, and in-place key migration for
 * renamed property and quantity sets (#15089).
 */

import { PropertyValueType, QuantityType, type PropertySet, type QuantitySet } from '@ifc-lite/data';
import {
  generateMutationId, type PropertyMutation, type QuantityMutation, type SetOverlaySnapshot,
} from './types.js';

type Kind = SetOverlaySnapshot['kind'];

export type SetRenameConflictReason = 'member-conflict' | 'added-member-conflict' | 'empty-name' | 'deleted-target';

export interface SetRenameConflictInfo {
  readonly kind: Kind;
  readonly recordId: number;
  readonly entityId: number;
  readonly before: string;
  readonly after: string;
  readonly members: readonly string[];
  readonly reason: SetRenameConflictReason;
}

export function conflictMessage(info: SetRenameConflictInfo): string {
  const list = info.members.join(', ');
  if (info.reason === 'empty-name') {
    return `Cannot clear the Name of ${info.kind} set #${info.recordId} ("${info.before}") on #${info.entityId}: it has pending edits (${list}). Keep a name, or undo or export the pending edit first.`;
  }
  if (info.reason === 'added-member-conflict') {
    return `Cannot rename ${info.kind} set #${info.recordId} from "${info.before}" to "${info.after}" on #${info.entityId}: an earlier set named "${info.after}" would take over the added ${list}. Choose another name, or undo or export the pending edit first.`;
  }
  if (info.reason === 'deleted-target') {
    return `Cannot rename ${info.kind} set #${info.recordId} from "${info.before}" to "${info.after}" on #${info.entityId}: "${info.after}" is deleted on this element, which would hide pending edits (${list}). Choose another name, or undo or export the pending edit first.`;
  }
  return `Cannot rename ${info.kind} set #${info.recordId} from "${info.before}" to "${info.after}" on #${info.entityId}: another set named "${info.after}" already has ${list}. Choose another name, or undo or export the pending edit first.`;
}

/** Raised when a direct user/script rename of a set would misplace a pending edit (#15089). */
export class SetRenameConflictError extends Error {
  readonly kind: Kind;
  readonly recordId: number;
  readonly entityId: number;
  readonly before: string;
  readonly after: string;
  readonly members: readonly string[];
  readonly reason: SetRenameConflictReason;

  constructor(info: SetRenameConflictInfo) {
    super(conflictMessage(info));
    this.name = 'SetRenameConflictError';
    this.kind = info.kind;
    this.recordId = info.recordId;
    this.entityId = info.entityId;
    this.before = info.before;
    this.after = info.after;
    this.members = [...info.members];
    this.reason = info.reason;
  }
}

const unrefusedDepth = new WeakMap<object, number>();

/** Run inbound shared-room or replay writes without refusing set renames on conflict (#15089 condition 2). */
export function runWithoutRenameRefusal<T>(view: object, fn: () => T): T {
  unrefusedDepth.set(view, (unrefusedDepth.get(view) ?? 0) + 1);
  try { return fn(); }
  finally {
    const next = (unrefusedDepth.get(view) ?? 1) - 1;
    if (next <= 0) unrefusedDepth.delete(view);
    else unrefusedDepth.set(view, next);
  }
}

export const isUnrefused = (view: object): boolean => (unrefusedDepth.get(view) ?? 0) > 0;

export interface PlannedMove {
  readonly kind: Kind;
  readonly entityId: number;
  readonly before: string;
  readonly after: string;
  readonly entries: Array<{ readonly memberName: string; readonly oldKey: string; readonly newKey: string }>;
}

export interface MoveTargetContext {
  propertyKeysByEntity: Map<number, Set<string>>;
  propertyTargets: Map<string, readonly [string, string]>;
  propertyMutations: Map<string, PropertyMutation>;
  quantityTargets: Map<string, readonly [string, string]>;
  quantityMutations: Map<string, QuantityMutation>;
  newPsets: Map<number, Map<string, PropertySet>>;
  newQsets: Map<number, Map<string, QuantitySet>>;
  sourcePropertySets(id: number): PropertySet[];
  sourceQuantitySets(id: number): QuantitySet[];
  setPropertyMutation(entityId: number, key: string, mutation: PropertyMutation, target?: readonly [string, string]): void;
  deletePropertyMutation(entityId: number, key: string): void;
  setQuantityMutation(entityId: number, key: string, mutation: QuantityMutation, target?: readonly [string, string]): void;
  deleteQuantityMutation(entityId: number, key: string): void;
  markOverlayChanged(entityId: number, shapeless: Kind): void;
}

/** Apply validated move plans in place, keeping `newPsets`/`newQsets` aligned for file-only extractors. */
export function applyRenameMoves(ctx: MoveTargetContext, plans: readonly PlannedMove[]): void {
  for (const { kind, entityId, before, after, entries } of plans) {
    const movedNames = new Set(entries.map(e => e.memberName));
    if (kind === 'property') {
      const moved: Array<{ memberName: string; newKey: string; mutation: PropertyMutation }> = [];
      for (const { memberName, oldKey, newKey } of entries) {
        const mut = ctx.propertyMutations.get(oldKey);
        if (!mut) continue;
        const nextMut: PropertyMutation = mut.renamedFrom?.psetName === before
          ? { ...mut, renamedFrom: { ...mut.renamedFrom, psetName: after } }
          : mut;
        moved.push({ memberName, newKey, mutation: nextMut });
        ctx.deletePropertyMutation(entityId, oldKey);
        ctx.propertyTargets.delete(oldKey);
      }
      for (const { memberName, newKey, mutation } of moved) ctx.setPropertyMutation(entityId, newKey, mutation, [after, memberName]);
      for (const rowKey of ctx.propertyKeysByEntity.get(entityId) ?? []) {
        const ref = ctx.propertyMutations.get(rowKey);
        if (ref?.renamedFrom?.psetName === before && movedNames.has(ref.renamedFrom.propName)) {
          ctx.propertyMutations.set(rowKey, { ...ref, renamedFrom: { ...ref.renamedFrom, psetName: after } });
        }
      }
      const entityPsets = ctx.newPsets.get(entityId);
      const stale = entityPsets?.get(before);
      if (entityPsets && stale) {
        stale.properties = stale.properties.filter(p => !movedNames.has(p.name));
        if (stale.properties.length === 0) {
          entityPsets.delete(before);
          if (entityPsets.size === 0) ctx.newPsets.delete(entityId);
        }
      }
      if (!ctx.sourcePropertySets(entityId).some(s => s.name === after)) {
        const setRows = moved.filter(m => m.mutation.operation === 'SET');
        if (setRows.length) {
          let map = ctx.newPsets.get(entityId);
          if (!map) ctx.newPsets.set(entityId, map = new Map());
          const existing = map.get(after) ?? { name: after, globalId: `new_${generateMutationId()}`, properties: [] };
          for (const { memberName, mutation } of setRows) {
            const prop = { name: memberName, type: mutation.valueType ?? PropertyValueType.String, value: mutation.value ?? null, unit: mutation.unit, dataType: mutation.dataType };
            const idx = existing.properties.findIndex(p => p.name === memberName);
            if (idx >= 0) existing.properties[idx] = prop; else existing.properties.push(prop);
          }
          map.set(after, existing);
        }
      }
    } else {
      const moved: Array<{ memberName: string; newKey: string; mutation: QuantityMutation }> = [];
      for (const { memberName, oldKey, newKey } of entries) {
        const mut = ctx.quantityMutations.get(oldKey);
        if (!mut) continue;
        moved.push({ memberName, newKey, mutation: mut });
        ctx.deleteQuantityMutation(entityId, oldKey);
        ctx.quantityTargets.delete(oldKey);
      }
      for (const { memberName, newKey, mutation } of moved) ctx.setQuantityMutation(entityId, newKey, mutation, [after, memberName]);
      const entityQsets = ctx.newQsets.get(entityId);
      const stale = entityQsets?.get(before);
      if (entityQsets && stale) {
        stale.quantities = stale.quantities.filter(q => !movedNames.has(q.name));
        if (stale.quantities.length === 0) {
          entityQsets.delete(before);
          if (entityQsets.size === 0) ctx.newQsets.delete(entityId);
        }
      }
      if (!ctx.sourceQuantitySets(entityId).some(s => s.name === after)) {
        const setRows = moved.filter(m => m.mutation.operation === 'SET');
        if (setRows.length) {
          let map = ctx.newQsets.get(entityId);
          if (!map) ctx.newQsets.set(entityId, map = new Map());
          const existing = map.get(after) ?? { name: after, quantities: [] };
          for (const { memberName, mutation } of setRows) {
            const qty = { name: memberName, type: mutation.quantityType ?? QuantityType.Count, value: mutation.value ?? 0, unit: mutation.unit };
            const idx = existing.quantities.findIndex(q => q.name === memberName);
            if (idx >= 0) existing.quantities[idx] = qty; else existing.quantities.push(qty);
          }
          map.set(after, existing);
        }
      }
    }
    ctx.markOverlayChanged(entityId, kind);
  }
}
