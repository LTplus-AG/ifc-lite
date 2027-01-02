/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Property-comparison, legacy-room preservation, and replay-filtering helpers
 * for `room-step-export.ts` (#15360).
 */

import { unroundedPropertyValue } from '@ifc-lite/export/step-records';
import { roundedPropertyValue, type Property, type PropertyValue } from '@ifc-lite/data';
import { PROPERTY_TYPE_NAMES } from '@ifc-lite/ifcx';
import type { MutablePropertyView, Mutation } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { rejectedPropertyUnit, type propertyUnitsOf, dependentSnapshotWrites, cancelPriorQueued, withoutSelectedMembers, detachedMembers, omissionKey, omitProperty, SkippedRenames, UNSEEDED_SET, UNSHARED_NAME, unsharedSetReason } from './room-property-omissions';

export const DUPLICATE_PROP_REASON = 'the set or property name appears more than once';
export const LEGACY_ROOM_REASON = 'the shared model is from an older version, kept as in the file';

export type SourcePropertySets = ReturnType<IfcDataStore['getProperties']>;

/** A line for the export's result that names every property omitted from the file, or none. */
export function omittedPropertiesWarning(omitted: readonly string[] | undefined): string[] {
  return omitted?.length ? [`${omitted.length} property value(s) of the shared model not written: ${omitted.join(', ')}`] : [];
}

export function valuesEqual(left: PropertyValue, right: PropertyValue): boolean {
  if (!Array.isArray(left) || !Array.isArray(right)) return left === right;
  return left.length === right.length && left.every((value, index) => valuesEqual(value, right[index]!));
}

export function propertyEqual(left: Property, right: Property): boolean {
  // Older rooms sent no unit. Only an explicit room unit can override the source.
  if (left.unit !== undefined && left.unit !== right.unit) return false;
  if (Array.isArray(right.value) && typeof left.value === 'string') {
    return left.value === JSON.stringify(right.value);
  }
  return valuesEqual(left.value, right.value)
    && (left.dataType ?? PROPERTY_TYPE_NAMES[left.type])?.toUpperCase()
      === (right.dataType ?? PROPERTY_TYPE_NAMES[right.type])?.toUpperCase();
}

// step-seed.ts skips predefined sets and null values, then keeps the last matching member.
export function lastSeededProperty(
  originalPsets: SourcePropertySets,
  psetName: string,
  propName: string,
): Property | undefined {
  let match: Property | undefined;
  for (const pset of originalPsets) {
    if (pset.name !== psetName || ('predefined' in pset && pset.predefined)) continue;
    for (const prop of pset.properties) {
      if (prop.name === propName && prop.value !== null && prop.value !== undefined) {
        match = prop;
      }
    }
  }
  return match;
}

/**
 * Older rooms stored a rounded number (#15100). The source reader may now
 * return exact digits (#15485). Compare text edits exactly, even when two
 * different strings would round to the same number.
 */
export function matchesSeededOriginal(
  store: IfcDataStore,
  sourceId: number,
  psetName: string,
  current: Property,
  original: Property | undefined,
): boolean {
  if (!original) return false;
  if (propertyEqual(current, original)) return true;
  if (typeof original.value === 'string' && typeof current.value === 'number' && Number.isInteger(current.value)) {
    return propertyEqual(current, { ...original, value: roundedPropertyValue(original) });
  }
  const exactValue = unroundedPropertyValue(store, null, sourceId, psetName, original);
  return exactValue !== original.value && propertyEqual(current, { ...original, value: exactValue });
}

/**
 * True when name-keyed `setProperty`/`deleteProperty` cannot unambiguously address
 * the property shown in the room: more than one non-predefined member shares
 * `(psetName, propName)`, so `step-seed.ts` showed the last seeded one while
 * `MutablePropertyView` targets the first (`same-name-set-claims.ts`).
 * Brand-new members (`matchingProps === 0`) still target the first set as on main.
 */
export function isAmbiguousPropertyTarget(
  originalPsets: SourcePropertySets,
  psetName: string,
  propName: string,
): boolean {
  let matchingProps = 0;
  for (const pset of originalPsets) {
    if (pset.name !== psetName || ('predefined' in pset && pset.predefined)) continue;
    for (const prop of pset.properties) {
      if (prop.name === propName && ++matchingProps > 1) return true;
    }
  }
  return false;
}

function hasMultipleSetsWithName(originalPsets: SourcePropertySets, psetName: string): boolean {
  let count = 0;
  for (const pset of originalPsets) {
    if (pset.name === psetName && ++count > 1) return true;
  }
  return false;
}

function renameConflict(
  sets: SourcePropertySets, { from, to }: NonNullable<Mutation['renamedPath']>, touched?: string[],
): string | undefined {
  const unshared = from.propName === undefined && unsharedSetReason(sets, from.psetName);
  if (unshared) return unshared;
  if ([from, to].some(({ psetName, propName }) => hasMultipleSetsWithName(sets, psetName)
    || (propName !== undefined && isAmbiguousPropertyTarget(sets, psetName, propName)))
    || touched?.some(name => isAmbiguousPropertyTarget(sets, to.psetName, name))) {
    return DUPLICATE_PROP_REASON;
  }
  // A room can free an ordinary name while a read-only set still occupies it in STEP.
  if (sets.some(set => set.name === to.psetName && 'predefined' in set && set.predefined)) {
    return 'the destination is a read-only predefined set';
  }
  return undefined;
}

function hasSourceProperty(originalPsets: SourcePropertySets, psetName: string, propName: string): boolean {
  return originalPsets.some((pset) =>
    pset.name === psetName && !('predefined' in pset && pset.predefined)
    && pset.properties.some((prop) => prop.name === propName));
}

function sameOverlayEntryValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((value, index) => sameOverlayEntryValue(value, right[index]));
  }
  const a = left as Record<string, unknown>;
  const b = right as Record<string, unknown>;
  const aKeys = Object.keys(a).filter((key) => a[key] !== undefined);
  const bKeys = Object.keys(b).filter((key) => b[key] !== undefined);
  return aKeys.length === bKeys.length && aKeys.every((key) => Object.hasOwn(b, key) && sameOverlayEntryValue(a[key], b[key]));
}

