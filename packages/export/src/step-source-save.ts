// SPDX-License-Identifier: MPL-2.0

import { asSourceBytes, parseSourceHeader, STEP_TRIVIA, type IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { changedValueDetails } from './changed-integer-values.js';
import { getCompleteEntityIndex, replacedRecords } from './entity-iteration.js';
import { patchSourceProperty } from './step-source-property.js';
import { hasGeorefEdits } from './step-coordinate-options.js';
import type { IfcSchemaVersion } from './schema-converter.js';
import type { StepExportOptions, StepExportResult } from './step-export-types.js';

// All ordinary STEP saves have this tail. Refuse the byte copy when a viewer
// has loaded recoverable records from a file with a missing terminator.
let stepEnd: RegExp | undefined;

function hasStepEnd(tail: string): boolean {
  stepEnd ??= new RegExp(`ENDSEC${STEP_TRIVIA};${STEP_TRIVIA}END-ISO-10303-21${STEP_TRIVIA};${STEP_TRIVIA}$`, 'i');
  return stepEnd.test(tail);
}

/** Preserve the authored STEP envelope, record order and original string bytes. */
export function trySourceSave(
  store: IfcDataStore,
  view: MutablePropertyView | null,
  options: StepExportOptions,
  targetSchema: IfcSchemaVersion = options.schema as IfcSchemaVersion,
): StepExportResult | undefined {
  const prefer = options.preserveSource === 'prefer';
  if (!options.preserveSource || targetSchema !== store.schemaVersion || targetSchema === 'IFC5'
    || options.visibleOnly || options.subsetEntityIds || options.deltaOnly
    || options.includeGeometry === false || options.includeProperties === false
    || options.includeQuantities === false || options.includeRelationships === false
    || options.normalizeMapGeometry || options.normalizeMapUnitsToMetres || options.normalizeVerticalDatumToEgm2008
    || (!prefer && (options.description !== undefined || options.application !== undefined))
    || options.author !== undefined || options.organization !== undefined
    || options.authorization !== undefined || options.originatingSystem !== undefined
    || options.filename !== undefined) {
    return undefined;
  }
  const applyMutations = options.applyMutations !== false;
  const applied = applyMutations ? view : null;
  if (applyMutations && hasGeorefEdits(options.georefMutations)) return undefined;
  if (applied) {
    for (const _revision of applied.getQuantityBaseRevisions?.() ?? []) return undefined;
  }

  const source = asSourceBytes(store.source);
  if (source.byteLength === 0 || !(store.sourceHeader ?? parseSourceHeader(source))?.schemaIdentifiers.length
    || !hasStepEnd(source.decodeUtf8(Math.max(0, source.byteLength - 16_384), source.byteLength))) return undefined;
  if (replacedRecords(getCompleteEntityIndex(store)).size > 0) return undefined;

  // A returned buffer belongs to the caller. In the resident case slice()
  // is a source view, so copy it before returning a writable byte array.
  const hasEdits = applied !== null && applied.hasPendingChanges?.() !== false;
  if (!hasEdits && options.timeStamp !== undefined) return undefined;
  const saved = hasEdits
    ? patchSourceProperty(store, source, applied, options.timeStamp)
    : {
      content: source.isResident ? new Uint8Array(source.slice(0, source.byteLength)) : source.slice(0, source.byteLength),
      changedValues: [],
    };
  if (!saved) return undefined;
  const { content, changedValues } = saved;
  return {
    content,
    stats: {
      entityCount: store.entityCount,
      newEntityCount: 0,
      modifiedEntityCount: hasEdits ? 1 : 0,
      fileSize: content.byteLength,
      warnings: changedValues.map(({ message }) => message),
      warningDetails: changedValueDetails(changedValues),
      georeferencingWarnings: [],
      changedValues,
      unitWarnings: [],
    },
  };
}
