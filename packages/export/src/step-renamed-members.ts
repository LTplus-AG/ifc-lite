/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { RoundedSlots } from './rounded-records.js';
import type { ExportWarningDetail } from './export-warning-details.js';
import type { SourceMember } from './step-pset-copy-on-write.js';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { LiveMember, LiveMembers } from './step-pset-live-members.js';
import type { PropertySetContext } from './step-property-set-readers.js';
import { readStepSlots } from './step-argument-parser.js';
import type { DetachedRenameSources } from './step-detached-rename-sources.js';
import { currentSetRecord } from './step-native-set-record.js';
import { escapeStepString } from './step-serialization.js';

/**
 * Destination set name for member/metadata reuse and unwritable validation:
 * a set's deleted state blocks reuse only when the set maps to itself (delete
 * then recreate under the same name), never when it is a whole-set rename
 * source (including a round-trip rename P -> R -> P whose set carries
 * `renamedFrom === name`), and never when a surviving source record carries
 * the deleted name (e.g. a sibling set renamed to a deleted set's name).
 */
export function memberReuseDestination(
  view: MutablePropertyView,
  entityId: number,
  destination: (name: string) => string | undefined,
  sets?: ReadonlyArray<{ readonly name: string; readonly renamedFrom?: string }>,
  sourceSetIds?: ReadonlyMap<string, number | undefined>,
): (name: string, sourceId?: number) => string | undefined {
  const selfRenamed = new Set<string>();
  for (const set of sets ?? []) {
    if (set.renamedFrom === set.name) selfRenamed.add(set.name);
  }
  return (name, sourceId) => {
    const target = destination(name);
    const id = sourceId ?? sourceSetIds?.get(name);
    return target === name && !selfRenamed.has(name) && view.isPropertySetDeleted?.(entityId, name, id) === true
      ? undefined
      : target;
  };
}

/** Resolve native members by id. Extractors without ids retain path-based lookup.
 * The effective overlay decides which origins still apply after later value edits. */
export function collectRenameSources(
  view: MutablePropertyView, entityId: number, sets: ReturnType<MutablePropertyView['getForEntity']>, live: LiveMembers,
  conflictLive?: LiveMembers, reattached?: LiveMembers, detached?: DetachedRenameSources,
  sourceSetIds?: ReadonlyMap<string, number | undefined>,
) {
  const renamedSets = new Map<string, string>();
  for (const set of sets) {
    if (set.renamedFrom && !detached?.reusedNames.has(set.renamedFrom)) renamedSets.set(set.renamedFrom, set.name);
  }
  // A deleted set that is recreated or receives a moved member keeps its source
  // GlobalId and Description; a whole-set rename destination takes identity from
  // the rename source instead.
  const destinations = new Set(renamedSets.values());
  // Its earlier name is one of a set attached later, which keeps its own identity (#15377).
  for (const set of sets) if (set.renamedFrom && detached?.reusedNames.has(set.renamedFrom)) destinations.add(set.name);
  const destination = (name: string) => renamedSets.get(name) ?? (destinations.has(name) ? undefined : name);
  const memberDestination = memberReuseDestination(view, entityId, destination, sets, sourceSetIds);
  const moved = new Map<number, string>();
  const reused = new Map<string, Map<string, Array<SourceMember | null>>>();
  const metadata = new Map<string, LiveMember[]>();
  const indexed = new Map<string, Map<string | number, LiveMember | null>>();
  let unrecoverable: Error | undefined;
  for (const set of sets) {
    const edits = new Map<string, LiveMember>();
    const renamedProps = new Set<string>();
    for (const prop of set.properties) {
      const origin = view.getPropertyMutation?.(entityId, set.name, prop.name)?.renamedFrom;
      if (!origin) continue;
      renamedProps.add(prop.name);
      let byIdentity = indexed.get(origin.psetName);
      if (!byIdentity) {
        // Use the same name the extractor supplied to the rename operation.
        byIdentity = new Map();
        const members = live.get(origin.psetName);
        if (members) {
          for (const member of members) {
            byIdentity.set(member.id, member);
            byIdentity.set(member.sourceName ?? member.name, member);
          }
        }
        // Members of namesakes, and of a set that was deleted and attached again (#15365).
        for (const member of [...(members ? [] : conflictLive?.get(origin.psetName) ?? []), ...(reattached?.get(origin.psetName) ?? [])]) {
          byIdentity.set(member.id, member);
          const nameKey = member.sourceName ?? member.name;
          if (!byIdentity.has(nameKey)) {
            byIdentity.set(nameKey, member);
          } else if (byIdentity.get(nameKey)?.id !== member.id) {
            byIdentity.set(nameKey, null);
          }
        }
        indexed.set(origin.psetName, byIdentity);
      }
      const source = byIdentity.get(origin.sourceId ?? origin.property.name)
        ?? (origin.sourceId === undefined ? undefined : detached?.member(origin.sourceId, origin.property.name, origin.psetName));
      if (!source) {
        // Deleted or aliased live scalar members can still use their recorded value.
        // A detached set must prove membership before a recorded id can be reused.
        if (prop.structure || (origin.sourceId !== undefined && detached?.detachedNames.has(origin.psetName))) {
          unrecoverable ??= new Error(`Cannot recover source record for "${set.name}.${prop.name}"`);
        }
        continue;
      }
      moved.set(source.id, set.name);
      if (origin.edited) {
        // Read Unit and EnumerationReference on the source record, but look
        // up the effective value edit under the destination path.
        edits.set(prop.name, { ...source, name: prop.name, removed: undefined });
        continue;
      }
      let members = reused.get(set.name);
      if (!members) reused.set(set.name, members = new Map());
      members.set(prop.name, [reusedMember(view, source, source.name)]);
    }
    if (renamedProps.size) {
      const sourceName = set.renamedFrom ?? set.name;
      const base = metadata.get(set.name) ?? (memberDestination(sourceName) === set.name ? live.get(sourceName) ?? [] : []);
      metadata.set(set.name, [...base.filter(m => !renamedProps.has(m.name)), ...edits.values()]);
    }
  }
  return { destination, memberDestination, renamedDestinations: destinations, moved, reused, metadata, unrecoverable };
}

