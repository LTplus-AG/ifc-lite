/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The source records an edited quantity set of an element is written from.
 *
 * The session's rows are flat numbers, so a set written from them alone loses
 * what a number cannot say: the record of every quantity nobody touched, and
 * whole `IfcPhysicalComplexQuantity` groups. Each regenerated set is therefore
 * tied to the ONE source set it replaces, by record id and not by name, and
 * names that set's own members except the ones the session, or a base the
 * caller installed, says something else about. Type
 * objects do the same in `step-type-owned-quantities.ts`.
 */

import type { Quantity, QuantitySet } from '@ifc-lite/data';
import { isUnrepresentableNumericValue, type IfcEntity } from '@ifc-lite/parser';
import { retainReusedMember } from './step-shared-atom-retention.js';
import type { ExportPass } from './step-export-types.js';
import { readLeadingGuid } from './merged-guid.js';
import { attributeEdit, currentSetLine, decodeNativeSetLine, setNameOfLine } from './step-native-set-record.js';
import { entityLineText, getElementQuantityName, getPropertyIdsInSet, hasEmptySourceMembers, type PropertySetContext } from './step-property-set-readers.js';
import { sameSourceText, sourceSetText, type SourceSetText } from './step-property-set-source-text.js';
import type { SharedSetDetachments } from './step-pset-copy-on-write.js';
import { quantitySetDeleted } from './step-renamed-quantity-sets.js';
import { quantityTypeToIfcType } from './step-serialization.js';
import { acceptedQuantityEdit } from './quantity-values.js';
import { setRecordId } from './step-overlay-property-base.js';
import { editsInSets } from './step-unit-reference.js';

/** One member of a regenerated set: a source record that stays (`id`), a row to write, or a record with the row that stands in when it is not written. */
export interface QuantitySetMember { readonly id?: number; readonly row?: Quantity }

/** The session's edit of a member of one set, not of another set of its name. */
export type QuantityEdits = (name: string) => ReturnType<ReturnType<typeof editsInSets>>;

type NewQuantitySet = ExportPass['newQuantitySets'][number];

interface SourceSet { readonly setId: number; readonly relIds: number[]; readonly name: string; readonly globalIds: ReadonlySet<string>; readonly deleted: boolean; readonly empty: boolean }

/** The quantity sets the element reaches, one entry per record. */
function sourceSetsOf(ctx: PropertySetContext, entityId: number, rels: readonly { relId: number; psetId: number }[], sets: readonly QuantitySet[]): SourceSet[] {
  const found = new Map<number, SourceSet>();
  const names = new Set(rels.map(({ psetId }) => getElementQuantityName(ctx, psetId)));
  for (const { relId, psetId } of rels) {
    const known = found.get(psetId);
    if (known) { known.relIds.push(relId); continue; }
    const name = getElementQuantityName(ctx, psetId);
    const recordDeleted = !name && ctx.mutationView?.isQuantitySetDeleted?.(entityId, '', psetId) === true;
    if (!name && !recordDeleted) continue;
    // A view of the file alone still gives a GlobalId the session has changed.
    const globalIds = new Set([entityLineText(ctx, psetId), readable(() => currentSetLine(ctx, psetId))]
      .map(line => line === null ? null : readLeadingGuid(line)).filter((guid): guid is string => guid !== null));
    const empty = hasEmptySourceMembers(ctx, psetId, 'IFCELEMENTQUANTITY')
      && (!ctx.mutationView || attributeEdit(ctx.mutationView, psetId, 5, 'Quantities') === undefined);
    found.set(psetId, { setId: psetId, relIds: [relId], name: name ?? '', globalIds, empty, deleted: recordDeleted || quantitySetDeleted(ctx, entityId, psetId, name, sets, names, empty) });
  }
  return [...found.values()];
}

function readable<T>(read: () => T | null): T | null {
  try {
    return read();
  } catch {
    // swallow-ok: a record with an edit that cannot be written is refused where it is written, and has nothing to keep here (#12585)
    return null;
  }
}

