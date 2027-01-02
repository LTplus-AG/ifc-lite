/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { parseColumnarSource, type ParseOptions } from './ifc-parser.js';
import type { IfcDataStore } from './columnar-parser.js';
import type { EntityScanReport } from './scan-report.js';
import {
  IfcInputError,
  type IfcInputErrorCode,
  assertParsedEntities,
  validateStepInput,
} from './step-input.js';

export { IfcInputError, type IfcInputErrorCode, assertParsedEntities, validateStepInput };

export interface ParseModelOptions extends ParseOptions {
  /** Used only in diagnostics; bytes are supplied directly and no I/O is performed. */
  label?: string;
}
export interface ParsedModel {
  store: IfcDataStore;
  /** Record-scan completeness, independent of schema/geometry validation. */
  report: EntityScanReport;
}

/** Load STEP/IFCZIP bytes with input validation and structured record-scan coverage.
 * Existing IfcParser.parseColumnar remains tolerant for callers that need recovery.
 */
export async function parseModel(input: Uint8Array | ArrayBuffer, options: ParseModelOptions = {}): Promise<ParsedModel> {
  const bytes = await validateStepInput(input, options.label);
  let report: EntityScanReport | undefined;
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const store = await parseColumnarSource(buffer, {
    ...options,
    onScanReport(value) { report = value; options.onScanReport?.(value); },
  }, options.label ?? 'input');
  if (!report) throw new Error('Parser completed without a record-scan report');
  return { store, report };
}