/**
 * Members a `CREATE_PROPERTY_SET` mutation actually touches on replay (matching
 * `set-overlay-replay.ts`: rows identical in `before` and `after` and absent
 * from `after.created` are left alone). `written` excludes DELETE rows so
 * unchanged or tombstone rows never cancel `clearAfterReplay` or warnings.
 */
function createdSetEffect(mutation: Mutation): { touched: string[]; written: string[] } {
  const touched = new Set<string>();
  const written = new Set<string>();
  const sides = mutation.setOverlay?.recorded ?? mutation.setOverlay;
  if (sides?.before && sides.after && sides.before.entityId === sides.after.entityId) {
    const { before, after } = sides;
    const prefix = `${after.entityId}:${after.setName}:`;
    const earlier = new Map<string, unknown>(before.entries);
    const createdProps = after.created && 'properties' in after.created ? after.created.properties : undefined;
    const createdKeys = new Set<string>();
    for (const prop of createdProps ?? []) {
      createdKeys.add(prefix + prop.name);
      touched.add(prop.name);
      written.add(prop.name);
    }
    for (const [key, row] of after.entries) {
      if (!key.startsWith(prefix)) continue;
      const unchanged = earlier.has(key) && sameOverlayEntryValue(earlier.get(key), row);
      if (unchanged && !createdKeys.has(key)) continue;
      const name = key.slice(prefix.length);
      touched.add(name);
      if (!(row && typeof row === 'object' && 'operation' in row && row.operation === 'DELETE')) {
        written.add(name);
      }
    }
    return { touched: [...touched], written: [...written] };
  }
  if (Array.isArray(mutation.newValue)) {
    for (const row of mutation.newValue) {
      if (row && typeof row === 'object' && 'name' in row && typeof row.name === 'string') {
        touched.add(row.name);
        written.add(row.name);
      }
    }
  }
  return { touched: [...touched], written: [...written] };
}

function roomViewMatchesOriginal(
  roomView: MutablePropertyView | undefined,
  roomId: number,
  store: IfcDataStore,
  sourceId: number,
  psetName: string,
  propName: string,
  original: Property | undefined,
): boolean {
  if (!roomView || !original) return false;
  const roomProp = roomView.getForEntity(roomId)
    .find((s) => s.name === psetName)?.properties
    .find((p) => p.name === propName);
  return roomProp !== undefined && matchesSeededOriginal(store, sourceId, psetName, roomProp, original);
}

// A peer can reuse the source name before export. The journal, not the
// presence of that name in the final snapshot, identifies ambiguous moves.
export function snapshotRenameConflicts(sets: SourcePropertySets, edits: readonly Mutation[]) {
  const ambiguous = new Set<string>();
  for (const edit of edits) {
    if (!edit.renamedPath) continue;
    const name = edit.renamedPath.from.psetName;
    if (!ambiguous.has(name) && hasMultipleSetsWithName(sets, name)) ambiguous.add(name);
  }
  if (!ambiguous.size) return undefined;
  return dependentSnapshotWrites(edits, ambiguous, edit => createdSetEffect(edit).written);
}