/** Ties each set to its source: by GlobalId, and by name where that leaves one set and one source of the name. */
function pairSources(qsets: readonly QuantitySet[], sources: readonly SourceSet[]): Map<QuantitySet, SourceSet> {
  const pairs = new Map<QuantitySet, SourceSet>();
  const free = new Set(sources);
  for (const qset of qsets) {
    if (!qset.globalId) continue;
    const matches = [...free].filter(source => source.name === qset.name && source.globalIds.has(qset.globalId!));
    if (matches.length !== 1 || qsets.filter(other => other.name === qset.name && other.globalId === qset.globalId).length !== 1) continue;
    pairs.set(qset, matches[0]);
    free.delete(matches[0]);
  }
  for (const qset of qsets) {
    if (pairs.has(qset)) continue;
    const matches = [...free].filter(source => source.name === qset.name);
    if (matches.length === 1 && qsets.filter(other => !pairs.has(other) && other.name === qset.name).length === 1) pairs.set(qset, matches[0]);
  }
  return pairs;
}

/** The members of `qset` as its source set `setId` has them, with the session's changes. `changed` is false when there are none. */
function membersOf(pass: ExportPass, ctx: PropertySetContext, qset: QuantitySet, setId: number, editOf: QuantityEdits): { members: QuantitySetMember[]; changed: boolean } {
  const rows = new Map<string, Quantity[]>();
  for (const row of qset.quantities) {
    const same = rows.get(row.name);
    if (same) same.push(row);
    else rows.set(row.name, [row]);
  }
  const members: QuantitySetMember[] = [];
  let changed = false;
  const ids = getPropertyIdsInSet(ctx, setId), inFileSet = new Set(membersInFile(ctx, setId));
  const names = new Set(ids.map(id => nameOf(quantityRecord(id, () => currentSetLine(ctx, id)))));
  for (const id of ids) {
    const record = quantityRecord(id, () => currentSetLine(ctx, id));
    const name = nameOf(record);
    if (!record || !name) {
      members.push({ id });
      continue;
    }
    // A view of the file alone also has the old name and value of a member whose record the session edited.
    const inFile = quantityRecord(id, () => entityLineText(ctx, id));
    // It has no row for a member the session put into the set; one of that name is about a member taken out.
    const added = !inFileSet.has(id) && !editOf(name);
    const own = added && rows.get(name)?.[0]?.value !== valueOf(record) ? undefined : rows.get(name)?.shift();
    // The row under its old name is this member's too, unless another one has that name now.
    const stale = added || (own && names.has(nameOf(inFile))) ? undefined : rows.get(nameOf(inFile))?.shift();
    const row = own ?? stale;
    // The session deleted the record itself, which such a view does not know.
    if (pass.effective.isDeleted(id)) { changed = true; continue; }
    // A deleted unit record cannot stay referenced on a reused quantity (#14672).
    const unitDeleted = typeof record.attributes[2] === 'number' && pass.effective.isDeleted(record.attributes[2]);
    if (!row) {
      // A value the reader cannot use never gets a row, and is still the file's. Any other one is gone from the set.
      if (editOf(name)?.operation === 'DELETE' || (!added && valueOf(record) !== undefined)) changed = true;
      else members.push({ id });
    } else if (!unitDeleted && (editOf(row.name) ? saysTheSame(record, row) : row.value === valueOf(record) || row.value === valueOf(inFile))) {
      members.push({ id, row });
    } else {
      members.push({ row });
      changed = true;
    }
  }
  // It also still has the rows of members the session took out of the set.
  for (const id of inFileSet) {
    const name = ids.includes(id) ? '' : nameOf(quantityRecord(id, () => entityLineText(ctx, id)));
    if (name && !editOf(name)) rows.get(name)?.shift();
  }
  for (const row of [...rows.values()].flat()) {
    members.push({ row });
    changed = true;
  }
  return { members, changed };
}

/** The members of the set as the file lists them. */
function membersInFile(ctx: PropertySetContext, setId: number): number[] {
  const line = entityLineText(ctx, setId);
  const members = line === null ? null : decodeNativeSetLine(line, setId).attributes[5];
  return Array.isArray(members) ? members.filter((member): member is number => typeof member === 'number') : [];
}

