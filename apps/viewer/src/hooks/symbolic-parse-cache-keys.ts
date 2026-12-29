/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { IFC_ENTITY_NAMES } from '@ifc-lite/data';
import { EntityExtractor, type IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { effectiveScheduleGroups } from '@/lib/effective-spatial-groups';
import type { OverlayRtcContext } from '../lib/overlay-parse/rtc-context.js';

const NUMBER = new Float64Array(1);
const WORDS = new Uint32Array(NUMBER.buffer);

/** One 32-bit lane over the four words of an (id, value) pair, avalanched so lanes can be summed. */
function mixPair(id0: number, id1: number, value0: number, value1: number, seed: number, factor: number): number {
  let hash = seed;
  hash = Math.imul(hash ^ id0, factor); hash ^= hash >>> 15;
  hash = Math.imul(hash ^ id1, factor); hash ^= hash >>> 15;
  hash = Math.imul(hash ^ value0, factor); hash ^= hash >>> 15;
  hash = Math.imul(hash ^ value1, factor); hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  return hash ^ (hash >>> 16);
}

/**
 * Value key for the live lookups used by buildParseResult's buckets. It lives
 * only in this session's in-memory caches.
 *
 * Keeps cache keys bounded for large models: a 64-bit digest of every pair.
 * Pair hashes are summed, so equivalent maps produce the same key whatever
 * their insertion order, without sorting or printing a pair per element. This
 * runs while a panel renders, over every element of the model.
 */
export function spatialBucketKey(
  elementToStorey: ReadonlyMap<number, number> | undefined,
  storeyElevations: ReadonlyMap<number, number> | undefined,
): string {
  const digest = (map: ReadonlyMap<number, number> | undefined): string => {
    if (!map) return '-';
    let high = 0;
    let low = 0;
    for (const [id, value] of map) {
      NUMBER[0] = id + 0; // -0 and 0 are one key
      const id0 = WORDS[0], id1 = WORDS[1];
      NUMBER[0] = value + 0;
      high = (high + mixPair(id0, id1, WORDS[0], WORDS[1], 0x9747b28c, 0x5bd1e995)) | 0;
      low = (low + mixPair(id0, id1, WORDS[0], WORDS[1], 0x3c6ef372, 0x85ebca6b)) | 0;
    }
    const hex = (word: number) => (word >>> 0).toString(16).padStart(8, '0');
    return `${map.size}.${hex(high)}${hex(low)}`;
  };
  return `${digest(elementToStorey)};${digest(storeyElevations)}`;
}

export function sourceFlatKey(
  store: IfcDataStore,
  rtc: Exclude<OverlayRtcContext, { mode: 'pending' }>,
): string | null {
  const source = store.source;
  return source?.contentKey ? `${source.contentKey}|${rtc.key}` : null;
}

export interface SpatialBucketSnapshot {
  elementToStorey?: ReadonlyMap<number, number>;
  storeyElevations?: ReadonlyMap<number, number>;
  deletedOwners?: ReadonlySet<number>;
  key: string;
}

let SPATIAL_SNAPSHOTS = new WeakMap<IfcDataStore, {
  elementToStoreyRef: ReadonlyMap<number, number> | undefined;
  storeyElevationsRef: ReadonlyMap<number, number> | undefined;
  mutationVersion: number;
  view: MutablePropertyView | undefined;
  snapshot: SpatialBucketSnapshot;
}>();
let VIEW_IDS = new WeakMap<MutablePropertyView, number>();
let nextViewId = 1;

function unwrapLiteral(value: unknown): unknown {
  return value && typeof value === 'object' && 'literal' in value && typeof value.literal === 'string'
    ? value.literal
    : value;
}

/**
 * Schema-free read of `IfcBuildingStorey.Elevation` (always positional slot 9
 * across IFC2X3, IFC4, and IFC4X3), avoiding `createElementFieldReader` so
 * symbolic overlays and OPFS reopen never pull `rules-engine`, `@ifc-lite/ids`,
 * `schema-tables`, or `parser-lazy`.
 */
function readEditedStoreyElevationMeters(
  store: IfcDataStore,
  view: MutablePropertyView,
  storeyId: number,
  scale: number,
): number | undefined {
  const created = view.readNewEntity?.(storeyId) ?? view.getNewEntity(storeyId);
  const retype = view.getEntityTypeMutation(storeyId)?.newType;
  const named = view.getAttributeMutationsForEntity(storeyId) ?? [];
  const positional = view.getPositionalMutationsForEntity(storeyId);
  if (!created && !retype && !positional?.has(9) && !named.some(({ name }) => name === 'Elevation')) {
    return store.spatialHierarchy?.storeyElevations.get(storeyId);
  }
  // @raw-entity-enumeration-ok point lookup for an edited storey's source record
  const ref = created ? undefined : store.entityIndex.byId.get(storeyId) ?? store.deferredEntityIndex?.get(storeyId);
  const source = ref && store.source.byteLength > 0 ? new EntityExtractor(store.source).extractEntity(ref) : null;
  const entity = created ?? source;
  if (entity) {
    const srcUpper = entity.type.toUpperCase();
    const effUpper = (retype ?? entity.type).toUpperCase();
    const knownInSchema = (srcUpper in IFC_ENTITY_NAMES) && (effUpper in IFC_ENTITY_NAMES);
    let value: unknown = (!retype || srcUpper === effUpper || !knownInSchema) ? entity.attributes[9] : null;
    if (effUpper === 'IFCBUILDINGSTOREY') {
      for (const { name, value: next } of named) if (name === 'Elevation') value = next;
    }
    if (positional?.has(9)) value = positional.get(9);
    const unwrapped = unwrapLiteral(value);
    const tupleValue = Array.isArray(unwrapped) ? unwrapLiteral(unwrapped[1]) : undefined;
    const raw = typeof unwrapped === 'number' ? unwrapped
      : typeof unwrapped === 'string' && unwrapped.trim() ? Number(unwrapped)
      : unwrapped && typeof unwrapped === 'object' && 'real' in unwrapped && typeof unwrapped.real === 'number' ? unwrapped.real
      : typeof tupleValue === 'number' ? tupleValue
      : typeof tupleValue === 'string' && tupleValue.trim() ? Number(tupleValue)
      : undefined;
    if (raw !== undefined && Number.isFinite(raw)) return raw * scale;
  }
  return store.spatialHierarchy?.storeyElevations.get(storeyId);
}

/**
 * Copy and digest live bucket lookups once per map identity / mutationVersion.
 * Hook renders call this from getParseFor, so a render only does O(1) work;
 * in-place authored hierarchy edits bump mutationVersion and refresh the copy.
 */
export function spatialBucketSnapshotFor(
  store: IfcDataStore,
  mutationVersion: number,
  view?: MutablePropertyView,
): SpatialBucketSnapshot {
  // @raw-entity-enumeration-ok immutable source hierarchy snapshot; live viewers supply the effective schedule graph below
  const elementToStoreyRef = store.spatialHierarchy?.elementToStorey;
  const storeyElevationsRef = store.spatialHierarchy?.storeyElevations;
  // The source-only request and an unedited view read the same hierarchy.
  // Keep mutationVersion in the key for in-place hierarchy edits.
  if (!view?.hasPendingChanges()) view = undefined;
  const cached = SPATIAL_SNAPSHOTS.get(store);
  if (cached && cached.elementToStoreyRef === elementToStoreyRef
    && cached.storeyElevationsRef === storeyElevationsRef
    && cached.mutationVersion === mutationVersion && cached.view === view) return cached.snapshot;

  // Source hierarchy maps are authoritative until a mutation overlay exists.
  // When it does, rebuild the bucket lookups from the effective relationship
  // graph once per mutation revision. This reflects retargeted/deleted edges
  // and newly authored storeys without scanning the graph for every owner.
  let elementToStorey = elementToStoreyRef ? new Map(elementToStoreyRef) : undefined;
  let storeyElevations = storeyElevationsRef ? new Map(storeyElevationsRef) : undefined;
  if (view) {
    const groups = effectiveScheduleGroups(store, view, 'IfcBuildingStorey', { includeSpatialNodes: true });
    elementToStorey = new Map();
    storeyElevations = new Map();
    const scale = store.lengthUnitScale ?? 1;
    for (const [storeyId, owners] of groups) {
      for (const ownerId of owners) elementToStorey.set(ownerId, storeyId);
      const elevation = readEditedStoreyElevationMeters(store, view, storeyId, scale);
      if (elevation !== undefined && Number.isFinite(elevation)) storeyElevations.set(storeyId, elevation);
    }
  }
  const deletedOwners = view ? new Set(view.getTombstones()) : undefined;
  const viewId = view
    ? (VIEW_IDS.get(view) ?? (VIEW_IDS.set(view, nextViewId), nextViewId++))
    : 0;
  const key = `${spatialBucketKey(elementToStorey, storeyElevations)}|overlay:${viewId}:${viewId ? mutationVersion : 0}`;
  const snapshot = { elementToStorey, storeyElevations, deletedOwners, key };
  SPATIAL_SNAPSHOTS.set(store, {
    elementToStoreyRef, storeyElevationsRef, mutationVersion, view, snapshot,
  });
  return snapshot;
}

export function resetSpatialBucketSnapshotsForTests(): void {
  SPATIAL_SNAPSHOTS = new WeakMap();
  VIEW_IDS = new WeakMap();
  nextViewId = 1;
}
