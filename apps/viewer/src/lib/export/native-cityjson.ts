/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { resolveStepExportSource, type StepExportGeorefMutations, type StepExportModel } from '@/components/viewer/step-export-source';
import { modelExportFilename } from './download';

export type CityJsonEngine = Pick<typeof import('@ifc-lite/geometry'), 'exportCityJson' | 'cityJsonRefusalReason'>;
/** Load both the facade and the separate export WASM only on demand. An object so tests can fail the load. */
export const cityJsonEngine = { load: (): Promise<CityJsonEngine> => import('@ifc-lite/geometry') };

/** The download name the dialog previews and both producers use. */
export const cityJsonFilename = (name: string, sequence: boolean) => modelExportFilename(name, sequence ? 'city.jsonl' : 'city.json');

const STEP_GEOREF_PATTERN = /=\s*IFC(?:MAPCONVERSION(?:SCALED)?|PROJECTEDCRS|GEOGRAPHICCRS|RIGIDOPERATION)\s*\(|'EPSET_(?:MAPCONVERSION(?:SCALED)?|PROJECTEDCRS|RIGIDOPERATION)'/i;
const STEP_SCAN_CHUNK_BYTES = 1024 * 1024;
const STEP_SCAN_OVERLAP_BYTES = 128;

/** Conservative scan of unwrapped STEP bytes when no parsed store is available. */
function stepBytesCarryGeoref(bytes: Uint8Array): boolean {
  const decoder = new TextDecoder('latin1');
  for (let offset = 0; offset < bytes.byteLength; offset += STEP_SCAN_CHUNK_BYTES) {
    const start = offset === 0 ? 0 : offset - STEP_SCAN_OVERLAP_BYTES;
    const end = Math.min(bytes.byteLength, offset + STEP_SCAN_CHUNK_BYTES);
    if (STEP_GEOREF_PATTERN.test(decoder.decode(bytes.subarray(start, end)))) return true;
  }
  return false;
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
