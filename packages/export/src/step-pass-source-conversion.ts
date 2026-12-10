/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcDataStore } from '@ifc-lite/parser';
import { documentLinksApply } from './schema-converter-document-links.js';
import { tessellationApplies } from './schema-converter-tessellation.js';
import { SourceRecords } from './schema-converter-structural-source.js';
import type { ExportPass, StepExportOptions } from './step-export-types.js';

export function prepareSourceConversion(
  pass: ExportPass,
  dataStore: IfcDataStore,
  options: StepExportOptions,
  excludeGeometry: boolean,
): void {
  const { enums, schema, sourceSchema } = pass;
  // These prepasses read source types and references, so they require an unedited full export.
  const uneditedFull = () =>
    !pass.overlayActive && !options.visibleOnly && !options.deltaOnly && !options.subsetEntityIds && !excludeGeometry;
  if (schema === 'IFC2X3' && uneditedFull()) {
    enums.curves.fromSource(new SourceRecords(dataStore), sourceSchema, schema); // #12611
  }
  // Document links apply to every schema pair that needs these relationship prepasses.
  if (documentLinksApply(sourceSchema, schema) && uneditedFull() && options.includeRelationships !== false) {
    const source = new SourceRecords(dataStore);
    const pair = (sourceSchema === 'IFC2X3' && schema === 'IFC4') || (sourceSchema === 'IFC4' && schema === 'IFC2X3');
    if (pair) enums.structural.fromStore(dataStore, sourceSchema, schema, source, pass.withheldRefIds);
    else enums.structural.nesting.fromStore(source, sourceSchema, schema);
    enums.documents.fromSource(source, sourceSchema, schema); // #10846
    enums.georef.fromSource(source, sourceSchema, schema); // #12564
  } else if (sourceSchema === 'IFC2X3' && schema === 'IFC4') {
    enums.structural.deferredVarying = { includeRelationships: options.includeRelationships !== false };
  }
  if (tessellationApplies(sourceSchema, schema) && uneditedFull()) {
    enums.tessellation.fromSource(new SourceRecords(dataStore), sourceSchema, schema, enums.curves.listClaims()); // #12565: face sets written as faceted breps or surface models
  }
}
