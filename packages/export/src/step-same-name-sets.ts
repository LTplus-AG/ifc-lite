/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Regenerated property sets of one name, each kept with its own source set
 * (#15377). The collection phase looks up reused members, texts and GlobalIds
 * by set name, which says nothing once an element or a type has two sets of
 * that name. Here each of them is matched to its source set by GlobalId.
 *
 * Where the GlobalIds cannot tell the sets apart (missing, malformed or
 * repeated ones), the sets of that name are written without a source, as
 * before. Twin of `rust/export/src/step_log/cow_namesakes.rs`.
 */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { PropertySet } from '@ifc-lite/data';
import type { ExportPass } from './step-export-types.js';
import type { LiveMember } from './step-pset-live-members.js';
import { readLeadingGuid } from './merged-guid.js';
import { attributeEdit, currentSetLine } from './step-native-set-record.js';
import { editedSourceEnumerations } from './step-property-set-enumerations.js';
import { type PropertySetContext, entityLineText, getSourcePropertyIdsInSet } from './step-property-set-readers.js';
import { sourceSetText } from './step-property-set-source-text.js';
import { editedSourceMemberUnits, unmodifiedSourceMembers } from './step-pset-copy-on-write.js';
import { reusedMember } from './step-renamed-members.js';

/** One host's regenerated sets with what they reuse from their source sets. */
type RegeneratedSets = ExportPass['newPropertySets'][number];

/** `IfcPropertySet.HasProperties`: an edit of this slot changes the set's membership. */
const HAS_PROPERTIES_SLOT = 4;

/** One of several source sets of a name, and how the host reaches it. */
interface SourceInstance { readonly setId: number; readonly relIds: number[]; owned: boolean }

/** The GlobalId source set `setId` is read with now; null when it has no usable one. */
function currentGlobalId(ctx: PropertySetContext, setId: number): string | null {
  try {
    const line = currentSetLine(ctx, setId);
    return line === null ? null : readLeadingGuid(line);
  } catch {
    // swallow-ok: refuseUnwritableMembers owns the refusal of an edit that cannot be written (#12585)
    return null;
  }
}

/** The GlobalId source set `setId` had in the file; null when absent or malformed. */
function savedGlobalId(ctx: PropertySetContext, setId: number): string | null {
  const line = entityLineText(ctx, setId);
  return line === null ? null : readLeadingGuid(line);
}

/** Set name → GlobalId → source set, for every name that several distinct source sets share. */
function sourcesByGlobalId(
  ctx: PropertySetContext, view: MutablePropertyView, entityId: number,
  offers: ReadonlyArray<readonly [name: string, setId: number, relId?: number]>,
): Map<string, Map<string, SourceInstance>> {
  const byName = new Map<string, Map<number, SourceInstance>>();
  for (const [name, setId, relId] of offers) {
    let sets = byName.get(name);
    if (!sets) byName.set(name, sets = new Map());
    let source = sets.get(setId);
    if (!source) sets.set(setId, source = { setId, relIds: [], owned: false });
    if (relId === undefined) source.owned = true;
    else source.relIds.push(relId);
  }
  const found = new Map<string, Map<string, SourceInstance>>();
  for (const [name, sets] of byName) {
    // A set made anew after a deletion of the name replaces none of them.
    if (sets.size < 2 || view.isPropertySetDeleted?.(entityId, name)) continue;
    const byGlobalId = new Map<string, SourceInstance>();
    const seenSaved = new Set<string>();
    let repeatedSaved = false;
    for (const source of sets.values()) {
      const globalId = currentGlobalId(ctx, source.setId);
      if (globalId !== null) byGlobalId.set(globalId, source);
      const saved = savedGlobalId(ctx, source.setId);
      if (saved !== null) {
        if (seenSaved.has(saved)) repeatedSaved = true;
        else seenSaved.add(saved);
      }
    }
    if (!repeatedSaved && byGlobalId.size === sets.size) found.set(name, byGlobalId);
  }
  return found;
}

/**
 * The members of source set `setId`, or none when the session changed which
 * members it has or one of their records: the rows of such a set are written
 * from the values the session shows.
 */
function untouchedMembers(ctx: PropertySetContext, view: MutablePropertyView, setId: number): LiveMember[] {
  const extractor = ctx.entityExtractor;
  if (!extractor || view.getNewEntity?.(setId)
    || attributeEdit(view, setId, HAS_PROPERTIES_SLOT, 'HasProperties') !== undefined) return [];
  const members: LiveMember[] = [];
  for (const id of getSourcePropertyIdsInSet(ctx, setId)) {
    if (view.isDeleted?.(id) || view.getNewEntity?.(id) || view.getEntityTypeMutation?.(id)
      || view.getAttributeMutationsForEntity?.(id).length || view.getPositionalMutationsForEntity?.(id)?.size) return [];
    // @raw-entity-enumeration-ok point lookup: an unedited source member is its own source record
    const ref = ctx.dataStore.entityIndex.byId.get(id);
    const record = ref && ctx.isReadableSourceRef(ref) ? extractor.extractEntity(ref) : null;
    const name = record?.attributes[0];
    if (record && typeof name === 'string' && name !== '') members.push({ id, name, record });
  }
  return members;
}

/**
 * `regenerated` in parts of the same order: each set that shares its name with
 * another one and matches a source set by GlobalId is a part with only that
 * source set, and the sets between them stay together.
 *
 * `base` holds the host's sets before its property edits. An edit by name
 * reaches the first of them that has the property, so a later set keeps its own
 * property of that name as the file has it. A set the session detached may still
 * be listed in `base`; no edit reaches it, and it is not among `offers`.
 */
export function separateSameNameSets(
  ctx: PropertySetContext,
  view: MutablePropertyView,
  regenerated: RegeneratedSets,
  offers: ReadonlyArray<readonly [name: string, setId: number, relId?: number]>,
  base: readonly PropertySet[] | undefined,
  allowUnwritableText: boolean,
): RegeneratedSets[] {
  const { entityId } = regenerated;
  const sources = sourcesByGlobalId(ctx, view, entityId, offers);
  if (sources.size === 0) return [regenerated];
  const offered = new Set<unknown>(offers.map(([, setId]) => setId));
  // By record number: a session edit can change the GlobalId of an attached set. Table rows have no number.
  const baseSets = (base ?? view.getBasePropertiesForEntity?.(entityId) ?? [])
    .filter((set) => !set.predefined && (!('expressId' in set) || offered.has(set.expressId)));

  const parts: RegeneratedSets[] = [];
  let others: PropertySet[] = [];
  const endPart = () => {
    if (others.length > 0) parts.push({ ...regenerated, psets: others });
    others = [];
  };
  for (const set of regenerated.psets) {
    const { name } = set;
    const source = sources.get(name)?.get(set.globalId);
    if (!source) {
      others.push(set);
      continue;
    }
    endPart();
    const sameName = baseSets.filter((candidate) => candidate.name === name);
    const at = sameName.findIndex((candidate) => candidate.globalId === set.globalId);
    const members = at < 0 ? [] : untouchedMembers(ctx, view, source.setId);
    const claimedEarlier = new Set(sameName.slice(0, Math.max(at, 0)).flatMap((earlier) => earlier.properties.map((prop) => prop.name)));
    const own = members.filter((member) => !claimedEarlier.has(member.name));
    const reused = unmodifiedSourceMembers(view, entityId, name, own);
    for (const member of members) {
      if (!claimedEarlier.has(member.name)) continue;
      const rows = reused.get(member.name);
      const row = reusedMember(view, member, member.name);
      if (rows) rows.push(row);
      else reused.set(member.name, [row]);
    }
    const text = sourceSetText(ctx, source.setId, false, allowUnwritableText);
    parts.push({
      entityId,
      psets: [set],
      sourceMembers: new Map([[name, reused]]),
      sourceEnums: new Map([[name, editedSourceEnumerations(ctx, view, entityId, name, own)]]),
      sourceUnits: new Map([[name, editedSourceMemberUnits(view, entityId, name, own)]]),
      replaces: new Map([[name, { setId: source.setId, relIds: source.relIds }]]),
      sourceText: text ? new Map([[name, text]]) : undefined,
      relatedOnly: !source.owned,
    });
  }
  endPart();
  return parts;
}
