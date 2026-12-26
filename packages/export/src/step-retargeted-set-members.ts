/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Property, PropertySet } from '@ifc-lite/data';
import { extractPsetMemberRows, type ComplexPropertyBudget } from '@ifc-lite/parser';
import type { PostDeletePropertyEdits } from './step-empty-source-psets.js';
import { asMetadataReadView } from './step-overlay-property-base.js';
import type { SourceMember } from './step-pset-copy-on-write.js';
import type { LiveMembers } from './step-pset-live-members.js';
import type { PropertySetContext } from './step-property-set-readers.js';

/** A delete cannot remove members of a different source set attached later. */
export function retainRetargetedSetMembers<T extends PropertySet>(
  ctx: PropertySetContext,
  sets: T[],
  retargeted: ReadonlyArray<readonly [name: string, setId: number, relId?: number]>,
  live: LiveMembers,
  edits: ReadonlyMap<string, PostDeletePropertyEdits> | undefined,
  complexBudget: ComplexPropertyBudget,
): Map<string, Map<string, SourceMember[]>> {
  const atoms = new Map<string, Map<string, SourceMember[]>>();
  const extractor = ctx.entityExtractor;
  if (!extractor || retargeted.length === 0) return atoms;
  const ids = new Map(retargeted.map(([name, id]) => [name, id]));
  const view = asMetadataReadView(ctx.mutationView);
  for (const [index, set] of sets.entries()) {
    const id = ids.get(set.name);
    const members = live.get(set.name);
    // Live member collection supplies rows only when the offers name one source definition.
    if (id === undefined || !members?.length) continue;
    const changed = new Set(set.properties.map(property => property.name));
    const removed = edits?.get(set.name)?.removed;
    const kept = members.filter(member => !changed.has(member.name) && !removed?.has(member.name));
    if (!kept.length) continue;
    const rows = extractPsetMemberRows(ctx.dataStore, extractor, id, kept.map(member => member.record), view, complexBudget);
    sets[index] = { ...set, properties: [...rows as Property[], ...set.properties] };
    const byName = new Map<string, SourceMember[]>();
    for (const member of kept) {
      const existing = byName.get(member.name);
      const atom = { id: member.id, name: member.name };
      if (existing) existing.push(atom);
      else byName.set(member.name, [atom]);
    }
    atoms.set(set.name, byName);
  }
  return atoms;
}