export interface FilteredReplayResult {
  mutations: Mutation[];
  clearAfterReplay: Array<{ sourceId: number; psetName: string; propName: string }>;
}

export function filterReplayedPropertyMutations(input: {
  propertyUnits: ReturnType<typeof propertyUnitsOf>;
  rawEdits: readonly Mutation[];
  sourceEdit: (mutation: Mutation) => Mutation;
  sourceIdByRoomId: ReadonlyMap<number, number>;
  modelId: string;
  roomView: MutablePropertyView | undefined;
  portableDataStore: IfcDataStore;
  view: MutablePropertyView;
  snapshotWrittenProps: ReadonlyMap<string, ReadonlySet<string>>;
  legacyProtectedNames: ReadonlyMap<number, ReadonlySet<string>>;
  originalPsetsBySource: ReadonlyMap<number, SourcePropertySets>;
  omittedProperties: Map<string, string>;
}): FilteredReplayResult {
  const {
    rawEdits, sourceIdByRoomId, modelId, roomView, portableDataStore, view,
    snapshotWrittenProps, legacyProtectedNames, originalPsetsBySource, omittedProperties,
  } = input;

  // Either half can come first. Collect both sides before deciding whether to
  // replay a rename against the sets still present at that point in history.
  const creates = new Map<string, ReturnType<typeof createdSetEffect>>();
  const vacated = new Set<string>();
  const renameKey = (sourceId: number, operation: string) => `${sourceId}:${operation}`;
  for (const mutation of rawEdits) {
    if (!mutation.renamedPath) continue;
    const key = renameKey(sourceIdByRoomId.get(mutation.entityId)!, mutation.renamedPath.operation);
    if (mutation.renameRemoval === 'vacated') vacated.add(key);
    if (mutation.type === 'CREATE_PROPERTY_SET') creates.set(key, createdSetEffect(mutation));
  }

  // The shared snapshot may already have deleted a set before local replay.
  const remaining = new Map<number, SourcePropertySets>();
  for (const [owner, sets] of originalPsetsBySource) {
    remaining.set(owner, sets.filter(set => ('predefined' in set && set.predefined)
      || !view.isPropertySetDeleted(owner, set.name)));
  }
  const blocked = new SkippedRenames(omittedProperties);
  const mutations: Mutation[] = [];
  const clearAfterReplay = new Map<string, { sourceId: number; psetName: string; propName: string }>();
  const clearKey = (sourceId: number, psetName: string, propName: string) => `${sourceId}\0${psetName}\0${propName}`;
  // Cancel writes only. A snapshot deletion of the last shared member must survive.
  const discardWrites = (id: number, name: string, selects?: (member: string) => boolean) => {
    cancelPriorQueued(mutations, id, name, selects);
    if (selects) for (let i = mutations.length - 1; i >= 0; i--) {
      const prior = mutations[i]!;
      if (prior.entityId !== id || prior.psetName !== name || prior.type !== 'CREATE_PROPERTY_SET') continue;
      const kept = withoutSelectedMembers(prior, selects);
      if (createdSetEffect(kept).touched.length) mutations[i] = kept;
      else mutations.splice(i, 1);
    }
    for (const prop of snapshotWrittenProps.get(`${id}:${name}`) ?? []) {
      if (!selects || selects(prop)) view.removePropertyMutation(id, name, prop);
    }
    for (const [key, row] of clearAfterReplay) {
      if (row.sourceId === id && row.psetName === name && (!selects || selects(row.propName))) clearAfterReplay.delete(key);
    }
  };
  for (const { setExpressId: _roomRecord, ...mutation } of rawEdits) {
    const roomId = mutation.entityId;
    const sourceId = sourceIdByRoomId.get(roomId)!;
    const psetName = mutation.psetName;
    const originalPsets = remaining.get(sourceId) ?? [];

    const rename = mutation.renamedPath;
    if (rename) {
      const key = renameKey(sourceId, rename.operation);
      const created = creates.get(key);
      const legacy = legacyProtectedNames.get(sourceId);
      const reason = legacy?.has(rename.from.psetName) || legacy?.has(rename.to.psetName)
        ? LEGACY_ROOM_REASON
        : renameConflict(originalPsets, rename, created?.touched);
      if (blocked.skipRename(sourceId, rename, reason, vacated.has(key), created?.written ?? [])) {
        if ((reason === UNSHARED_NAME || reason === UNSEEDED_SET) && mutation.type === 'DELETE_PROPERTY_SET') discardWrites(sourceId, rename.from.psetName);
        continue;
      }
    } else if (blocked.skipEdit(sourceId, mutation)) {
      continue;
    }

    if (psetName && legacyProtectedNames.get(sourceId)?.has(psetName)) {
      if (mutation.type === 'DELETE_PROPERTY_SET') {
        discardWrites(sourceId, psetName);
        omitProperty(omittedProperties, sourceId, psetName, LEGACY_ROOM_REASON);
        continue;
      }
      if (mutation.type === 'DELETE_PROPERTY' && mutation.propName) {
        const propName = mutation.propName;
        const inSource = hasSourceProperty(originalPsets, psetName, propName);
        const hasPriorCreateSet = mutations.some((m) =>
          m.entityId === sourceId && m.psetName === psetName && m.type === 'CREATE_PROPERTY_SET');
        if (!inSource && hasPriorCreateSet) {
          // Removing a newly added member from a session-created set touches no base rows.
        } else {
          cancelPriorQueued(mutations, sourceId, psetName, name => name === propName);
          view.removePropertyMutation(sourceId, psetName, propName);
          if (hasPriorCreateSet) {
            // Replay of the earlier CREATE_PROPERTY_SET will re-apply this member; clear it right after replay.
            clearAfterReplay.set(clearKey(sourceId, psetName, propName), { sourceId, psetName, propName });
          }
          if (inSource) omitProperty(omittedProperties, sourceId, psetName, LEGACY_ROOM_REASON, propName);
          continue;
        }
      }
    }

    const reportAmbiguous = (propName: string) => {
      if (!psetName) return;
      const original = lastSeededProperty(originalPsets, psetName, propName);
      if (roomViewMatchesOriginal(roomView, roomId, portableDataStore, sourceId, psetName, propName, original)) {
        omittedProperties.delete(omissionKey(sourceId, psetName, propName));
      } else {
        omitProperty(omittedProperties, sourceId, psetName, DUPLICATE_PROP_REASON, propName);
      }
    };

    if (psetName && mutation.type === 'CREATE_PROPERTY_SET') {
      const { touched, written } = createdSetEffect(mutation);
      if (touched.some((propName) => isAmbiguousPropertyTarget(originalPsets, psetName, propName))) {
        for (const propName of touched) {
          reportAmbiguous(propName);
        }
        continue;
      }
      for (const propName of written) {
        clearAfterReplay.delete(clearKey(sourceId, psetName, propName));
        omittedProperties.delete(omissionKey(sourceId, psetName, propName));
      }
    }

    const converted = input.sourceEdit(mutation);
    if (psetName && mutation.propName
      && (mutation.type === 'CREATE_PROPERTY' || mutation.type === 'UPDATE_PROPERTY' || mutation.type === 'DELETE_PROPERTY')) {
      const propName = mutation.propName;
      if (isAmbiguousPropertyTarget(originalPsets, psetName, propName)) {
        reportAmbiguous(propName);
        continue;
      }
      if (mutation.type === 'CREATE_PROPERTY' || mutation.type === 'UPDATE_PROPERTY') {
        if (rejectedPropertyUnit(input.propertyUnits, converted.unit, converted.dataType ?? lastSeededProperty(originalPsets, psetName, propName)?.dataType)) {
          omitProperty(omittedProperties, sourceId, psetName, 'unit cannot be written to STEP', propName);
          continue;
        }
        clearAfterReplay.delete(clearKey(sourceId, psetName, propName));
        omittedProperties.delete(omissionKey(sourceId, psetName, propName));
      }
    }

    // A local whole-set removal must not erase members that never reached the room.
    if (psetName !== undefined && (mutation.type === 'DELETE_PROPERTY_SET' || mutation.type === 'DETACH_PROPERTY_SET')) {
      const selected = mutation.type === 'DETACH_PROPERTY_SET' ? mutation.setGlobalId : undefined;
      const reason = unsharedSetReason(originalPsets, psetName, selected);
      if (reason) {
        discardWrites(sourceId, psetName, selected === undefined ? undefined : detachedMembers(originalPsets, psetName, selected));
        omitProperty(omittedProperties, sourceId, psetName, reason);
        continue;
      }
      // Only accepted removals change which namesakes can claim later edits.
      remaining.set(sourceId, originalPsets.filter(set => set.name !== psetName
        || ('predefined' in set && set.predefined)
        || (mutation.type === 'DETACH_PROPERTY_SET' && set.globalId !== mutation.setGlobalId)));
    }

    // Room set deletions only address ordinary sets, so keep any same-named predefined set.
    // Detachment selects by GlobalId because room record ids differ (#14641).
    mutations.push({
      ...converted,
      ...(mutation.type === 'DELETE_PROPERTY_SET' ? { besidePredefined: true as const } : {}),
      modelId,
    });
  }

  return { mutations, clearAfterReplay: [...clearAfterReplay.values()] };
}
