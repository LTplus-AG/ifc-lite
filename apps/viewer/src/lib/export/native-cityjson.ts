/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { EntityExtractor, extractGeoreferencing, georefPsetKey, StepTokenizer, type EntityRef, type IfcEntity } from '@ifc-lite/parser';
import { resolveStepExportSource, type StepExportGeorefMutations, type StepExportModel } from '@/components/viewer/step-export-source';
import { modelExportFilename } from './download';

export type CityJsonEngine = Pick<typeof import('@ifc-lite/geometry'), 'exportCityJson' | 'cityJsonRefusalReason'>;
/** Load both the facade and the separate export WASM only on demand. An object so tests can fail the load. */
export const cityJsonEngine = { load: (): Promise<CityJsonEngine> => import('@ifc-lite/geometry') };

/** The download name the dialog previews and both producers use. */
export const cityJsonFilename = (name: string, sequence: boolean) => modelExportFilename(name, sequence ? 'city.jsonl' : 'city.json');

const GEOREF_TYPES = new Map<string, string>([
  ['IFCMAPCONVERSION', 'IfcMapConversion'], ['IFCMAPCONVERSIONSCALED', 'IfcMapConversionScaled'],
  ['IFCRIGIDOPERATION', 'IfcRigidOperation'], ['IFCPROJECTEDCRS', 'IfcProjectedCRS'],
  ['IFCGEOGRAPHICCRS', 'IfcGeographicCRS'], ['IFCWELLKNOWNTEXT', 'IfcWellKnownText'],
  ['IFCSITE', 'IfcSite'], ['IFCPROJECT', 'IfcProject'],
]);
const GEOREF_UNITS = new Set(['IFCUNITASSIGNMENT', 'IFCSIUNIT', 'IFCCONVERSIONBASEDUNIT', 'IFCCONVERSIONBASEDUNITWITHOFFSET', 'IFCMEASUREWITHUNIT']);

/** Negative byte pre-filter matching `georef-name-filter.ts`: ASCII `ePSet_` (any case) or `\` STEP escape. */
function mayContainEPSet(bytes: Uint8Array, start: number, end: number): boolean {
  for (let i = start; i < end; i++) {
    const b = bytes[i];
    if (b === 0x5c || ((b | 0x20) === 0x65 && i + 5 < end && (bytes[i + 1] | 0x20) === 0x70 && (bytes[i + 2] | 0x20) === 0x73
      && (bytes[i + 3] | 0x20) === 0x65 && (bytes[i + 4] | 0x20) === 0x74 && bytes[i + 5] === 0x5f)) return true;
  }
  return false;
}

/** STEP-aware georeferencing check for store-less exports, matching `@ifc-lite/parser`'s `extractGeoreferencing`. */
function stepBytesCarryGeoref(bytes: Uint8Array): boolean {
  const extractor = new EntityExtractor(bytes);
  const entities = new Map<number, IfcEntity>(), entitiesByType = new Map<string, number[]>(), neededPropIds = new Set<number>();
  const addType = (name: string, id: number) => {
    const list = entitiesByType.get(name) ?? [];
    if (!list.includes(id)) list.push(id);
    entitiesByType.set(name, list);
  };
  const toRef = (s: { expressId: number; type: string; offset: number; length: number; line: number }): EntityRef =>
    ({ expressId: s.expressId, type: s.type, byteOffset: s.offset, byteLength: s.length, lineNumber: s.line });
  for (const s of new StepTokenizer(bytes).scanEntitiesFast()) {
    const mapped = GEOREF_TYPES.get(s.type);
    if (mapped || GEOREF_UNITS.has(s.type)) {
      const entity = extractor.extractEntity(toRef(s));
      if (entity) { entities.set(s.expressId, entity); if (mapped) addType(mapped, s.expressId); }
    } else if (s.type === 'IFCPROPERTYSET' && mayContainEPSet(bytes, s.offset, s.offset + s.length)) {
      const ref = toRef(s), name = extractor.extractAttribute(ref, 2);
      const entity = typeof name === 'string' && georefPsetKey(name) !== undefined ? extractor.extractEntity(ref) : null;
      if (!entity) continue;
      entities.set(s.expressId, entity);
      addType('IfcPropertySet', s.expressId);
      for (const item of Array.isArray(entity.attributes[4]) ? entity.attributes[4] : []) if (typeof item === 'number') neededPropIds.add(item);
    }
  }
  if (neededPropIds.size > 0) {
    for (const s of new StepTokenizer(bytes).scanEntitiesFast()) {
      const entity = neededPropIds.has(s.expressId) ? extractor.extractEntity(toRef(s)) : null;
      if (entity) entities.set(s.expressId, entity);
    }
  }
  return extractGeoreferencing(entities, entitiesByType).hasGeoreference;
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