/** The quantity `line` holds; `null` for a complex one, whose parts no row can say. */
function quantityRecord(id: number, line: () => string | null): IfcEntity | null {
  const record = readable(() => {
    const text = line();
    return text === null ? null : decodeNativeSetLine(text, id);
  });
  return record?.type.toUpperCase() === 'IFCPHYSICALCOMPLEXQUANTITY' ? null : record;
}

function nameOf(record: IfcEntity | null): string {
  const name = record?.attributes[0];
  return typeof name === 'string' ? name : '';
}

/** The number a reader gives for the record: 0 where there is none, `undefined` for one it cannot use. */
function valueOf(record: IfcEntity | null): number | undefined {
  const value = record?.attributes[3];
  if (!record || isUnrepresentableNumericValue(value)) return undefined;
  return typeof value === 'number' ? value : 0;
}

/** Whether `row` is what `record` says. Requires an actual numeric value so editing `$` to `0` writes `0.`. */
function saysTheSame(record: IfcEntity, row: Quantity): boolean {
  return record.type.toUpperCase() === quantityTypeToIfcType(row.type)
    && typeof record.attributes[3] === 'number' && valueOf(record) === row.value
    && (row.unit === undefined || row.unit === row.explicitUnit)
    && (record.attributes[2] == null || row.explicitUnit !== undefined || row.explicitUnitUnresolved === true);
}

/**
 * Collects what is written for the edited quantity sets `qsets` of an element,
 * and takes the element off every source set that is replaced or deleted.
 * `sets` are all quantity sets the session gives the element.
 */
