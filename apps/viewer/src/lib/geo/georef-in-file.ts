/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What an exported file holds of the session's georeferencing edits, and why not the rest. It needs the exporter, so it
 * loads with an export and stays out of the startup code (`scripts/check-export-georef-lazy.mjs`).
 */

import type { TranslationKey } from '@/i18n';
import {
  declaresMapConversionScaled, isExpressibleMapUnit, resolveIfc5Georeference, type Ifc5Georeference, type Ifc5GeoreferenceLeftOut,
} from '@ifc-lite/export';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { extractGeoreferencingOnDemand, parseSourceHeader, type IfcDataStore } from '@ifc-lite/parser';
import { mapStepSchema } from '@/lib/export/artifact-naming';
import type { GeorefMutationDataLike } from './effective-georef';
import {
  changesGeoreferencing, CONVERSIONS, editedRecord, editsGeoreferencing, FACTORS, isScaled, scales, takesFactors, writesGeoreferencing, type SessionEdits,
} from './georef-changes';
import { asInFile, editsOfFile, pendingGeorefFields } from './pending-georef-fields';

/**
 * Whether the edits hold a value that a STEP file of `schemaVersion` does not get: a unit the export cannot write, which
 * leaves the CRS without one, or a changed factor. Only IfcMapConversionScaled has factors: the export fills those of
 * such a record, or writes a new one where the schema has the class. It does not turn the file's plain IfcMapConversion
 * into one.
 */
function losesValues(
  schemaVersion: string, dataStore: IfcDataStore | null | undefined, edits: GeorefMutationDataLike | undefined, view: SessionEdits,
): boolean {
  const unit = edits?.projectedCRS?.mapUnit;
  if (unit && !isExpressibleMapUnit(unit)) return true;
  const edited = edits?.mapConversion;
  if (FACTORS.every(field => edited?.[field] === undefined)) return false;
  const shown = scales(dataStore ? extractGeoreferencingOnDemand(dataStore)?.mapConversion : undefined);
  if (FACTORS.every(field => (edited?.[field] ?? shown[field]) === shown[field])) return false;
  const record = editedRecord(dataStore, view, CONVERSIONS);
  if (!takesFactors(record, edited)) return true;
  if (record) return !isScaled(record);
  // The export keeps the file's own FILE_SCHEMA (IFC4X3_RC4, say) unless it converts to another schema.
  const target = mapStepSchema(schemaVersion);
  const header = dataStore?.schemaVersion !== target ? undefined
    : dataStore.sourceHeader ?? (dataStore.source?.length ? parseSourceHeader(dataStore.source) : undefined);
  return !declaresMapConversionScaled(header?.schemaIdentifiers?.[0] ?? target);
}

/** Why an IFCX file has no georeferencing, or not all of it (#14805). */
const IFCX_NOTES = {
  notCarried: 'exportDialog.ifcxGeoref.notCarried', epsgCode: 'exportDialog.ifcxGeoref.epsgCode', geographic: 'exportDialog.ifcxGeoref.geographic',
  mapUnit: 'exportDialog.ifcxGeoref.mapUnit', incomplete: 'exportDialog.ifcxGeoref.incomplete', invalid: 'exportDialog.ifcxGeoref.invalid',
  factors: 'exportDialog.ifcxGeoref.factors', recordEdits: 'exportDialog.ifcxGeoref.recordEdits',
} as const satisfies Record<Ifc5GeoreferenceLeftOut['reason'], TranslationKey>;

export const ifcxGeorefNotes = (leftOut: readonly Ifc5GeoreferenceLeftOut[]): TranslationKey[] => leftOut.map(({ reason }) => IFCX_NOTES[reason]);

