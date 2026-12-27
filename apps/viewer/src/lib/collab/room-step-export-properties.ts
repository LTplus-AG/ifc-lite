/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Property-comparison, legacy-room preservation, and replay-filtering helpers
 * for `room-step-export.ts` (#15360).
 */

import { unroundedPropertyValue } from '@ifc-lite/export/step-records';
import type { Property, PropertyValue } from '@ifc-lite/data';
import { PROPERTY_TYPE_NAMES } from '@ifc-lite/ifcx';
import type { MutablePropertyView, Mutation } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';

export const DUPLICATE_PROP_REASON = 'the set or property name appears more than once';
export const LEGACY_ROOM_REASON = 'the shared model is from an older version, kept as in the file';

export type SourcePropertySets = ReturnType<IfcDataStore['getProperties']>;

/** A line for the export's result that names every property omitted from the file, or none. */
export function omittedPropertiesWarning(omitted: readonly string[] | undefined): string[] {
  return omitted?.length ? [`${omitted.length} property value(s) of the shared model not written: ${omitted.join(', ')}`] : [];
}

export function omitProperty(
  omitted: Map<string, string>,
  sourceId: number,
  target: string,
  reason: string,
): void {
  omitted.set(`${sourceId}:${target}`, `#${sourceId} ${target} (${reason})`);
}

export function valuesEqual(left: PropertyValue, right: PropertyValue): boolean {
  if (!Array.isArray(left) || !Array.isArray(right)) return left === right;
  return left.length === right.length && left.every((value, index) => valuesEqual(value, right[index]!));
}

export function propertyEqual(left: Property, right: Property): boolean {
  if (Array.isArray(right.value) && typeof left.value === 'string') {
    return left.value === JSON.stringify(right.value);
  }
  return valuesEqual(left.value, right.value)
    && (left.dataType ?? PROPERTY_TYPE_NAMES[left.type])?.toUpperCase()
      === (right.dataType ?? PROPERTY_TYPE_NAMES[right.type])?.toUpperCase();
}

/**
 * Resolve the original property that `step-seed.ts` seeded for `(psetName, propName)`:
 * skip read-only predefined sets and null/undefined values, then keep the last match
 * because `step-seed.ts` overwrites `values[prop.name]` set by set.
 */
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
 * True when `current` matches either the rounded `original` (for rooms seeded
 * before #15100) or the exact `unroundedPropertyValue` digits (#15100+).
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

function cancelPriorQueued(
  mutations: Mutation[],
  sourceId: number,
  psetName: string,
  propName?: string,
): void {
  const dropRenameOps = new Set<string>();
  const matchesTarget = (m: Mutation): boolean => {
    if (m.entityId !== sourceId || m.psetName !== psetName) return false;
    if (propName === undefined) {
      return m.type === 'CREATE_PROPERTY' || m.type === 'UPDATE_PROPERTY'
        || m.type === 'DELETE_PROPERTY' || m.type === 'CREATE_PROPERTY_SET';
    }
    return (m.type === 'CREATE_PROPERTY' || m.type === 'UPDATE_PROPERTY' || m.type === 'DELETE_PROPERTY')
      && m.propName === propName;
  };
  for (const m of mutations) {
    if (matchesTarget(m) && m.renamedPath) dropRenameOps.add(m.renamedPath.operation);
  }
  for (let i = mutations.length - 1; i >= 0; i--) {
    const m = mutations[i]!;
    if (matchesTarget(m) || (m.entityId === sourceId && m.renamedPath && dropRenameOps.has(m.renamedPath.operation))) {
      mutations.splice(i, 1);
    }
  }
}

export interface FilteredReplayResult {
  mutations: Mutation[];
  clearAfterReplay: Array<{ sourceId: number; psetName: string; propName: string }>;
}

export function filterReplayedPropertyMutations(input: {
  rawEdits: readonly Mutation[];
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

  // Pass 1: identify rename pairs that must be skipped atomically per (sourceId, operation)
  // so `applyMutations` never receives a half-pair ("Incomplete rename history").
  const skippedRenames = new Map<string, { sourceId: number; label: string; reason: string }>();
  const renameKey = (sourceId: number, operation: string) => `${sourceId}:${operation}`;
  for (const mutation of rawEdits) {
    const rp = mutation.renamedPath;
    if (!rp) continue;
    const sourceId = sourceIdByRoomId.get(mutation.entityId)!;
    const key = renameKey(sourceId, rp.operation);
    if (skippedRenames.has(key)) continue;
    const fromLabel = rp.from.propName ? `${rp.from.psetName}.${rp.from.propName}` : rp.from.psetName;
    const toLabel = rp.to.propName ? `${rp.to.psetName}.${rp.to.propName}` : rp.to.psetName;
    const label = `${fromLabel} -> ${toLabel}`;
    if (legacyProtectedNames.get(sourceId)?.has(rp.from.psetName)
      || legacyProtectedNames.get(sourceId)?.has(rp.to.psetName)) {
      skippedRenames.set(key, { sourceId, label, reason: LEGACY_ROOM_REASON });
      continue;
    }
    const originalPsets = originalPsetsBySource.get(sourceId) ?? [];
    const fromSetAmbiguous = hasMultipleSetsWithName(originalPsets, rp.from.psetName);
    const toSetAmbiguous = hasMultipleSetsWithName(originalPsets, rp.to.psetName);
    const fromAmbiguous = rp.from.propName !== undefined
      && isAmbiguousPropertyTarget(originalPsets, rp.from.psetName, rp.from.propName);
    const toAmbiguous = rp.to.propName !== undefined
      && isAmbiguousPropertyTarget(originalPsets, rp.to.psetName, rp.to.propName);
    const createAmbiguous = mutation.type === 'CREATE_PROPERTY_SET' && mutation.psetName !== undefined
      && createdSetEffect(mutation).touched.some((prop) => isAmbiguousPropertyTarget(originalPsets, mutation.psetName!, prop));
    if (fromSetAmbiguous || toSetAmbiguous || fromAmbiguous || toAmbiguous || createAmbiguous) {
      skippedRenames.set(key, { sourceId, label, reason: DUPLICATE_PROP_REASON });
    }
  }

  // Pass 2: filter, cancel superseded writes on skipped legacy deletes, and remap IDs.
  const mutations: Mutation[] = [];
  const clearAfterReplay = new Map<string, { sourceId: number; psetName: string; propName: string }>();
  const clearKey = (sourceId: number, psetName: string, propName: string) => `${sourceId}\0${psetName}\0${propName}`;
  for (const { setExpressId: _roomRecord, ...mutation } of rawEdits) {
    const roomId = mutation.entityId;
    const sourceId = sourceIdByRoomId.get(roomId)!;
    const psetName = mutation.psetName;
    const originalPsets = originalPsetsBySource.get(sourceId) ?? [];

    if (mutation.renamedPath) {
      const skipped = skippedRenames.get(renameKey(sourceId, mutation.renamedPath.operation));
      if (skipped) {
        omitProperty(omittedProperties, skipped.sourceId, skipped.label, skipped.reason);
        continue;
      }
    }

    if (psetName && legacyProtectedNames.get(sourceId)?.has(psetName)) {
      if (mutation.type === 'DELETE_PROPERTY_SET') {
        cancelPriorQueued(mutations, sourceId, psetName);
        for (const prop of snapshotWrittenProps.get(`${sourceId}:${psetName}`) ?? []) {
          view.removePropertyMutation(sourceId, psetName, prop);
        }
        const prefix = `${sourceId}\0${psetName}\0`;
        for (const key of clearAfterReplay.keys()) if (key.startsWith(prefix)) clearAfterReplay.delete(key);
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
          cancelPriorQueued(mutations, sourceId, psetName, propName);
          view.removePropertyMutation(sourceId, psetName, propName);
          if (hasPriorCreateSet) {
            // Replay of the earlier CREATE_PROPERTY_SET will re-apply this member; clear it right after replay.
            clearAfterReplay.set(clearKey(sourceId, psetName, propName), { sourceId, psetName, propName });
          }
          if (inSource) omitProperty(omittedProperties, sourceId, `${psetName}.${propName}`, LEGACY_ROOM_REASON);
          continue;
        }
      }
    }

    if (psetName && mutation.type === 'CREATE_PROPERTY_SET') {
      const { touched, written } = createdSetEffect(mutation);
      if (touched.some((propName) => isAmbiguousPropertyTarget(originalPsets, psetName, propName))) {
        for (const propName of touched) {
          const original = lastSeededProperty(originalPsets, psetName, propName);
          if (!roomViewMatchesOriginal(roomView, roomId, portableDataStore, sourceId, psetName, propName, original)) {
            omitProperty(omittedProperties, sourceId, `${psetName}.${propName}`, DUPLICATE_PROP_REASON);
          }
        }
        continue;
      }
      for (const propName of written) {
        clearAfterReplay.delete(clearKey(sourceId, psetName, propName));
        omittedProperties.delete(`${sourceId}:${psetName}.${propName}`);
      }
    }

    if (psetName && mutation.propName
      && (mutation.type === 'CREATE_PROPERTY' || mutation.type === 'UPDATE_PROPERTY' || mutation.type === 'DELETE_PROPERTY')) {
      const propName = mutation.propName;
      if (isAmbiguousPropertyTarget(originalPsets, psetName, propName)) {
        const original = lastSeededProperty(originalPsets, psetName, propName);
        if (!roomViewMatchesOriginal(roomView, roomId, portableDataStore, sourceId, psetName, propName, original)) {
          omitProperty(omittedProperties, sourceId, `${psetName}.${propName}`, DUPLICATE_PROP_REASON);
        }
        continue;
      }
      if (mutation.type === 'CREATE_PROPERTY' || mutation.type === 'UPDATE_PROPERTY') {
        clearAfterReplay.delete(clearKey(sourceId, psetName, propName));
        omittedProperties.delete(`${sourceId}:${psetName}.${propName}`);
      }
    }

    // A detachment also pins the room's own set record. In the source file that
    // id is another record, so the set's GlobalId alone selects it (#14641).
    // Room set deletions only address ordinary sets, so keep any same-named predefined set.
    mutations.push({
      ...mutation,
      ...(mutation.type === 'DELETE_PROPERTY_SET' ? { besidePredefined: true as const } : {}),
      modelId,
      entityId: sourceId,
    });
  }

  return { mutations, clearAfterReplay: [...clearAfterReplay.values()] };
}
