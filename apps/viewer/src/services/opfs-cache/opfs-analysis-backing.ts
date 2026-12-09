/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { AnalysisEvidence } from './opfs-analysis-evidence.js';

export interface OpfsAnalysisBacking {
  flatEvidence: AnalysisEvidence['flat'];
  readMeshes(): Promise<MeshData[]>;
}

// Ownership follows the parsed IFC object, including across a federated add.
// An abandoned adoption cannot attach data to a newer store with the same ID.
const byStore = new WeakMap<IfcDataStore, OpfsAnalysisBacking>();

export function setOpfsAnalysisBacking(store: IfcDataStore, backing: OpfsAnalysisBacking): void {
  byStore.set(store, backing);
}

export function getOpfsAnalysisBacking(store: IfcDataStore): OpfsAnalysisBacking | undefined {
  return byStore.get(store);
}
