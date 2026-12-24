/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Refuses renaming a property or quantity set through its `Name` / `@2`
 * attribute while pending edits or deletions could be orphaned or collide, and
 * emits structured warnings where refusal is impossible (undo, journal import,
 * remote room updates) (#15089 step 1).
 */

import type { PropertySet, QuantitySet } from '@ifc-lite/data';
import type { OverlaySnapshot } from './cooperative-overlay-access.js';
import { attached, type DetachedSets } from './detached-sets.js';
import { computeSetClaims, setPropertyMutations } from './same-name-set-claims.js';
import type { JournalScope } from './settled-journal.js';
import {
  attributeKey, propertyKey,
  type AttributeMutation, type IfcAttributeValue, type PropertyMutation, type QuantityMutation, type SetOverlaySnapshot,
} from './types.js';

type Kind = SetOverlaySnapshot['kind'];
type SourceSet = (PropertySet | QuantitySet) & { expressId?: number; predefined?: boolean };
type ConflictReason = 'pending-on-source' | 'pending-on-target' | 'deleted-source' | 'deleted-target';

export interface SetRenameConflict {
  readonly kind: Kind; readonly recordId: number; readonly entityId: number;
  readonly before: string; readonly after: string; readonly members: readonly string[]; readonly reason: ConflictReason;
}

export interface RenameGuardContext {
  attributeMutations: ReadonlyMap<string, AttributeMutation>; positionalAttrMutations: ReadonlyMap<number, ReadonlyMap<number, IfcAttributeValue>>;
  propertyTargets: ReadonlyMap<string, readonly [string, string]>; propertyMutations: ReadonlyMap<string, PropertyMutation>;
  propertyKeysByEntity: ReadonlyMap<number, ReadonlySet<string>>; quantityTargets: ReadonlyMap<string, readonly [string, string]>;
  quantityMutations: ReadonlyMap<string, QuantityMutation>; quantityKeysByEntity: ReadonlyMap<number, ReadonlySet<string>>;
  newPsets: ReadonlyMap<number, ReadonlyMap<string, PropertySet>>; newQsets: ReadonlyMap<number, ReadonlyMap<string, QuantitySet>>;
  deletedPsets: ReadonlySet<string>; deletedQsets: ReadonlySet<string>; detachedSets: DetachedSets;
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
  readonly kind: Kind; readonly recordId: number; readonly entityId: number;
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

interface UnrefusedFrame { depth: number; onWarning?: (warnings: readonly string[], conflicts: readonly SetRenameConflict[]) => void }
export interface RenameOwnerState { readonly reset: number; readonly edits: number; readonly dirty: ReadonlySet<number> | null; clearDirty(): void }
const unrefusedByView = new WeakMap<object, UnrefusedFrame>();
const warningsByView = new WeakMap<object, SetRenameConflict[]>();
const uiWarningsByView = new WeakMap<object, { text: string; conflict: SetRenameConflict }[]>();
const mergeCheckers = new WeakMap<object, (snapshots: readonly OverlaySnapshot[]) => void>();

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
export const registerMergeRenameChecker = (view: object, checker: (snapshots: readonly OverlaySnapshot[]) => void): void => { mergeCheckers.set(view, checker); };
export const runMergeRenameCheck = (view: object, snapshots: readonly OverlaySnapshot[]): void => { mergeCheckers.get(view)?.(snapshots); };

const recordExpressId = (set: object): number | undefined => 'expressId' in set && typeof set.expressId === 'number' && Number.isSafeInteger(set.expressId) && set.expressId > 0 ? set.expressId : undefined;
const entityOfKey = (key: string): number => Number(key.slice(0, key.indexOf(':')));
const decodePositionalName = (value: IfcAttributeValue | undefined): string => {
  if (typeof value !== 'string') return '';
  const t = value.trim();
  return t === '$' || t === '*' || /^#\d+$/.test(t) || /^\.[A-Z0-9_]+\.$/i.test(t) ? '' : value;
};
const decodeNamedName = (value: unknown): string => (typeof value === 'string' && value !== '$' ? value : '');
const liveName = (baseName: string, recordId: number, attrs: RenameGuardContext['attributeMutations'], pos: RenameGuardContext['positionalAttrMutations']): string => {
  const slots = pos.get(recordId);
  if (slots?.has(2)) return decodePositionalName(slots.get(2));
  const named = attrs.get(attributeKey(recordId, 'Name'));
  return named !== undefined ? decodeNamedName(named.value) : baseName;
};
const predictedAfterName = (recordId: number, attr: string, pendingValue: unknown, pos: RenameGuardContext['positionalAttrMutations']): string =>
  attr === '@2' ? decodePositionalName(pendingValue as IfcAttributeValue)
    : pos.get(recordId)?.has(2) ? decodePositionalName(pos.get(recordId)!.get(2)) : decodeNamedName(pendingValue);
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

function liveSetsOf(ctx: RenameGuardContext, kind: Kind, id: number): SourceSet[] {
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

function pendingMembersForSet(ctx: RenameGuardContext, kind: Kind, entityId: number, setName: string): string[] {
  const names = new Set<string>();
  if (kind === 'property') {
    for (const [memberName] of setPropertyMutations(entityId, setName, ctx.propertyKeysByEntity, ctx.propertyMutations, ctx.propertyTargets)) {
      if (ctx.propertyMutations.has(propertyKey(entityId, setName, memberName))) names.add(memberName);
    }
    for (const p of ctx.newPsets.get(entityId)?.get(setName)?.properties ?? []) names.add(p.name);
  } else {
    const keys = ctx.quantityKeysByEntity.get(entityId);
    const prefix = `${entityId}:${setName}:`;
    if (keys) {
      for (const key of keys) {
        if (!ctx.quantityMutations.has(key)) continue;
        const target = ctx.quantityTargets.get(key);
        if (target) { if (target[0] === setName) names.add(target[1]); }
        else if (key.startsWith(prefix)) names.add(key.slice(prefix.length));
      }
    }
    for (const q of ctx.newQsets.get(entityId)?.get(setName)?.quantities ?? []) names.add(q.name);
  }
  return [...names].sort();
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

function collectConflictsForSets(
  ctx: RenameGuardContext,
  kind: Kind,
  entityId: number,
  sets: readonly SourceSet[],
  recordId: number,
  afterFor: (before: string) => string,
): SetRenameConflict[] {
  const out: SetRenameConflict[] = [];
  const renamed = sets.find(s => recordExpressId(s) === recordId);
  if (!renamed || (kind === 'property' && renamed.predefined)) return out;
  const before = renamed.name;
  const after = afterFor(before);
  if (after === before) return out;
  const deletedSets = kind === 'property' ? ctx.deletedPsets : ctx.deletedQsets;

  if (deletedSets.has(`${entityId}:${before}`)) {
    out.push({ kind, recordId, entityId, before, after, members: [], reason: 'deleted-source' });
  } else {
    const allPending = pendingMembersForSet(ctx, kind, entityId, before);
    if (allPending.length > 0) {
      const isEligible = (s: SourceSet) => (kind !== 'property' || !s.predefined) && !deletedSets.has(`${entityId}:${s.name}`);
      const claims = computeSetClaims(sets, (s): readonly { name: string }[] => (kind === 'property' ? (s as PropertySet).properties : (s as QuantitySet).quantities), isEligible);
      const ownerMap = claims.claimingInstanceForMember.get(before);
      const firstBefore = claims.firstInstanceOfSetName.get(before);
      const renamedMembers = new Set(kind === 'property' ? (renamed as PropertySet).properties.map(p => p.name) : (renamed as QuantitySet).quantities.map(q => q.name));
      const owned = allPending.filter(m => {
        const owner = ownerMap?.get(m);
        return owner !== undefined ? owner === renamed : renamedMembers.has(m) || firstBefore === renamed;
      });
      if (owned.length > 0) out.push({ kind, recordId, entityId, before, after, members: owned, reason: 'pending-on-source' });
    }
  }

  if (after !== '') {
    if (deletedSets.has(`${entityId}:${after}`)) {
      out.push({ kind, recordId, entityId, before, after, members: [], reason: 'deleted-target' });
    } else {
      const targetPending = pendingMembersForSet(ctx, kind, entityId, after);
      if (targetPending.length > 0) out.push({ kind, recordId, entityId, before, after, members: targetPending, reason: 'pending-on-target' });
    }
  }
  return out;
}

function collectConflictsForRecord(ctx: RenameGuardContext, owners: Iterable<number>, recordId: number, afterFor: (before: string) => string): SetRenameConflict[] {
  const out: SetRenameConflict[] = [];
  for (const entityId of owners) {
    for (const kind of ['property', 'quantity'] as const) {
      out.push(...collectConflictsForSets(ctx, kind, entityId, liveSetsOf(ctx, kind, entityId), recordId, afterFor));
    }
  }
  return out;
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
    const conflicts = collectConflictsForRecord(ctx, owners, recordId, () => predictedAfterName(recordId, scope[1] ?? '', pendingValue, ctx.positionalAttrMutations));
    if (conflicts.length > 0) throw new SetRenameConflictError(conflicts);
    return rename();
  }

  // Snapshot pre-rename sets before `rename()` mutates live overlay maps (and live extractors that read them).
  const beforeEntries: Array<{ id: number; kind: Kind; sets: SourceSet[]; before: string }> = [];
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
    conflicts.push(...collectConflictsForSets(ctx, kind, id, sets, recordId, () => after));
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

/** Pre-validate all set renames across views entering `prepareMutationViewMerge`, reporting ALL conflicts. */
export function checkMergeSetRenames(snapshots: readonly OverlaySnapshot[], contextFor: (snap: OverlaySnapshot) => RenameGuardContext): void {
  const renamedIds = new Set<number>();
  for (const snap of snapshots) {
    for (const [key, mut] of snap.attributeMutations) if (mut.attribute === 'Name') renamedIds.add(entityOfKey(key));
    for (const [id, pos] of snap.positionalAttrMutations) if (pos.has(2)) renamedIds.add(id);
  }
  if (renamedIds.size === 0) return;
  const mergedAttrs = new Map<string, AttributeMutation>(), mergedPos = new Map<number, Map<number, IfcAttributeValue>>();
  for (let i = snapshots.length - 1; i >= 0; i--) {
    for (const [k, v] of snapshots[i]!.attributeMutations) mergedAttrs.set(k, v);
    for (const [id, slots] of snapshots[i]!.positionalAttrMutations) {
      let bucket = mergedPos.get(id); if (!bucket) mergedPos.set(id, bucket = new Map());
      for (const [slot, val] of slots) bucket.set(slot, val);
    }
  }
  const allConflicts: SetRenameConflict[] = [], seen = new Set<string>();
  for (const snap of snapshots) {
    const ctx = contextFor(snap); if (!hasAnyPendingSetState(ctx)) continue;
    const entities = pendingEntitiesOf(ctx);
    for (const recordId of renamedIds) {
      for (const c of collectConflictsForRecord(ctx, entities, recordId, before => liveName(before, recordId, mergedAttrs, mergedPos))) {
        const sig = `${c.kind}:${c.recordId}:${c.entityId}:${c.before}:${c.after}:${c.reason}:${c.members.join(',')}`;
        if (!seen.has(sig)) { seen.add(sig); allConflicts.push(c); }
      }
    }
  }
  if (allConflicts.length > 0) throw new SetRenameConflictError(allConflicts);
}
