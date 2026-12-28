/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The models a merge reads, without the records that a later record of the same
 * file replaces (#15029). `StepExporter` and the Rust merge write only the last
 * record of a repeated express id ({@link replacedRecords}); so does the merge.
 */

import { CompactEntityIndexBuilder, type EntityByIdIndex, type IfcDataStore } from '@ifc-lite/parser';
import { getCompleteEntityIndex, repeatedIdWarning, replacedRecords } from './entity-iteration.js';
import { mergeWarningLabel } from './merged-bake.js';
import type { MergeModelInput } from './merged-exporter-types.js';
import { withUsableSource } from './merged-model-plan.js';
import { modelWarningDetails, type ExportWarningDetail } from './export-warning-details.js';

function withoutRecords(index: EntityByIdIndex, replaced: ReadonlySet<number>): EntityByIdIndex {
  const kept = new CompactEntityIndexBuilder(index.size);
  for (const [id, { type, byteOffset, byteLength }] of index.entries()) {
    if (!replaced.has(byteOffset)) kept.add(id, type, byteOffset, byteLength);
  }
  return kept.build();
}

/**
 * `store` with an index that holds the last record of each repeated id only, so
 * that the plan, the containers and the units of a merge read no replaced one
 * either. The rest is read from `store` itself, its lazy maps unopened.
 */
function lastRecordsOnly(store: IfcDataStore, replaced: ReadonlySet<number>, repeated: ReadonlySet<number>): IfcDataStore {
  const { byId, byType } = store.entityIndex;
  const primary = withoutRecords(byId, replaced);
  const deferred = store.deferredEntityIndex && withoutRecords(store.deferredEntityIndex, replaced);
  const typeOf = (id: number) => (primary.get(id) ?? deferred?.get(id))?.type;
  const types = new Map<string, number[]>();
  for (const [type, ids] of byType) {
    // A repeated id counts at its last record's place: the first project of a list, say, decides for the merge.
    const lastPlace = new Map<number, number>();
    ids.forEach((id, place) => { if (repeated.has(id)) lastPlace.set(id, place); });
    const kept = ids.filter((id, place) => !repeated.has(id) || (typeOf(id) === type && lastPlace.get(id) === place));
    if (kept.length > 0) types.set(type, kept);
  }
  return Object.create(store, {
    entityIndex: { value: { byId: primary, byType: types }, enumerable: true },
    deferredEntityIndex: { value: deferred, enumerable: true },
  }) as IfcDataStore;
}

/** The models of a merge that have a source, each with the last record of a repeated id only, and a warning per record dropped. */
export function modelsToMerge(models: MergeModelInput[]): { models: MergeModelInput[]; warnings: ExportWarningDetail[] } {
  const warnings: ExportWarningDetail[] = [];
  const merged = withUsableSource(models).map((model) => {
    const repeated = new Set<number>();
    const replaced = replacedRecords(getCompleteEntityIndex(model.dataStore), (id) => {
      repeated.add(id);
      warnings.push(...modelWarningDetails(mergeWarningLabel(model, models), [repeatedIdWarning(id)]));
    });
    return replaced.size === 0 ? model : { ...model, dataStore: lastRecordsOnly(model.dataStore, replaced, repeated) };
  });
  return { models: merged, warnings };
}
