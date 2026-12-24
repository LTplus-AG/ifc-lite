/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Keeps a whole-set deletion with the sets it was about (#15076).
 *
 * The overlay keeps such a deletion by element and set name, and compares it
 * with the name a set has now. A rename would therefore bring the deleted set
 * back, or drag another set into the deletion. So before a set gets another
 * name, the deletions by its old and its new name are turned into detachments
 * of the records they hide, which follow a record whatever it is called.
 */

import { listSetRecords } from '@ifc-lite/data';
import { detachKey, isReadOnly, type DetachedSet, type DetachedSets } from './detached-sets.js';
import type { JournalScope } from './settled-journal.js';
import { attributeKey, type AttributeMutation, type IfcAttributeValue, type PropertyMutation, type QuantityMutation, type SetOverlaySnapshot } from './types.js';

type Kind = SetOverlaySnapshot['kind'];
type SourceSet = { name: string; globalId?: string; predefined?: boolean; expressId?: number };

export interface RenamedDeletionContext {
  deletedPsets: Set<string>;
  deletedQsets: Set<string>;
  detachedSets: DetachedSets;
  propertyTargets: ReadonlyMap<string, readonly [string, string]>;
  propertyMutations: ReadonlyMap<string, PropertyMutation>;
  propertyKeysByEntity: ReadonlyMap<number, ReadonlySet<string>>;
  quantityTargets: ReadonlyMap<string, readonly [string, string]>;
  quantityMutations: ReadonlyMap<string, QuantityMutation>;
  quantityKeysByEntity: ReadonlyMap<number, ReadonlySet<string>>;
  attributeMutations: ReadonlyMap<string, AttributeMutation>;
  positionalAttrMutations: ReadonlyMap<number, ReadonlyMap<number, IfcAttributeValue>>;
  sourcePropertySets(id: number): SourceSet[];
  sourceQuantitySets(id: number): SourceSet[];
  deletePropertyMutation(entityId: number, key: string): void;
  deleteQuantityMutation(entityId: number, key: string): void;
  markOverlayChanged(entityId: number, shapeless: Kind): void;
}

/** Which elements with a deletion have a set record. Read again after an edit that is not a mere name or description,
 * so that many renames do not read the sets of every such element each time. */
interface DeletionOwners { shape: number; edits: number; read: Set<number>; byRecord: Map<number, Set<number>> }

const known = new WeakMap<object, DeletionOwners>();

const entityOf = (key: string): number => Number(key.slice(0, key.indexOf(':')));

/** The set records of an element under the names they have now, also when the extractor reads the file alone,
 * and also those it has no value to show for. */
const setsOf = (ctx: RenamedDeletionContext, kind: Kind, id: number): SourceSet[] =>
  listSetRecords<SourceSet[]>(() => kind === 'property' ? ctx.sourcePropertySets(id) : ctx.sourceQuantitySets(id)).map(set => {
    const { globalId, predefined, expressId } = set as SourceSet; // The record id is not enumerable.
    if (expressId === undefined) return set;
    const edited = ctx.positionalAttrMutations.get(expressId)?.get(2)
      ?? ctx.attributeMutations.get(attributeKey(expressId, 'Name'))?.value;
    return typeof edited === 'string' && edited !== set.name ? { name: edited, globalId, predefined, expressId } : set;
  });

function deletionOwners(view: object, ctx: RenamedDeletionContext, [shape, edits]: readonly [number, number]): DeletionOwners {
  const last = known.get(view), kept = last?.shape === shape ? last : undefined;
  if (kept?.edits === edits) return kept;
  const owners: DeletionOwners = kept ?? { shape, edits, read: new Set(), byRecord: new Map() };
  known.set(view, owners);
  owners.edits = edits;
  for (const key of [...ctx.deletedPsets, ...ctx.deletedQsets]) {
    const id = entityOf(key);
    if (owners.read.has(id)) continue;
    owners.read.add(id);
    for (const { expressId } of [...setsOf(ctx, 'property', id), ...setsOf(ctx, 'quantity', id)]) {
      if (expressId === undefined) continue;
      const ids = owners.byRecord.get(expressId);
      if (ids) ids.add(id);
      else owners.byRecord.set(expressId, new Set([id]));
    }
  }
  return owners;
}

/** Whether a write of the attribute can give a set another name: `Name` is the third one of every set. */
export const mayRename = ([kind, name]: JournalScope): boolean => kind === 'attribute' && (name === 'Name' || name === '@2');

/** Runs `rename`, which may give another name to the record `recordId`. `revisions` count the edits of
 * `view` that can change which sets an element has, and those of its properties and quantities. */
export function renameBesideDeletions<T>(
  view: object, context: () => RenamedDeletionContext, revisions: readonly [number, number], recordId: number, rename: () => T,
): T {
  const ctx = context();
  if (!ctx.deletedPsets.size && !ctx.deletedQsets.size) return rename();
  const owners = deletionOwners(view, ctx, revisions).byRecord.get(recordId);
  if (!owners) return rename();
  const concerned = [...owners].flatMap(id => (['property', 'quantity'] as const).flatMap(kind => {
    const sets = setsOf(ctx, kind, id), renamed = sets.find(set => set.expressId === recordId);
    return renamed ? [{ id, kind, sets, before: renamed.name }] : [];
  }));
  const result = rename();
  for (const { id, kind, sets, before } of concerned) {
    const after = setsOf(ctx, kind, id).find(set => set.expressId === recordId)?.name;
    if (after === before) continue;
    for (const name of [before, after]) if (name !== undefined) followRecords(context(), id, kind, name, sets);
  }
  return result;
}

/** Turns the deletion of `name` into detachments of the `sets` that had it. */
function followRecords(ctx: RenamedDeletionContext, id: number, kind: Kind, name: string, sets: readonly SourceSet[]): void {
  const deletions = kind === 'property' ? ctx.deletedPsets : ctx.deletedQsets, key = `${id}:${name}`;
  if (!deletions.has(key)) return;
  const hidden = sets.filter(set => set.name === name && !isReadOnly(kind, set));
  // A record without a GlobalId cannot be detached, so the deletion stays with the name.
  if (hidden.some(set => !set.globalId?.trim() || set.expressId === undefined)) return;
  // A property moved out of the set with `renameProperty` finds its source record, unit and GlobalId by this name.
  if (kind === 'property' && [...ctx.propertyKeysByEntity.get(id) ?? []].some(row => ctx.propertyMutations.get(row)?.renamedFrom?.psetName === name)) return;
  deletions.delete(key);
  const rows = ctx.detachedSets.get(id) ?? new Map<string, DetachedSet>();
  for (const { globalId, expressId } of hidden) {
    const row: DetachedSet = { kind, name, globalId: globalId!, expressId };
    rows.set(detachKey(row), row);
  }
  if (rows.size) ctx.detachedSets.set(id, rows);
  // The deletion also stands on every member name, where it would hide those of the set that takes the name.
  const [keys, targets, members, forget] = kind === 'property'
    ? [ctx.propertyKeysByEntity, ctx.propertyTargets, ctx.propertyMutations, ctx.deletePropertyMutation]
    : [ctx.quantityKeysByEntity, ctx.quantityTargets, ctx.quantityMutations, ctx.deleteQuantityMutation];
  for (const member of [...keys.get(id) ?? []]) {
    const row = members.get(member);
    if (row?.operation === 'DELETE' && !('renameRemoval' in row && row.renameRemoval) && targets.get(member)?.[0] === name) forget(id, member);
  }
  ctx.markOverlayChanged(id, kind);
}