/** The edits in effect, for an IFCX export. An undone edit leaves the 0 the panel shows for a coordinate the file does not state. */
export function ifcxGeorefEdits(dataStore: IfcDataStore | null | undefined, pending: GeorefMutationDataLike | undefined): GeorefMutationDataLike | undefined {
  const edits = editsOfFile(dataStore, pending);
  if (!changesGeoreferencing(dataStore, edits, 'IFC5')) return undefined;
  type ExplicitField = NonNullable<GeorefMutationDataLike['explicitMapConversion']>[number];
  const inEffect: { mapConversion: Record<string, unknown>; projectedCRS: Record<string, unknown>; explicitMapConversion?: ExplicitField[] } = { mapConversion: {}, projectedCRS: {} };
  const file = dataStore ? extractGeoreferencingOnDemand(asInFile(dataStore)) : null;
  const explicit: ExplicitField[] = [];
  for (const { entity, field, value } of pendingGeorefFields(dataStore, edits)) {
    // A factor of 0 is shown as 1, which an undone edit leaves behind.
    if (value !== 1 || !file?.mapConversion?.zeroFactors?.some((name) => name === field)) {
      inEffect[entity][field] = value;
      if (entity === 'mapConversion' && edits?.explicitMapConversion?.includes(field as ExplicitField)) {
        explicit.push(field as ExplicitField);
      }
    }
  }
  if (explicit.length) inEffect.explicitMapConversion = explicit;
  return inEffect;
}

/**
 * The georeferencing an IFCX export writes, and what it leaves out. `changesOnly`: that of the edits alone. Without
 * `applyMutations` it is what the file itself states, whatever a shared room made of it.
 */
export function ifcxGeoreferencing(
  dataStore: IfcDataStore | null | undefined, edits: GeorefMutationDataLike | undefined, mutationView: MutablePropertyView | null | undefined, changesOnly: boolean, applyMutations = true,
  onOmittedRecord?: (entityId: number) => void,
): Ifc5Georeference {
  if (!dataStore) return { leftOut: [] };
  const applied = applyMutations ? { mutationView, georefMutations: ifcxGeorefEdits(dataStore, edits) } : {};
  return resolveIfc5Georeference({ dataStore, ...applied, applyMutations, changesOnly, onOmittedRecord });
}

/**
 * A model's pending georeferencing edits. `edited` is what the warnings before they are lost count, `written` whether
 * the model's own file gets any of them, and `leftOut` the note to show when it does not get all. One edit can do both:
 * a plain IfcMapConversion takes new Eastings but not the factors changed beside them (#14804).
 * Raw STEP overrides already count as entity edits. In the changes review they also need the writer’s
 * dependency check, even without a separate edit in the georeferencing panel.
 */
export function pendingGeoreferencing(
  schemaVersion: string, dataStore: IfcDataStore | null | undefined, edits: GeorefMutationDataLike | undefined, view: MutablePropertyView | null | undefined,
  reviewRecords = false,
): { edited: boolean; written: boolean; leftOut: TranslationKey | null; omittedGeorefRecords?: number } {
  const edited = editsGeoreferencing(schemaVersion, dataStore, edits, view);
  if (schemaVersion === 'IFC5' && (edited || (reviewRecords && view))) {
    let omitted = 0;
    const countOmission = () => { omitted++; };
    const { value, cleared = false, leftOut } = ifcxGeoreferencing(
      dataStore, edits, view, true, true, reviewRecords ? countOmission : undefined,
    );
    // Neither written nor left out is an edit that says the same in metres: the model's own file has it already.
    return {
      edited,
      written: edited && (cleared || value !== undefined),
      ...(omitted > 0 && { omittedGeorefRecords: omitted }),
      leftOut: ifcxGeorefNotes(leftOut)[0] ?? (omitted > 0 ? 'exportDialog.ifcxGeoref.unusedRecords' : null),
    };
  }
  if (!edited) return { edited: false, written: false, leftOut: null };
  const written = writesGeoreferencing(dataStore, edits, view);
  const leftOut = !written || losesValues(schemaVersion, dataStore, edits, view);
  return { edited: true, written, leftOut: leftOut ? 'exportDialog.georefNotWrittenNote' : null };
}
