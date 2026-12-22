/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { createElementFieldReader } from '@/lib/charts/element-field-reader';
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
/** Digests a reopened snapshot stored for its hierarchy, valid until the first edit (`mutationVersion`). */
let SEEDED_DIGESTS = new WeakMap<IfcDataStore, { mutationVersion: number; digest: string }>();
let VIEW_IDS = new WeakMap<MutablePropertyView, number>();
let nextViewId = 1;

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
    const reader = createElementFieldReader(store, view);
    const scale = store.lengthUnitScale ?? 1;
    for (const [storeyId, owners] of groups) {
      for (const ownerId of owners) elementToStorey.set(ownerId, storeyId);
      const value = reader.read(storeyId, { kind: 'attribute', attributeName: 'Elevation', valueKind: 'number' });
      const elevation = typeof value === 'number' ? value * scale : store.spatialHierarchy?.storeyElevations.get(storeyId);
      if (elevation !== undefined && Number.isFinite(elevation)) storeyElevations.set(storeyId, elevation);
    }
  }
  const deletedOwners = view ? new Set(view.getTombstones()) : undefined;
  const viewId = view
    ? (VIEW_IDS.get(view) ?? (VIEW_IDS.set(view, nextViewId), nextViewId++))
    : 0;
  const seeded = view ? undefined : SEEDED_DIGESTS.get(store);
  const digest = seeded?.mutationVersion === mutationVersion ? seeded.digest : spatialBucketKey(elementToStorey, storeyElevations);
  const key = `${digest}|overlay:${viewId}:${viewId ? mutationVersion : 0}`;
  const snapshot = { elementToStorey, storeyElevations, deletedOwners, key };
  SPATIAL_SNAPSHOTS.set(store, {
    elementToStoreyRef, storeyElevationsRef, mutationVersion, view, snapshot,
  });
  return snapshot;
}

/** The unedited hierarchy's `spatialBucketKey`, from its memoised snapshot. */
export function sourceSpatialDigest(store: IfcDataStore, mutationVersion: number): string {
  return spatialBucketSnapshotFor(store, mutationVersion).key.split('|')[0];
}

/** Seed `store`'s `sourceSpatialDigest`: digesting every contained element would otherwise run in the render that publishes it. */
export function seedSourceSpatialDigest(store: IfcDataStore, mutationVersion: number, digest: string): void {
  SEEDED_DIGESTS.set(store, { mutationVersion, digest });
}

export function resetSpatialBucketSnapshotsForTests(): void {
  SPATIAL_SNAPSHOTS = new WeakMap();
  SEEDED_DIGESTS = new WeakMap();
  VIEW_IDS = new WeakMap();
  nextViewId = 1;
}
