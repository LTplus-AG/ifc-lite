/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { RelationshipGraphBuilder } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import {
  createSyntheticDataStore, detectSchemaVersion, EntityIndexBuilder, extractGeoreferencingOnDemand,
  extractRelFast, parseSourceHeader, REL_TYPE_MAP, StepTokenizer,
} from '@ifc-lite/parser';
import { resolveStepExportSource, type StepExportGeorefMutations, type StepExportModel } from '@/components/viewer/step-export-source';
import { modelExportFilename } from './download';

export type CityJsonEngine = Pick<typeof import('@ifc-lite/geometry'), 'exportCityJson' | 'cityJsonRefusalReason'>;
/** Load both the facade and the separate export WASM only on demand. An object so tests can fail the load. */
export const cityJsonEngine = { load: (): Promise<CityJsonEngine> => import('@ifc-lite/geometry') };

/** The download name the dialog previews and both producers use. */
export const cityJsonFilename = (name: string, sequence: boolean) => modelExportFilename(name, sequence ? 'city.jsonl' : 'city.json');

/** Canonical on-demand georeferencing check for store-less STEP exports (#16117). */
function stepBytesCarryGeoref(bytes: Uint8Array): boolean {
  if (bytes.byteLength === 0) return false;
  const schemaVersion = detectSchemaVersion(bytes, parseSourceHeader(bytes));
  const store = createSyntheticDataStore({ schemaVersion, fileSize: bytes.byteLength, source: bytes });
  const indexBuilder = new EntityIndexBuilder();
  const rels: Array<{ expressId: number; type: string; offset: number; length: number }> = [];
  const scanned = [...new StepTokenizer(bytes).scanEntitiesFast()];
  const lastIndex = new Map<number, number>();
  for (let i = 0; i < scanned.length; i++) lastIndex.set(scanned[i].expressId, i);
  let projectCount = 0;
  for (let i = 0; i < scanned.length; i++) {
    const s = scanned[i];
    if (lastIndex.get(s.expressId) !== i) continue;
    indexBuilder.addEntity({ expressId: s.expressId, type: s.type, byteOffset: s.offset, byteLength: s.length, lineNumber: s.line });
    if (s.type === 'IFCPROJECT') projectCount++;
    else if (s.type !== 'IFCRELDEFINESBYPROPERTIES' && Object.hasOwn(REL_TYPE_MAP, s.type)) rels.push(s);
  }
  store.entityIndex = indexBuilder.build();
  if (projectCount > 1 && rels.length > 0) {
    const graph = new RelationshipGraphBuilder();
    for (const r of rels) {
      const extracted = extractRelFast(bytes, r.offset, r.length, r.type, schemaVersion);
      if (extracted) {
        for (const targetId of extracted.relatedObjects) graph.addEdge(extracted.relatingObject, targetId, REL_TYPE_MAP[r.type], r.expressId);
      }
    }
    store.relationships = graph.build();
  }
  return Boolean(extractGeoreferencingOnDemand(store)?.hasGeoreference);
}

/**
 * The CityJSON producer shared by the toolbar dialog and exports.cityjson (#10612): edited STEP source with the
 * session's georeferencing edits written in (#10660), then the writer. Georeferencing warnings come first.
 */
export async function produceNativeCityJson(engine: CityJsonEngine, model: StepExportModel,
  getMutationView: (modelId: string) => MutablePropertyView | null,
  georefMutations: StepExportGeorefMutations | undefined, sequence: boolean, checkpoint = () => {}) {
  const source = await resolveStepExportSource(model, getMutationView, georefMutations);
  checkpoint();
  const result = await engine.exportCityJson(source.bytes, { sequence });
  return {
    blob: new Blob([result.text], { type: sequence ? 'application/x-ndjson' : 'application/json' }),
    filename: cityJsonFilename(model.name, sequence),
    referenceSystem: result.referenceSystem,
    sourceHasGeoref: result.referenceSystem === null ? stepBytesCarryGeoref(source.bytes) : true,
    warnings: [...source.warnings, ...result.warnings],
    shownWarnings: [...source.shownWarnings, ...result.warnings],
    stepWarnings: source.shownWarnings,
    converterWarnings: result.warnings,
  };
}
