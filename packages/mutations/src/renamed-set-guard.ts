/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Refuses renaming a property or quantity set through its `Name` / `@2`
 * attribute while pending edits or deletions could be orphaned or collide, and
 * emits structured warnings where refusal is impossible (undo, journal import,
 * remote room updates) (#15089 step 1).
 */

import type { OverlaySnapshot } from './cooperative-overlay-access.js';
import type { JournalScope } from './settled-journal.js';
import { attributeKey, type AttributeMutation, type IfcAttributeValue } from './types.js';
import {
  collectConflictsForRecord, collectConflictsForSets, entityOfKey, formatRenameWarning,
  isUndoneQuantityRow, liveName, liveSetsOf, pendingMembersForSet, predictedAfterName,
  recordExpressId, SetRenameConflictError, undoneQuantityKeysForSet,
  type RenameGuardContext, type SetKind, type SetRenameConflict, type SourceSet,
} from './renamed-set-conflicts.js';

export { formatRenameWarning, SetRenameConflictError };
export type { RenameGuardContext, SetRenameConflict };

interface UnrefusedFrame { depth: number; onWarning?: (warnings: readonly string[], conflicts: readonly SetRenameConflict[]) => void }
export interface RenameOwnerState { readonly reset: number; readonly edits: number; readonly dirty: ReadonlySet<number> | null; clearDirty(): void }
const unrefusedByView = new WeakMap<object, UnrefusedFrame>();
const warningsByView = new WeakMap<object, SetRenameConflict[]>();
const uiWarningsByView = new WeakMap<object, { text: string; conflict: SetRenameConflict }[]>();
const mergeCheckers = new WeakMap<object, (snapshots: readonly OverlaySnapshot[]) => Array<readonly [number, string]>>();

/** Run `fn` without refusing set renames (for inbound shared-room updates that must never reject). */
export function runWithoutRenameRefusal<T>(view: object, fn: () => T, onWarning?: (warnings: readonly string[], conflicts: readonly SetRenameConflict[]) => void): T {
  const prev = unrefusedByView.get(view);
  unrefusedByView.set(view, { depth: (prev?.depth ?? 0) + 1, onWarning: onWarning ?? prev?.onWarning });
  try { return fn(); } finally { if (prev) unrefusedByView.set(view, prev); else unrefusedByView.delete(view); }
}

export function getRenameWarnings(view: object, context: () => RenameGuardContext): readonly string[] {
  const stored = warningsByView.get(view);
  if (!stored?.length) return [];
  const ctx = context(), out: string[] = [];
  for (const c of stored) {
    const live = liveSetsOf(ctx, c.kind, c.entityId).find(s => recordExpressId(s) === c.recordId);
    if (live && live.name === c.before) continue;
    const kept = c.reason === 'pending-on-target' || c.reason === 'deleted-target' ? c.after : c.before;
    const deleted = c.kind === 'property' ? ctx.deletedPsets : ctx.deletedQsets;
    let active = c;
    if (c.members.length === 0) {
      if (!deleted.has(`${c.entityId}:${kept}`)) continue;
    } else {
      const remaining = pendingMembersForSet(ctx, c.kind, c.entityId, kept).filter(m => c.members.includes(m));
      if (remaining.length === 0) continue;
      active = remaining.length === c.members.length ? c : { ...c, members: remaining };
    }
    const text = formatRenameWarning(active);
    if (!out.includes(text)) out.push(text);
  }
  return out;
}

export function drainRenameUiWarnings(view: object): Array<{ text: string; conflict: SetRenameConflict }> {
  const list = uiWarningsByView.get(view); if (!list?.length) return [];
  uiWarningsByView.delete(view); return list;
}

export function clearRenameWarnings(view: object): void { warningsByView.delete(view); uiWarningsByView.delete(view); }

function appendUnique<T>(map: WeakMap<object, T[]>, to: object, items: readonly T[] | undefined, key: (item: T) => string): T[] {
  if (!items?.length) return [];
  let dst = map.get(to); if (!dst) { dst = []; map.set(to, dst); }
  const added: T[] = [];
  for (const item of items) if (!dst.some(d => key(d) === key(item))) { dst.push(item); added.push(item); }
  return added;
}

function removeEntries<T>(map: WeakMap<object, T[]>, target: object, entries: readonly T[]): void {
  const list = entries.length ? map.get(target) : undefined; if (!list?.length) return;
  const drop = new Set(entries), kept = list.filter(item => !drop.has(item));
  if (kept.length) map.set(target, kept); else map.delete(target);
}

export function snapshotRenameWarnings(from: object, includeUi = false): { commit(to: object): () => void } {
  const warnings = (warningsByView.get(from) ?? []).map(c => ({ ...c, members: [...c.members] }));
  const ui = includeUi ? (uiWarningsByView.get(from) ?? []).map(w => ({ text: w.text, conflict: { ...w.conflict, members: [...w.conflict.members] } })) : [];
  return { commit: (to: object) => {
    const addedW = appendUnique(warningsByView, to, warnings, formatRenameWarning), addedUi = appendUnique(uiWarningsByView, to, ui, w => w.text);
    return () => { removeEntries(warningsByView, to, addedW); removeEntries(uiWarningsByView, to, addedUi); };
  } };
}

export const registerMergeRenameChecker = (view: object, checker: (snapshots: readonly OverlaySnapshot[]) => Array<readonly [number, string]>): void => { mergeCheckers.set(view, checker); };
export const runMergeRenameCheck = (view: object, snapshots: readonly OverlaySnapshot[]): Array<readonly [number, string]> => mergeCheckers.get(view)?.(snapshots) ?? [];

const hasAnyPendingSetState = (ctx: RenameGuardContext): boolean =>
  ctx.propertyKeysByEntity.size > 0 || ctx.quantityKeysByEntity.size > 0 || ctx.newPsets.size > 0 || ctx.newQsets.size > 0 || ctx.deletedPsets.size > 0 || ctx.deletedQsets.size > 0;

function pendingEntitiesOf(ctx: RenameGuardContext): Set<number> {
  const ids = new Set<number>();
  for (const id of ctx.propertyKeysByEntity.keys()) ids.add(id);
  for (const id of ctx.quantityKeysByEntity.keys()) ids.add(id);
  for (const id of ctx.newPsets.keys()) ids.add(id);
  for (const id of ctx.newQsets.keys()) ids.add(id);
  for (const k of ctx.deletedPsets) ids.add(entityOfKey(k));
  for (const k of ctx.deletedQsets) ids.add(entityOfKey(k));
  return ids;
}

interface OwnerCache { reset: number; edits: number; read: Set<number>; byRecord: Map<number, Set<number>> }
const ownerCache = new WeakMap<object, OwnerCache>();

function fastOwnersOfRecord(view: object, state: RenameOwnerState, recordId: number): Set<number> | null | undefined {
  const cache = ownerCache.get(view);
  if (!cache || cache.reset !== state.reset || cache.edits !== state.edits) return undefined;
  return cache.byRecord.get(recordId) ?? null;
}

function ownersOfRecord(view: object, ctx: RenameGuardContext, state: RenameOwnerState, recordId: number): Set<number> | undefined {
  const last = ownerCache.get(view);
  const kept = last?.reset === state.reset ? last : undefined;
  if (kept?.edits === state.edits) return kept.byRecord.get(recordId);
  const cache: OwnerCache = kept ?? { reset: state.reset, edits: -1, read: new Set(), byRecord: new Map() };
  ownerCache.set(view, cache);
  const ids = kept && state.dirty !== null ? state.dirty : pendingEntitiesOf(ctx);
  for (const id of ids) {
    if (cache.read.has(id)) continue;
    cache.read.add(id);
    for (const set of [...ctx.sourcePropertySets(id), ...ctx.sourceQuantitySets(id)]) {
      const expressId = recordExpressId(set);
      if (expressId === undefined) continue;
      let owners = cache.byRecord.get(expressId);
      if (!owners) cache.byRecord.set(expressId, owners = new Set());
      owners.add(id);
    }
  }
  cache.edits = state.edits;
  state.clearDirty();
  return cache.byRecord.get(recordId);
}

function recordWarnings(view: object, conflicts: readonly SetRenameConflict[]): void {
  const texts = conflicts.map(formatRenameWarning);
  let stored = warningsByView.get(view);
  if (!stored) warningsByView.set(view, stored = []);
  for (let i = 0; i < texts.length; i++) if (!stored.some(d => formatRenameWarning(d) === texts[i]!)) stored.push(conflicts[i]!);
  const frame = unrefusedByView.get(view);
  if (frame?.onWarning) { frame.onWarning(texts, conflicts); return; }
  let ui = uiWarningsByView.get(view);
  if (!ui) uiWarningsByView.set(view, ui = []);
  for (let i = 0; i < texts.length; i++) ui.push({ text: texts[i]!, conflict: conflicts[i]! });
  for (const text of texts) console.warn(`[renamed-set-guard] ${text}`);
}

type QuantityPrune = readonly [entityId: number, key: string, setName: string, member: string];

/** Collect undone quantity overlay keys touched by a quantity-set rename so they never attach to another set taking that name. */
function collectUndoneQuantityPrunes(ctx: RenameGuardContext, owners: Iterable<number>, recordId: number, afterFor: (before: string) => string): QuantityPrune[] {
  const prunes: QuantityPrune[] = [];
  for (const entityId of owners) {
    if (!ctx.quantityKeysByEntity.has(entityId)) continue;
    const renamed = liveSetsOf(ctx, 'quantity', entityId).find(s => recordExpressId(s) === recordId);
    if (!renamed) continue;
    const before = renamed.name, after = afterFor(before);
    if (after === before) continue;
    for (const [key, member] of undoneQuantityKeysForSet(ctx, entityId, before)) prunes.push([entityId, key, before, member]);
    if (after !== '') for (const [key, member] of undoneQuantityKeysForSet(ctx, entityId, after)) prunes.push([entityId, key, after, member]);
  }
  return prunes;
}

/** Guard one `Name` / `@2` write: refuse before writing when `canRefuse`, or warn after when non-refusable. */
export function guardSetRename<T>(
  view: object, context: () => RenameGuardContext, state: RenameOwnerState,
  recordId: number, scope: JournalScope, rename: () => T, canRefuse: boolean, pendingValue?: unknown,
): T {
  const fast = fastOwnersOfRecord(view, state, recordId);
  if (fast === null) return rename();
  const ctx = context();
  if (!hasAnyPendingSetState(ctx)) return rename();
  const owners = fast ?? ownersOfRecord(view, ctx, state, recordId);
  if (!owners || owners.size === 0) return rename();

  const strict = canRefuse && !unrefusedByView.has(view);
  if (strict) {
    const afterFor = () => predictedAfterName(recordId, scope[1] ?? '', pendingValue, ctx.positionalAttrMutations);
    const conflicts = collectConflictsForRecord(ctx, owners, recordId, afterFor);
    if (conflicts.length > 0) throw new SetRenameConflictError(conflicts);
    const toPrune = collectUndoneQuantityPrunes(ctx, owners, recordId, afterFor);
    const result = rename();
    for (const [entityId, key] of toPrune) ctx.deleteQuantityMutation?.(entityId, key);
    return result;
  }

  const hadNameEdit = ctx.attributeMutations.has(attributeKey(recordId, 'Name')) || ctx.positionalAttrMutations.get(recordId)?.has(2);
  // Snapshot pre-rename sets before `rename()` mutates live overlay maps (and live extractors that read them).
  const beforeEntries: Array<{ id: number; kind: SetKind; sets: SourceSet[]; before: string }> = [];
  for (const id of owners) {
    for (const kind of ['property', 'quantity'] as const) {
      const sets = liveSetsOf(ctx, kind, id);
      const found = sets.find(s => recordExpressId(s) === recordId);
      if (found) beforeEntries.push({ id, kind, sets, before: found.name });
    }
  }
  const result = rename();
  const afterCtx = context();
  const conflicts: SetRenameConflict[] = [];
  for (const { id, kind, sets, before } of beforeEntries) {
    const after = liveSetsOf(afterCtx, kind, id).find(s => recordExpressId(s) === recordId)?.name;
    if (after === undefined || after === before) continue;
    const found = collectConflictsForSets(ctx, kind, id, sets, recordId, () => after);
    for (const conflict of found) {
      // #14842 keeps a source quantity-set deletion across its first rename when saving a replayed journal.
      if (kind === 'quantity' && !hadNameEdit && conflict.reason === 'deleted-source') {
        const first = ctx.mutationHistory?.find(row =>
          (row.entityId === id && row.type === 'DELETE_QUANTITY_SET' && row.psetName === before)
          || (row.entityId === recordId && (row.attributeName === 'Name' || row.attributeName === '@2')));
        if (first?.type === 'DELETE_QUANTITY_SET') continue;
      }
      conflicts.push(conflict);
    }
    if (kind === 'quantity') {
      for (const [key] of undoneQuantityKeysForSet(afterCtx, id, before)) afterCtx.deleteQuantityMutation?.(id, key);
      if (after !== '') for (const [key] of undoneQuantityKeysForSet(afterCtx, id, after)) afterCtx.deleteQuantityMutation?.(id, key);
    }
  }
  if (conflicts.length > 0) recordWarnings(view, conflicts);
  return result;
}

/** Pre-validate a batch of `Name` / `@2` writes before writing the first item, reporting ALL conflicts. */
export function validateBatchSetRenames(
  view: object, ctx: RenameGuardContext, state: RenameOwnerState,
  updates: ReadonlyArray<{ entityId: number; attr: 'Name' | '@2'; value: unknown }>,
): void {
  if (updates.length === 0 || !hasAnyPendingSetState(ctx) || unrefusedByView.has(view)) return;
  const simAttrs = new Map(ctx.attributeMutations), simPos = new Map([...ctx.positionalAttrMutations].map(([id, m]) => [id, new Map(m)]));
  const simCtx: RenameGuardContext = { ...ctx, attributeMutations: simAttrs, positionalAttrMutations: simPos };
  const allConflicts: SetRenameConflict[] = [];
  for (const { entityId: recordId, attr, value } of updates) {
    const owners = ownersOfRecord(view, ctx, state, recordId);
    if (owners && owners.size > 0) allConflicts.push(...collectConflictsForRecord(simCtx, owners, recordId, () => predictedAfterName(recordId, attr, value, simPos)));
    if (attr === '@2') {
      let slots = simPos.get(recordId); if (!slots) simPos.set(recordId, slots = new Map());
      slots.set(2, value as IfcAttributeValue);
    } else if (typeof value === 'string') simAttrs.set(attributeKey(recordId, 'Name'), { attribute: 'Name', value });
  }
  if (allConflicts.length > 0) throw new SetRenameConflictError(allConflicts);
}

/** Pre-validate all set renames across views entering `prepareMutationViewMerge`, returning undone quantity keys to prune from the merged overlay. */
export function checkMergeSetRenames(snapshots: readonly OverlaySnapshot[], contextFor: (snap: OverlaySnapshot) => RenameGuardContext): Array<readonly [number, string]> {
  const renamedIds = new Set<number>();
  for (const snap of snapshots) {
    for (const [key, mut] of snap.attributeMutations) if (mut.attribute === 'Name') renamedIds.add(entityOfKey(key));
    for (const [id, pos] of snap.positionalAttrMutations) if (pos.has(2)) renamedIds.add(id);
  }
  if (renamedIds.size === 0) return [];
  const mergedAttrs = new Map<string, AttributeMutation>(), mergedPos = new Map<number, Map<number, IfcAttributeValue>>();
  for (let i = snapshots.length - 1; i >= 0; i--) {
    for (const [k, v] of snapshots[i]!.attributeMutations) mergedAttrs.set(k, v);
    for (const [id, slots] of snapshots[i]!.positionalAttrMutations) {
      let bucket = mergedPos.get(id); if (!bucket) mergedPos.set(id, bucket = new Map());
      for (const [slot, val] of slots) bucket.set(slot, val);
    }
  }
  const contexts = snapshots.map(contextFor);
  const allConflicts: SetRenameConflict[] = [], seen = new Set<string>();
  const toPrune: QuantityPrune[] = [], seenPrune = new Set<string>();
  for (const ctx of contexts) {
    if (!hasAnyPendingSetState(ctx)) continue;
    const entities = pendingEntitiesOf(ctx);
    for (const recordId of renamedIds) {
      const afterFor = (before: string) => liveName(before, recordId, mergedAttrs, mergedPos);
      for (const c of collectConflictsForRecord(ctx, entities, recordId, afterFor)) {
        const sig = `${c.kind}:${c.recordId}:${c.entityId}:${c.before}:${c.after}:${c.reason}:${c.members.join(',')}`;
        if (!seen.has(sig)) { seen.add(sig); allConflicts.push(c); }
      }
      for (const prune of collectUndoneQuantityPrunes(ctx, entities, recordId, afterFor)) {
        const [, key] = prune;
        if (!seenPrune.has(key)) { seenPrune.add(key); toPrune.push(prune); }
      }
    }
  }
  if (allConflicts.length > 0) throw new SetRenameConflictError(allConflicts);
  return toPrune.filter(([entityId, key, setName, member]) => contexts.every(ctx => {
    const row = ctx.quantityMutations.get(key);
    if (!row) return true;
    return isUndoneQuantityRow(ctx, entityId, setName, member, row);
  })).map(([entityId, key]) => [entityId, key] as const);
}
