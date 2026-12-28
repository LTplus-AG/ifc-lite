/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { fileSchemaIdentifier } from '@ifc-lite/data';
import { generateHeader } from '@ifc-lite/parser';
import type { MergeExportOptions } from './merged-exporter.js';
import { applyInverseFolds, type InverseClaims } from './merged-inverse-claims.js';
import { EnumReconciliation } from './schema-converter-enums.js';
import type { Ifc2x3SlotFill } from './schema-converter-ifc2x3-slots.js';
import type { Ifc4SlotCheck } from './schema-converter-ifc4-slots.js';
import type { IfcSchemaVersion } from './schema-converter.js';
import type { ExportWarningDetail } from './export-warning-details.js';

/**
 * Build the ifc-lite provenance header for a merged export. Merged files have
 * no single source header to round-trip, so we deliberately emit our own
 * rather than picking one model's FILE_DESCRIPTION arbitrarily. `schema` is
 * the target family; it is declared by its file identifier (IFC4X3 as
 * IFC4X3_ADD2, #5351).
 */
export function buildMergedHeader(
  options: MergeExportOptions,
  schema: IfcSchemaVersion,
  modelCount: number,
  schemaToken: string = fileSchemaIdentifier(schema),
): string {
  return generateHeader({
    schema: schemaToken,
    description: options.description || `Merged export of ${modelCount} models from ifc-lite`,
    author: options.author || '',
    organization: options.organization || '',
    application: options.application || 'ifc-lite',
    filename: options.filename || 'merged.ifc',
  });
}

/** Resolve document-wide conversions before collecting their diagnostics. */
export function finishMergedConversion(
  lines: string[], slots: Ifc2x3SlotFill, required: Ifc4SlotCheck, enums: EnumReconciliation, claims: InverseClaims,
  details: ExportWarningDetail[],
): string[] {
  enums.forms.durations.finish(lines, Number.MAX_SAFE_INTEGER);
  enums.forms.dates.finish(lines, Number.MAX_SAFE_INTEGER);
  return [...slots.warnings(details), ...required.warnings(details), ...enums.legacyLossWarnings(), ...enums.warnings(details), ...applyInverseFolds(lines, claims, details)];
}

export function mergedEnums(schema: IfcSchemaVersion): EnumReconciliation {
  const enums = new EnumReconciliation(true);
  if (schema === 'IFC4') enums.structural.deferredVarying = { includeRelationships: true };
  return enums;
}
