/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A filled property set deleted by name and attached again later in the
 * journal (#15365). The record stays as the file has it. When the session also
 * wrote a set of that name, one copy holds both. Twin of
 * `rust/export/src/step_log/reattach.rs`.
 */

import { renameHiddenIds, type MutablePropertyView } from '@ifc-lite/mutations';
import type { PropertySet } from '@ifc-lite/data';
import { type ComplexPropertyBudget, extractPsetMemberRows } from '@ifc-lite/parser';
import { asMetadataReadView, copySetIdentity } from './step-overlay-property-base.js';
import { liveSetMembers, type LiveMembers, type UnwritableMember } from './step-pset-live-members.js';
import type { SourceMember } from './step-pset-copy-on-write.js';
import { reusedMember } from './step-renamed-members.js';
import { getPropertyIdsInSet, type PropertySetContext } from './step-property-set-readers.js';

export type SetOffer = [name: string, setId: number, relId?: number];

export interface ReattachedSet {
  /** The session's set with the members it did not write, in file order, ahead of its own. */
  readonly set: PropertySet;
  /** The source member each of those rows keeps. */
  readonly members: Map<string, Array<SourceMember | null>>;
  readonly unwritable: ReadonlyMap<string, readonly UnwritableMember[]>;
}

/**
 * Whether renames moved every member of the reattached set `setId` to other
 * sets, as a room split does with a record that two sets share (#14891). Then
 * nothing of it is left to keep. A deletion by name clears these marks, so
 * they are always newer than it.
 */
export function isVacatedByRenames(ctx: PropertySetContext, view: MutablePropertyView, entityId: number, name: string, setId: number): boolean {
  const moved = renameHiddenIds(view.getPropertyMutationsForSet?.(entityId, name) ?? [], name)?.removed;
  if (!moved) return false;
  const members = getPropertyIdsInSet(ctx, setId).filter(id => view.isDeleted?.(id) !== true);
  return members.length > 0 && members.every(id => moved.has(id));
}

/** The members of the reattached sets that stay: a property renamed before the
 * deletion still takes its source record from there. */
export function reattachedMembers(
  ctx: PropertySetContext, view: MutablePropertyView, entityId: number, offers: readonly SetOffer[], budget: ComplexPropertyBudget,
): { readonly members: LiveMembers; readonly unwritable: ReadonlyMap<string, readonly UnwritableMember[]> } {
  // An empty row per name lets a set with edited members be read as well.
  const rows = [...new Set(offers.map(([name]) => name))].map((name): PropertySet => ({ name, globalId: '', properties: [] }));
  const { live, conflictLive, unwritable } = liveSetMembers(ctx, view, entityId, offers, rows, budget, true);
  return { members: new Map([...live, ...conflictLive]), unwritable };
}

/** The session's set `written` of `offer`'s name, joined with the reattached source set. */
export function mergeReattachedSet(
  ctx: PropertySetContext, view: MutablePropertyView, entityId: number,
  offer: SetOffer, written: PropertySet, budget: ComplexPropertyBudget,
): ReattachedSet | undefined {
  const extractor = ctx.entityExtractor;
  if (!extractor) return undefined;
  const [name, setId] = offer;
  const { live, unwritable } = liveSetMembers(ctx, view, entityId, [offer], [], budget);
  const ownNames = new Set(written.properties.map(property => property.name));
  // Any removal mark comes from the earlier deletion. The later write brought the members back.
  const kept = (live.get(name) ?? []).filter(member => !ownNames.has(member.name));
  const rows = extractPsetMemberRows(ctx.dataStore, extractor, setId, kept.map(member => member.record), asMetadataReadView(view), budget);
  const members = new Map<string, Array<SourceMember | null>>();
  for (const member of kept) {
    const entry = member.reusable === false ? null : reusedMember(view, member, member.name);
    const list = members.get(member.name);
    if (list) list.push(entry);
    else members.set(member.name, [entry]);
  }
  return { set: copySetIdentity(written, { ...written, properties: [...rows, ...written.properties] }), members, unwritable };
}
