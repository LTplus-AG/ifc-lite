/* SPDX-License-Identifier: MPL-2.0 */

import { IFC_ENTITY_NAMES } from '@ifc-lite/data';
import { recordsNamedBy, warnAboutRecords } from './record-warnings.js';
import { settleEditedRecords } from './schema-converter-unrooted-upgrade.js';
import { relationshipWithheldWarning, styleEntityWithheldWarning, type ExportPass } from './step-export-types.js';

/** As in the Rust log writer, propagate losses caused by filtering. A raw deletion,
 * visibility exclusion or replaced property set is handled by its own writer.
 * Unresolved references already in the input do not seed this pass (#15065). */
function* settle(pass: ExportPass, lines: string[], schema: ExportPass['schema']): Generator<void, Int32Array | undefined> {
  const missing = pass.withheldRecordIds;
  if (!missing.size || !lines.length) return undefined;
  return yield* settleEditedRecords(lines, missing, schema, (id, type, line) => {
    pass.modifications.revokeInPlace(id);
    pass.modifiedEntities.delete(id);
    if (pass.sourceSplitIds.delete(id)) pass.newEntityCount--;
    pass.enums.boundaries.noteWithheldReferrer(id);
    // Rust checks the material referent before pruning withheld dependencies (#10911).
    // Let the same converter record its specific omission once, even for a row lost here.
    if (schema !== pass.schema && type === 'IFCMATERIALPROPERTIES'
      && pass.enums.materials.apply(line, schema, pass.schema) === null) return;
    const warning = type.startsWith('IFCREL') ? relationshipWithheldWarning : styleEntityWithheldWarning;
    warnAboutRecords(pass, recordsNamedBy(line, ref => missing.has(ref)), warning(id, IFC_ENTITY_NAMES[type] ?? type));
  });
}

/** Exclude lost source records from conversion counters. Keep the insertion points of
 * generated quantity relationships aligned even when conversion removes more rows. */
export function* writeWithheldSourceBatch(lines: string[], pass: ExportPass, write: (line: string) => void): Generator<void, void> {
  const before = yield* settle(pass, lines, pass.sourceSchema);
  const anchors = pass.anchoredQuantityRels.positions;
  const written = anchors.size ? new Int32Array(lines.length + 1) : undefined;
  for (const [i, line] of lines.entries()) {
    if ((i & 511) === 511) yield;
    if (written) written[i] = pass.entities.length;
    write(line);
  }
  if (!written) return;
  written[lines.length] = pass.entities.length;
  let processed = 0;
  for (const anchor of anchors.values()) {
    if ((++processed & 511) === 0) yield;
    if (anchor.before >= 0) anchor.before = written[before?.[anchor.before] ?? anchor.before];
    if (anchor.after >= 0) anchor.after = written[before?.[anchor.after] ?? anchor.after];
  }
}

export function* settleCreatedRecords(lines: string[], pass: ExportPass): Generator<void, void> {
  const count = lines.length;
  yield* settle(pass, lines, pass.sourceSchema);
  pass.newEntityCount -= count - lines.length;
}

/** Final joint pass, including edits of source rows that refer to a newly created record. */
export function* cascadeWithheldRecords(pass: ExportPass, ranges: (readonly [number, number])[]): Generator<void, (readonly [number, number])[]> {
  const before = yield* settle(pass, pass.entities, pass.schema);
  if (!before) return ranges;
  let kept = 0, processed = 0;
  const missing = pass.withheldRecordIds;
  for (const change of pass.roundedValues) {
    if ((++processed & 511) === 0) yield;
    if (!missing.has(change.recordId)) pass.roundedValues[kept++] = change;
  }
  pass.roundedValues.length = kept;
  return ranges.map(([start, end]) => {
    pass.newEntityCount -= (end - start) - (before[end] - before[start]);
    return [before[start], before[end]] as const;
  });
}