const UNIT_SLOTS: Readonly<Record<string, readonly number[]>> = {
  IFCPROPERTYSINGLEVALUE: [3], IFCPROPERTYLISTVALUE: [3], IFCPROPERTYBOUNDEDVALUE: [4], IFCPROPERTYTABLEVALUE: [5, 6],
};

/** The slots of a property record that name a unit the session deleted; it is copied without them (#14672). */
function deletedUnitSlots(view: MutablePropertyView | null, type: string, slots: readonly unknown[]): number[] {
  return (UNIT_SLOTS[type.toUpperCase()] ?? []).filter((slot) => {
    const id = Number(String(slots[slot]).trim().replace('#', ''));
    return id > 0 && view?.isDeleted?.(id) === true;
  });
}

/** `member` as a regenerated set reuses it under `name`. */
export function reusedMember(view: MutablePropertyView, { id, record }: LiveMember, name: string): SourceMember {
  return { id, name, losesUnit: deletedUnitSlots(view, record.type, record.attributes).length > 0 };
}

/** A copied member record, with the values that were rounded in it and the messages about edits it refused. */
export interface MemberCopy { id: number; line: string; type: string; rounded?: RoundedSlots; refused: ExportWarningDetail[]; lostUnits: string[] }

/** Preserve the effective IFC subtype, Specification, typed value, references and units verbatim, but not a deleted unit. */
export function renamedMemberLine(ctx: PropertySetContext, source: number, id: number, name: string): MemberCopy {
  const refused: ExportWarningDetail[] = [];
  const current = currentSetRecord(ctx, source, refused);
  const record = current && readStepSlots(current.text);
  if (!current || !record || !record.slots.length) throw new Error(`Cannot rename unreadable property #${source}`);
  const slots = [`'${escapeStepString(name)}'`, ...record.slots.slice(1)];
  const lostUnits = deletedUnitSlots(ctx.mutationView, record.type, slots).map((slot) => slots.splice(slot, 1, '$')[0]);
  return { id, line: `#${id}=${record.type}(${slots.join(',')});`, type: record.type, rounded: current.rounded, refused, lostUnits };
}
