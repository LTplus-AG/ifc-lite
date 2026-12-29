/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { CoordinateInfo, EntityWorldAabb, MeshData } from '@ifc-lite/geometry';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { AnalysisEvidence } from './opfs-analysis-evidence.js';

export interface StoredReadOptions {
  /** Ends the read with the signal's reason. The stored copy stays: nothing was wrong with it. */
  signal?: AbortSignal;
  /** The share of the meshes decoded so far, 0 to 1. */
  onProgress?: (share: number) => void;
}

export interface OpfsAnalysisBacking {
  flatEvidence: AnalysisEvidence['flat'];
  /** Secondary owners carried in colour-merged flat meshes' `entityIds`; absent on older/incomplete caches. */
  sharedFlatOwners?: Iterable<number>;
  /** Original piece order for one local owner, without full CPU hydration. */
  readOwner?(localId: number): Promise<MeshData[]>;
  readMeshes(options?: StoredReadOptions): Promise<MeshData[]>;
  /** The frame the stored meshes are in. */
  coordinateInfo?: CoordinateInfo;
}

// Ownership follows the parsed IFC object, including across a federated add.
// An abandoned adoption cannot attach data to a newer store with the same ID.
interface AnalysisState {
  backing: OpfsAnalysisBacking;
  bounds?: Map<number, EntityWorldAabb | undefined>;
  sharedOwners?: Set<number>;
}
const byStore = new WeakMap<IfcDataStore, AnalysisState>();
const backingListeners = new Set<() => void>();
let backingVersion = 0;

function notifyBackingChange(): void {
  backingVersion += 1;
  for (const listener of backingListeners) listener();
}

/** Monotonic counter raised on every OPFS analysis backing replacement or removal. */
export function opfsAnalysisBackingVersion(): number {
  return backingVersion;
}

/** Subscribe to OPFS analysis backing replacements or removals. */
export function subscribeOpfsAnalysisBacking(listener: () => void): () => void {
  backingListeners.add(listener);
  return () => { backingListeners.delete(listener); };
}

export function setOpfsAnalysisBacking(store: IfcDataStore, backing: OpfsAnalysisBacking): void {
  byStore.set(store, { backing });
  notifyBackingChange();
}

export function getOpfsAnalysisBacking(store: IfcDataStore): OpfsAnalysisBacking | undefined {
  return byStore.get(store)?.backing;
}

/** The model has its flat meshes in memory now: the stored ones must not be read beside them again. */
export function clearOpfsAnalysisBacking(store: IfcDataStore): void {
  if (byStore.delete(store)) notifyBackingChange();
}

/** Build the flat lookup on demand. Presence is useful even for pieces without bounds. */
function flatBoundsById(store: IfcDataStore): Map<number, EntityWorldAabb | undefined> | undefined {
  const entry = byStore.get(store);
  if (!entry) return undefined;
  if (!entry.bounds) {
    entry.bounds = new Map();
    for (const row of entry.backing.flatEvidence) {
      entry.bounds.set(row.expressId, row.placementAabb ?? row.geometryAabb);
    }
  }
  return entry.bounds;
}

export function getOpfsFlatBounds(store: IfcDataStore, localId: number): EntityWorldAabb | undefined {
  return flatBoundsById(store)?.get(localId);
}

export function hasOpfsFlatEntity(store: IfcDataStore, localId: number): boolean {
  return flatBoundsById(store)?.has(localId) ?? false;
}

/** Local ids of the elements whose own flat shapes are in `store`'s OPFS copy: the `expressId`s its meshes had. Empty without a copy.
 *  Reads row by row and builds no bounds table, so a caller that stops at the first match pays for that much only. */
export function* opfsFlatEntityIds(store: IfcDataStore): IterableIterator<number> {
  const entry = byStore.get(store);
  if (entry?.bounds) yield* entry.bounds.keys();
  else for (const { expressId } of entry?.backing.flatEvidence ?? []) yield expressId;
}

/** {@link opfsFlatEntityIds} and the elements that are only a part of a colour-merged flat mesh: all that the copy's flat meshes draw. */
export function* opfsFlatOwnerIds(store: IfcDataStore): IterableIterator<number> {
  yield* opfsFlatEntityIds(store);
  yield* byStore.get(store)?.backing.sharedFlatOwners ?? [];
}

/** Whether `localId` is recorded as a secondary owner of a colour-merged flat mesh in `store`'s OPFS copy. */
export function hasOpfsSharedFlatOwner(store: IfcDataStore, localId: number): boolean {
  const entry = byStore.get(store);
  if (!entry || entry.backing.sharedFlatOwners === undefined) return false;
  if (!entry.sharedOwners) entry.sharedOwners = new Set(entry.backing.sharedFlatOwners);
  return entry.sharedOwners.has(localId);
}

/** Whether `store`'s OPFS backing records secondary colour-merged flat owners (false for older/incomplete caches). */
export function hasCompleteOpfsFlatEvidence(store: IfcDataStore): boolean {
  return byStore.get(store)?.backing.sharedFlatOwners !== undefined;
}
