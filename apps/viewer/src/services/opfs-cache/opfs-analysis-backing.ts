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
  readMeshes(options?: StoredReadOptions): Promise<MeshData[]>;
  /** The frame the stored meshes are in. */
  coordinateInfo?: CoordinateInfo;
}

// Ownership follows the parsed IFC object, including across a federated add.
// An abandoned adoption cannot attach data to a newer store with the same ID.
interface AnalysisState {
  backing: OpfsAnalysisBacking;
  bounds?: Map<number, EntityWorldAabb | undefined>;
}
const byStore = new WeakMap<IfcDataStore, AnalysisState>();

export function setOpfsAnalysisBacking(store: IfcDataStore, backing: OpfsAnalysisBacking): void {
  byStore.set(store, { backing });
}

export function getOpfsAnalysisBacking(store: IfcDataStore): OpfsAnalysisBacking | undefined {
  return byStore.get(store)?.backing;
}

/** The model has its flat meshes in memory now: the stored ones must not be read beside them again. */
export function clearOpfsAnalysisBacking(store: IfcDataStore): void {
  byStore.delete(store);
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
