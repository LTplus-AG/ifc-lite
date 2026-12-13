/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { SourceMember } from './step-pset-copy-on-write.js';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { LiveMember, LiveMembers } from './step-pset-live-members.js';
import type { PropertySetContext } from './step-property-set-readers.js';
import { readStepSlots } from './step-argument-parser.js';
import { currentSetLine } from './step-native-set-record.js';
import { escapeStepString } from './step-serialization.js';

/** Resolve original records by name only for owners with a rename in their journal.
 * The effective overlay decides which origins still apply after later value edits. */
export function collectRenameSources(
  view: MutablePropertyView, entityId: number, sets: ReturnType<MutablePropertyView['getForEntity']>, live: LiveMembers,
) {
  const renamedSets = new Map<string, string>();
  const moved = new Map<number, string>();
  const reused = new Map<string, Map<string, Array<SourceMember | null>>>();
  const metadata = new Map<string, LiveMember[]>();
  const indexed = new Map<string, Map<string, LiveMember>>();
  for (const set of sets) {
    if (set.renamedFrom) renamedSets.set(set.renamedFrom, set.name);
    const edits = new Map<string, LiveMember>();
    for (const prop of set.properties) {
      const origin = view.getPropertyMutation(entityId, set.name, prop.name)?.renamedFrom;
      if (!origin) continue;
      let byName = indexed.get(origin.psetName);
      if (!byName) {
        // Metadata-aware extractors see the native Name edit. File-only
        // extractors still report the old name. Prefer a current match.
        const members = live.get(origin.psetName) ?? [];
        byName = new Map(members.map(member => [member.name, member]));
        for (const member of members) {
          if (member.sourceName && !byName.has(member.sourceName)) byName.set(member.sourceName, member);
        }
        indexed.set(origin.psetName, byName);
      }
      const source = byName.get(origin.property.name);
      if (!source) {
        if (prop.structure) throw new Error(`Cannot recover source record for "${set.name}.${prop.name}"`);
        continue;
      }
      moved.set(source.id, set.name);
      if (origin.edited) {
        // Read Unit and EnumerationReference on the source record, but look
        // up the effective value edit under the destination path.
        edits.set(prop.name, { ...source, name: prop.name });
        continue;
      }
      let members = reused.get(set.name);
      if (!members) reused.set(set.name, members = new Map());
      members.set(prop.name, [{ id: source.id, name: source.name }]);
    }
    if (edits.size) {
      const original = live.get(set.renamedFrom ?? set.name) ?? [];
      metadata.set(set.name, [...original.filter(m => !edits.has(m.name)), ...edits.values()]);
    }
  }
  // A native namesake deleted before A → B still needs detaching, but it
  // cannot supply B's identity, description, members or validation errors.
  const destinations = new Set(renamedSets.values());
  const destination = (name: string) => renamedSets.get(name) ?? (destinations.has(name) ? undefined : name);
  return { destination, moved, reused, metadata };
}

/** Preserve the effective IFC subtype, Specification, typed value, references and units verbatim. */
export function renamedMemberLine(ctx: PropertySetContext, source: number, id: number, name: string): string {
  const line = currentSetLine(ctx, source);
  const record = line && readStepSlots(line);
  if (!record || !record.slots.length) throw new Error(`Cannot rename unreadable property #${source}`);
  const slots = [`'${escapeStepString(name)}'`, ...record.slots.slice(1)];
  return `#${id}=${record.type}(${slots.join(',')});`;
}
