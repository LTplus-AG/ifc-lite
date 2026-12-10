/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { EntityWorldAabb, MeshData } from '@ifc-lite/geometry';
import type { IfcDataStore } from '@ifc-lite/parser';
import { addTranslation, ZERO_TRANSLATION, type Translation } from '@/lib/model-placement/translation';
import type { AnalysisEvidence } from './opfs-analysis-evidence.js';

export interface OpfsAnalysisBacking {
  flatEvidence: AnalysisEvidence['flat'];
  readMeshes(): Promise<MeshData[]>;
}

// Ownership follows the parsed IFC object, including across a federated add.
// An abandoned adoption cannot attach data to a newer store with the same ID.
interface AnalysisState {
  backing: OpfsAnalysisBacking;
  bounds?: Map<number, EntityWorldAabb>;
  translations: Map<number, Translation>;
}
const byStore = new WeakMap<IfcDataStore, AnalysisState>();

export function setOpfsAnalysisBacking(store: IfcDataStore, backing: OpfsAnalysisBacking): void {
  byStore.set(store, { backing, translations: new Map() });
}

export function getOpfsAnalysisBacking(store: IfcDataStore): OpfsAnalysisBacking | undefined {
  return byStore.get(store)?.backing;
}

/** Build the bounds lookup only when an open snapshot is queried for selection. */
export function getOpfsFlatBounds(store: IfcDataStore, localId: number): EntityWorldAabb | undefined {
  const entry = byStore.get(store);
  if (!entry) return undefined;
  if (!entry.bounds) {
    entry.bounds = new Map();
    for (const row of entry.backing.flatEvidence) {
      if (row.geometryAabb) entry.bounds.set(row.expressId, row.geometryAabb);
    }
  }
  return entry.bounds.get(localId);
}

export function recordOpfsEntityTranslation(store: IfcDataStore, globalId: number, delta: Translation): void {
  const translations = byStore.get(store)?.translations;
  if (!translations) return;
  const next = addTranslation(translations.get(globalId) ?? ZERO_TRANSLATION, delta);
  if (next.every(value => value === 0)) translations.delete(globalId);
  else translations.set(globalId, next);
}

export function getOpfsEntityTranslation(store: IfcDataStore, globalId: number): Translation {
  return byStore.get(store)?.translations.get(globalId) ?? ZERO_TRANSLATION;
}
