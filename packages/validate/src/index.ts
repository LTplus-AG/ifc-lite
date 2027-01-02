/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * @ifc-lite/validate: IFC validation generated from the buildingSMART EXPRESS
 * schemas by `@ifc-lite/codegen`. Runs without Node built-ins (browsers,
 * Workers). Schema loading uses a dynamic import for each release.
 */

import { headerBoundaryReached, headerRecords } from './runtime/step-reader.js';
import { ambiguityOf, OPEN_FILE_REASONS } from '@ifc-lite/encoding';
import { Model, dataStoreRecords, modelInputIssues, stepTextRecords, type StepRecordSource } from './runtime/model.js';
import { inspectDataStoreInput, type DataStoreInputIssue } from './runtime/store-input.js';
import type { SchemaRuntime } from './runtime/schema-runtime.js';
import type { ValidationReport } from './engine/findings.js';
import { checkHeader } from './engine/header.js';
import { openReport, validateModel, type ValidateOptions } from './engine/validate.js';

export { validateModel, type ValidateOptions } from './engine/validate.js';
export type { FindingCategory, NotEvaluated, SchemaCheck, ValidationFinding, ValidationReport } from './engine/findings.js';
export { Model, type RecordProvider, type StepRecordSource } from './runtime/model.js';
export { SchemaRuntime } from './runtime/schema-runtime.js';

export type SchemaRelease = 'IFC2X3' | 'IFC4' | 'IFC4X3';

/** The generated release that validates a FILE_SCHEMA identifier (`IFC4X3_ADD2` -> IFC4X3). */
export function releaseFor(identifier: string): SchemaRelease | undefined {
  switch (identifier.toUpperCase()) {
    case 'IFC2X3': case 'IFC2X3_TC1': return 'IFC2X3';
    case 'IFC4': case 'IFC4_ADD1': case 'IFC4_ADD2': case 'IFC4_ADD2_TC1': return 'IFC4';
    case 'IFC4X3': case 'IFC4X3_ADD1': case 'IFC4X3_ADD2': case 'IFC4X3_DEV_923B0514': return 'IFC4X3';
    default: return undefined;
  }
}

export async function loadSchema(release: SchemaRelease): Promise<SchemaRuntime> {
  switch (release) {
    case 'IFC2X3': return (await import('./generated/ifc2x3/index.js')).SCHEMA;
    case 'IFC4': return (await import('./generated/ifc4/index.js')).SCHEMA;
    case 'IFC4X3': return (await import('./generated/ifc4x3/index.js')).SCHEMA;
  }
}

function fileSchemaIdentifiers(stepText: string): string[] {
  const names = headerRecords(stepText).get('FILE_SCHEMA')?.filter(record => record !== undefined).at(-1)?.[0];
  return Array.isArray(names) ? names.filter((name): name is string => typeof name === 'string') : [];
}

export function fileSchemaIdentifier(stepText: string): string | undefined {
  return fileSchemaIdentifiers(stepText)[0];
}

async function validateInput(
  schemaIdentifiers: string[],
  header: string,
  options: ValidateInput,
  issue: DataStoreInputIssue | undefined,
  run: (schema: SchemaRuntime) => ValidationReport,
): Promise<ValidationReport> {
  const override = options.schema;
  const requested = schemaIdentifiers.find(id => releaseFor(id) !== undefined);
  const release = requested && releaseFor(requested);
  const schema = override ?? (release ? await loadSchema(release) : undefined);
  if (issue?.kind === 'open') return { ...openReport(schema?.name ?? 'unsupported', issue.reason), schemaIdentifiers };
  if (!schema) {
    if (issue?.kind === 'truncated') return { ...openReport('unsupported', issue.reason), schemaIdentifiers };
    const findings: ValidationReport['findings'] = [{ category: 'schema', rule: 'schema-not-supported', message: `No generated validator for FILE_SCHEMA ${schemaIdentifiers.join(', ') || '(missing)'}` }];
    if (!options.categories || options.categories.includes('header')) checkHeader(header, findings);
    return {
      schema: 'unsupported', schemaIdentifiers, valid: false,
      findings,
      notEvaluated: [], stats: { instances: 0, entityRuleEvaluations: 0, typeRuleEvaluations: 0, milliseconds: 0 },
    };
  }
  const report = run(schema);
  report.schemaIdentifiers = schemaIdentifiers;
  if (override && schemaIdentifiers.length && !schemaIdentifiers.some(id => id.toUpperCase() === schema.upperName)) {
    report.schemaNote = `Explicit schema override uses ${schema.name}.`;
  } else if (!override && requested && requested.toUpperCase() !== schema.upperName) {
    report.schemaNote = `FILE_SCHEMA ${requested} was validated with the bundled ${schema.name} tables.`;
  }
  return report;
}

export interface ValidateInput extends ValidateOptions {
  /** Validate against this schema instead of the one FILE_SCHEMA names. */
  schema?: SchemaRuntime;
}

/** Validate an IFC-SPF (STEP) text. */
export async function validateStepText(text: string, options: ValidateInput = {}): Promise<ValidationReport> {
  const ambiguity = ambiguityOf(text);
  const issue: DataStoreInputIssue | undefined = ambiguity ? { kind: 'open', reason: OPEN_FILE_REASONS[ambiguity] } : undefined;
  return validateInput(fileSchemaIdentifiers(text), options.headerText ?? text, options, issue, schema =>
    validateModel(new Model(schema, stepTextRecords(text)), { headerText: text, ...options }));
}

export interface DataStoreLike extends StepRecordSource {
  schemaVersion?: string;
  sourceHeader?: { schemaIdentifiers?: string[] };
}

const HEADER_PREFIX_BYTES = 1 << 16;

function readHeader(source: DataStoreLike['source']): string {
  let end = Math.min(source.byteLength ?? HEADER_PREFIX_BYTES, HEADER_PREFIX_BYTES);
  let previousLength = -1;
  for (;;) {
    const text = source.decodeUtf8(0, end);
    if (end === source.byteLength || text.length === previousLength || headerBoundaryReached(text)) return text;
    previousLength = text.length;
    end = Math.min(end * 2, source.byteLength ?? Infinity);
  }
}

/** Validate a model parsed by `@ifc-lite/parser` (its `IfcDataStore`). */
export async function validateDataStore(store: DataStoreLike, options: ValidateInput = {}): Promise<ValidationReport> {
  const headerText = options.headerText ?? (store.source.byteLength === 0 ? '' : readHeader(store.source));
  const declared = fileSchemaIdentifiers(headerText);
  const identifiers = declared.length ? declared : store.sourceHeader?.schemaIdentifiers ?? [];
  const issue = inspectDataStoreInput(store);
  return validateInput(identifiers, headerText, options, issue, schema => {
    const model = new Model(schema, dataStoreRecords(store));
    if (issue) modelInputIssues.set(model, issue);
    return validateModel(model, { ...options, headerText });
  });
}
