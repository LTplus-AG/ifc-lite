/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcDataStore } from '@ifc-lite/parser';
import type { ExportPass, StepExportOptions } from './step-export-types.js';
import { documentLinksApply } from './schema-converter-document-links.js';
import { tessellationApplies } from './schema-converter-tessellation.js';
import { SourceRecords } from './schema-converter-structural-source.js';

export function armSchemaPrepasses(
  pass: ExportPass,
  dataStore: IfcDataStore,
  options: StepExportOptions,
  excludeGeometry: boolean,
): void {
  const { sourceSchema, schema } = pass;
  // Source-reading prepasses arm only on an unedited full export (they read source types and references), each gate testing its schema pair before the options.
  const uneditedFull = () => !pass.overlayActive && !options.visibleOnly && !options.deltaOnly && !options.subsetEntityIds && !excludeGeometry;
  if (schema === 'IFC2X3' && uneditedFull()) pass.enums.curves.fromSource(new SourceRecords(dataStore), sourceSchema, schema); // #12611
  if (documentLinksApply(sourceSchema, schema) && uneditedFull() && options.includeRelationships !== false) {
    const source = new SourceRecords(dataStore);
    const pair = (sourceSchema === 'IFC2X3' && schema === 'IFC4') || (sourceSchema === 'IFC4' && schema === 'IFC2X3');
    if (pair) pass.enums.structural.fromStore(dataStore, sourceSchema, schema, source);
    else pass.enums.structural.nesting.fromStore(source, sourceSchema, schema);
    pass.enums.documents.fromSource(source, sourceSchema, schema); // #10846
  } else if (sourceSchema === 'IFC2X3' && schema === 'IFC4') {
    pass.enums.structural.deferredVarying = { includeRelationships: options.includeRelationships !== false };
  }
  if (tessellationApplies(sourceSchema, schema) && uneditedFull()) pass.enums.tessellation.fromSource(new SourceRecords(dataStore), sourceSchema, schema, pass.enums.curves.listClaims()); // #12565: face sets written as faceted breps or surface models
}