export function collectElementQuantitySets(
  pass: ExportPass, ctx: PropertySetContext, entityId: number, qsets: readonly QuantitySet[], sets: readonly QuantitySet[],
  rels: readonly { relId: number; psetId: number }[], detachments: SharedSetDetachments,
): void {
  const sources = sourceSetsOf(ctx, entityId, rels, sets);
  const pairs = pairSources(qsets, sources);
  const written = pass.willBeEmitted(entityId);
  // Claims are by object identity. A refused quantity can give the accepted
  // siblings a new set object, so claim them on the rows being written.
  const editIn = editsInSets(ctx.mutationView, entityId, qsets);
  const textOf = (source: SourceSet) => sourceSetText(ctx, source.setId, true, !written);
  // Withheld without a replacement only when the session deleted the set: an undone edit still names it (#2487).
  const replaced = new Set(sources.filter(source => source.deleted));
  const added: Array<{ entry: NewQuantitySet; source: SourceSet }> = [];
  const sandwiched = (source: SourceSet) => {
    const pos = sources.indexOf(source);
    return source.relIds.some(relId =>
      sources.some((ed, j) => j < pos && ed.name === source.name && replaced.has(ed) && !ed.deleted && ed.relIds[0] === relId
        && sources.some((ear, k) => k < j && ear.name === source.name && !replaced.has(ear) && ear.relIds.includes(relId))));
  };
  for (const qset of qsets) {
    const source = pairs.get(qset);
    const sameName = sources.filter(({ name }) => name === qset.name);
    const sourceText = new Map<string, SourceSetText>();
    const entry: NewQuantitySet = { entityId, qsets: [qset], replaces: new Map(source ? [[qset.name, source]] : []), sourceText };
    if (source) {
      if (source.empty && !source.deleted && qset.quantities.length === 0) continue;
      // A view of the file alone records an edit under the set's old name (#14842).
      const oldName = setNameOfLine(entityLineText(ctx, source.setId), 'IFCELEMENTQUANTITY') ?? qset.name;
      const editOf: QuantityEdits = name => acceptedQuantityEdit(editIn(qset, name)
        ?? (oldName === qset.name ? undefined : ctx.mutationView?.getQuantityMutation?.(entityId, oldName, name)), qset.quantities.find(row => row.name === name));
      // A set created anew under the name of a deleted one owes the old one no member.
      const plan = source.deleted ? undefined
        : written ? membersOf(pass, ctx, qset, source.setId, editOf) : readable(() => membersOf(pass, ctx, qset, source.setId, editOf)) ?? undefined;
      // The edit was about the other set of this name — unless an earlier edited sibling on the same multi-set
      // relation already has a surviving earlier same-name sibling there, so keeping this one on that relation
      // would place it ahead of the edited middle set (#15056). In that Z,A,B edge case B is emitted as a copy
      // (so deltaOnly carries it and a shared relation mints a fresh GlobalId for the detached host).
      if (plan && !plan.changed && sameName.length > 1 && !source.deleted && !sandwiched(source)) continue;
      const text = textOf(source);
      if (text) sourceText.set(qset.name, text);
      replaced.add(source);
      const next: NewQuantitySet = { ...entry, members: plan?.members, editOf: source.deleted ? undefined : editOf };
      pass.newQuantitySets.push(next);
      added.push({ entry: next, source });
      continue;
    }
    // Nothing says which source this one replaces. They all go, and only a text they share stays.
    const unpaired = sameName.filter(candidate => ![...pairs.values()].includes(candidate));
    if (qset.quantities.length === 0 && unpaired.every(candidate => candidate.empty)) continue;
    const replaces = unpaired.filter(candidate => !candidate.empty || !sameName.some(peer => !peer.empty));
    const [first, ...others] = replaces.map(textOf);
    if (first && others.every(text => sameSourceText(first, text))) sourceText.set(qset.name, first);
    for (const candidate of replaces) replaced.add(candidate);
    pass.newQuantitySets.push(entry);
  }
  // A source-empty set has no projected quantity rows. Copy it here when it
  // follows an edited sibling on the same relationship, preserving the file's empty aggregate.
  for (const [pos, source] of sources.entries()) {
    if (!source.empty || replaced.has(source) || !sandwiched(source)) continue;
    const text = textOf(source);
    const entry: NewQuantitySet = {
      entityId, qsets: [{ name: source.name, quantities: [] }],
      replaces: new Map([[source.name, source]]), sourceText: text ? new Map([[source.name, text]]) : undefined,
      preserveEmptySource: true,
    };
    const later = added.find(({ source: next }) => sources.indexOf(next) > pos);
    if (later) pass.newQuantitySets.splice(pass.newQuantitySets.indexOf(later.entry), 0, entry);
    else pass.newQuantitySets.push(entry);
    added.push({ entry, source });
    replaced.add(source);
  }
  // Preserve relationship order when an untouched same-name sibling stays later in the file (#15056).
  for (const { entry, source } of added) {
    if (source.deleted || source.relIds.length === 0) continue;
    const pos = sources.indexOf(source);
    const later = sources.filter((other, i) => i > pos && other.name === source.name && !replaced.has(other));
    if (later.length === 0) continue;
    const anchorRelId = source.relIds[0];
    entry.anchorRelId = anchorRelId;
    entry.anchorBefore = later.some(other => other.relIds.includes(anchorRelId));
    pass.anchoredQuantityRels.positions.set(anchorRelId, { before: -1, after: -1 });
  }
  for (const { setId, relIds } of sources.filter(source => replaced.has(source))) {
    // Copy on write, as for property sets (#5794).
    for (const relId of relIds) detachments.detach(relId, setId, entityId);
    pass.modifications.recordWithheld(entityId, 'quantity-set');
  }
}

/** Keeps the source members that regenerated sets name: `settle` withholds a replaced set with all of its members. */
export function retainQuantityMembers(pass: ExportPass): void {
  for (const { entityId, members } of pass.newQuantitySets) {
    for (const { id } of members ?? []) if (id !== undefined) retainReusedMember(pass, entityId, id);
  }
}

/**
 * Move replacement quantity relations that must precede a surviving same-name
 * sibling back to their original source relationship position, returning the
 * updated counted index ranges for `finishStepConversion`.
 */
