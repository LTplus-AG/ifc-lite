/* SPDX-License-Identifier: MPL-2.0 */

import { outputRecordId, pruneUpgradeFromSource, removesObsoleteResources } from './schema-converter-unrooted-upgrade.js';
import { isOmittedQuantityNumber, retypedToQuantityNumber } from './quantity-number-omission.js';
import { warnAboutRecords } from './record-warnings.js';
import { pruneUnusedMembersForOmittedOwners } from './step-shared-atom-retention.js';
import type { ExportPass } from './step-export-types.js';

/** Finish conversions on the emitted DATA before writing the STEP header. */
export function* finishStepConversion(
  pass: ExportPass,
  nextExpressId: number,
  countedRanges: readonly (readonly [start: number, end: number])[],
  keepQuantityNumbers = false,
  retypes?: ReadonlyMap<number, { readonly newType: string }>,
): Generator<void, number> {
  const { entities, enums } = pass;
  let scanned = 0;
  // The export dialog lists only the first warnings, and one record can bring many.
  pass.warnings.unshift(...enums.legacyLossWarnings());
  enums.forms.durations.finish(entities);
  const next = enums.typedProperties.finish(entities, pass.ifc4Slots, nextExpressId, enums.structural);
  const varyingStart = entities.length;
  pass.newEntityCount += enums.structural.finishEffectiveVarying(entities);
  // A converted file loses each IfcQuantityNumber the target lacks. Without a conversion only
  // what this session wrote does: a record already in the file stays as it is (#14882).
  const omitted = new Set(pass.omittedTypeAssignments);
  if (!keepQuantityNumbers) {
    const ranges = pass.converting ? [[0, entities.length]] : countedRanges;
    for (const [start, end] of ranges) {
      for (let i = start; i < end && i < entities.length; i++) {
        if ((++scanned & 1023) === 0) yield;
        if (isOmittedQuantityNumber(entities[i], pass.schema)) omitted.add(outputRecordId(entities[i]));
      }
    }
    // A record of the file that the session made one stands outside those ranges.
    const retyped = retypedToQuantityNumber(retypes, (id) => pass.effective.get(id)?.type, pass.schema);
    if (retyped.size > 0) for (const line of entities) {
      if ((++scanned & 1023) === 0) yield;
      if (isOmittedQuantityNumber(line, pass.schema) && retyped.has(outputRecordId(line))) omitted.add(outputRecordId(line));
    }
  }
  if (!omitted.size && !removesObsoleteResources(pass.sourceSchema, pass.schema)) {
    enums.forms.dates.finish(entities);
    pruneUnusedMembersForOmittedOwners(pass);
    return next;
  }

  // Count the previously credited additions, including deferred varying records.
  // Repointed source records and typed-property conversions carry no edit count.
  const countedIds = new Set<number>();
  for (const [start, end] of [...countedRanges, [varyingStart, entities.length] as const]) {
    for (let i = start; i < end; i++) {
      if ((++scanned & 1023) === 0) yield;
      countedIds.add(outputRecordId(entities[i]));
    }
  }
  enums.forms.dates.finish(entities);
  const pruned = pruneUpgradeFromSource(entities, pass.sourceSchema, pass.schema, enums.boundaries.pruningSeeds(), omitted, pass.warningDetails, (id) => {
    if (countedIds.delete(id)) pass.newEntityCount--;
  }, omitted.size > pass.omittedTypeAssignments.size ? 14882 : 11500);
  for (const { message, recordIds } of pruned) warnAboutRecords(pass, recordIds, message);
  pruneUnusedMembersForOmittedOwners(pass);
  return next;
}