export function placeAnchoredQuantityRelations(
  pass: Pick<ExportPass, 'entities' | 'anchoredQuantityRels'>,
  generatedSetsStart: number,
  generatedSetsEnd: number,
): Array<readonly [number, number]> {
  const { positions, pending } = pass.anchoredQuantityRels;
  const movable = pending.filter(({ anchorRelId }) => (positions.get(anchorRelId)?.before ?? -1) >= 0);
  if (movable.length === 0) return [[generatedSetsStart, generatedSetsEnd]];
  const movedIndices = new Set(movable.map(({ index }) => index));
  const insertAt = new Map<number, string[]>();
  for (const { anchorRelId, index, before } of movable) {
    const line = pass.entities[index];
    const slot = positions.get(anchorRelId);
    if (line === undefined || slot === undefined) continue;
    const pos = before ? slot.before : slot.after;
    const bucket = insertAt.get(pos);
    if (bucket) bucket.push(line);
    else insertAt.set(pos, [line]);
  }
  const rebuilt: string[] = [];
  const ranges: Array<readonly [number, number]> = [];
  let genStart = -1;
  for (let i = 0; i <= pass.entities.length; i++) {
    const lines = insertAt.get(i);
    if (lines) {
      ranges.push([rebuilt.length, rebuilt.length + lines.length]);
      for (const line of lines) rebuilt.push(line);
    }
    if (i === generatedSetsStart) genStart = rebuilt.length;
    if (i < pass.entities.length && !movedIndices.has(i)) rebuilt.push(pass.entities[i]);
  }
  ranges.push([genStart, rebuilt.length]);
  for (let i = 0; i < rebuilt.length; i++) pass.entities[i] = rebuilt[i];
  pass.entities.length = rebuilt.length;
  return ranges;
}

/** Pair STEP quantity rows with their native member record ids so a refused negative edit on a renamed member restores that record (#14820). */
export function linkStepQuantityMemberIds(
  pass: ExportPass, ctx: PropertySetContext, sets: readonly QuantitySet[], source: readonly QuantitySet[],
): Map<Quantity, number> {
  const ids = new Map<Quantity, number>();
  const sourceSetIdByGuid = new Map<string, number>();
  const groupRows = (quantities: readonly Quantity[]) => {
    const byName = new Map<string, Quantity[]>();
    for (const q of quantities) {
      const rows = byName.get(q.name);
      if (rows) rows.push(q);
      else byName.set(q.name, [q]);
    }
    return byName;
  };
  for (const set of source) {
    const setId = setRecordId(set);
    if (setId === undefined) continue;
    if (set.globalId && !sourceSetIdByGuid.has(set.globalId)) sourceSetIdByGuid.set(set.globalId, setId);
    const byName = groupRows(set.quantities);
    for (const memberId of membersInFile(ctx, setId)) {
      const rec = quantityRecord(memberId, () => entityLineText(ctx, memberId));
      const name = nameOf(rec);
      if (!rec || !name || valueOf(rec) === undefined) continue;
      const row = byName.get(name)?.shift();
      if (row) ids.set(row, memberId);
    }
  }
  for (const set of sets) {
    const setId = setRecordId(set) ?? (set.globalId ? sourceSetIdByGuid.get(set.globalId) : undefined);
    if (setId === undefined) continue;
    const liveIds = readable(() => getPropertyIdsInSet(ctx, setId));
    if (!liveIds) continue;
    const byName = groupRows(set.quantities);
    const liveMembers: Array<{ id: number; current: string; file: string }> = [];
    const currentNames = new Set<string>();
    for (const memberId of liveIds) {
      if (pass.effective.isDeleted(memberId)) continue;
      const curRec = quantityRecord(memberId, () => currentSetLine(ctx, memberId));
      const fileRec = quantityRecord(memberId, () => entityLineText(ctx, memberId));
      const current = valueOf(curRec) === undefined ? '' : nameOf(curRec);
      const file = valueOf(fileRec) === undefined ? '' : nameOf(fileRec);
      if (current) currentNames.add(current);
      if (current || file) liveMembers.push({ id: memberId, current, file });
    }
    const matched = new Set<number>();
    for (const { id, current } of liveMembers) {
      if (!current) continue;
      const row = byName.get(current)?.shift();
      if (row) { ids.set(row, id); matched.add(id); }
    }
    for (const { id, file } of liveMembers) {
      if (matched.has(id) || !file || currentNames.has(file)) continue;
      const row = byName.get(file)?.shift();
      if (row) ids.set(row, id);
    }
  }
  return ids;
}
