/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lightweight STEP/IFCZIP input validation entry point (`@ifc-lite/parser/step-input`).
 *
 * Kept free of `IfcParser`, generated schema tables, and `@ifc-lite/data` so
 * callers that hand validated raw STEP bytes straight to Rust exporters do not
 * pay to load the full TypeScript parser graph.
 */

import { IfcInputError, type IfcInputErrorCode } from './ifc-input-error.js';
import { unwrapIfcZipView } from './ifczip.js';
import { STEP_TRIVIA } from './step-trivia.js';
import { reportDamagedHeader, reportScanDiagnostics } from './scan-report.js';
import { inspectStepEnvelope } from './step-envelope.js';
import { StepTokenizer } from './tokenizer.js';

export { IfcInputError, type IfcInputErrorCode };

const STEP_START = new RegExp(`^${STEP_TRIVIA}ISO-10303-21${STEP_TRIVIA};`);

function decodeHeaderSnippet(bytes: Uint8Array): string {
  const head = bytes.subarray(0, Math.min(bytes.byteLength, 256));
  // SharedArrayBuffer views are rejected by TextDecoder.decode in browsers.
  const view = head.buffer instanceof ArrayBuffer ? head : new Uint8Array(head);
  return new TextDecoder('utf-8').decode(view);
}

async function validateStepEnvelope(
  input: Uint8Array | ArrayBuffer,
  label: string,
  options: { envelope?: 'complete' | 'signature' },
): Promise<{ bytes: Uint8Array; envelope?: { data: boolean; footer: boolean; dataContent: boolean } }> {
  let bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength === 0) {
    throw new IfcInputError('EMPTY_INPUT', `${label} is empty (0 bytes)`);
  }

  // Transparent .ifcZIP unwrap (issue #1494) — cheap magic-byte no-op for an
  // ordinary .ifc file.
  try {
    bytes = new Uint8Array(await unwrapIfcZipView(bytes));
  } catch (err) {
    throw new IfcInputError('INVALID_ARCHIVE', `${label}: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }

  const headerSnippet = decodeHeaderSnippet(bytes);
  const hasSignature = options.envelope === 'signature'
    ? headerSnippet.includes('ISO-10303-21') : STEP_START.test(headerSnippet);
  if (!hasSignature) {
    throw new IfcInputError('INVALID_STEP', `${label} is not a valid IFC/STEP file`);
  }

  if (options.envelope === 'signature') return { bytes };

  // A marker is meaningful only outside STEP strings/comments. Walk bytes so
  // even very large files need no full-size decoded allocation.
  const envelope = inspectStepEnvelope(bytes);
  if (!envelope.footer) {
    throw new IfcInputError(
      'TRUNCATED_STEP', `${label} is truncated: it starts like a STEP file but has no ` +
        `END-ISO-10303-21; terminator, so any entity count or schema read from it ` +
        `would describe only the part that arrived.`,
    );
  }

  if (!envelope.data) {
    throw new IfcInputError('MISSING_DATA', `${label} has no DATA section, so it contains no IFC entities.`);
  }

  return { bytes, envelope };
}

/** Validate a STEP envelope and unwrap IFCZIP. Signature mode preserves recovery loaders. Never exits the process. */
export async function validateStepInput(
  input: Uint8Array | ArrayBuffer,
  label = 'input',
  options: { envelope?: 'complete' | 'signature' } = {},
): Promise<Uint8Array> {
  return (await validateStepEnvelope(input, label, options)).bytes;
}

/**
 * Validate a STEP/IFCZIP input with the same acceptance and refusal contract as
 * `validateStepInput` + `parseColumnar` + `assertParsedEntities`, without
 * constructing a columnar store. The records are scanned to the end, because
 * `onDiagnostic` gets the same `scan:` and `schema:` lines as a parse gives: a
 * caller must hear that records are missing (#7610).
 */
export async function validateStepModelBytes(
  input: Uint8Array | ArrayBuffer,
  label = 'input',
  onDiagnostic?: (message: string) => void,
): Promise<Uint8Array> {
  const { bytes, envelope } = await validateStepEnvelope(input, label, {});
  const tokenizer = new StepTokenizer(bytes);
  let records = 0;
  for (const _ of tokenizer.scanEntitiesFast()) records++;
  reportScanDiagnostics('tokenizer', tokenizer.oversizedIdCount, tokenizer.malformedRecordCount, false, onDiagnostic);
  reportDamagedHeader(bytes, onDiagnostic);
  await reportDraftSchema(bytes, onDiagnostic);
  if (envelope?.dataContent && records === 0) {
    throw new IfcInputError(
      'MISSING_DATA',
      `${label} has no record the parser can read in its DATA section, so it contains no IFC entities.`,
    );
  }
  return bytes;
}

/** Loads the header reader only for the rare file whose first 256 KiB name an IFC 4.4 draft at all. */
async function reportDraftSchema(bytes: Uint8Array, onDiagnostic?: (message: string) => void): Promise<void> {
  const head = Uint8Array.from(bytes.subarray(0, 256 * 1024));
  if (!onDiagnostic || !/ifc4x4/i.test(new TextDecoder('latin1').decode(head))) return;
  const [{ parseSourceHeader }, { draftSchemaMessage, ifc4x4DraftIdentifier }] = await Promise.all([
    import('./source-header.js'), import('./schema-family.js'),
  ]);
  const draft = ifc4x4DraftIdentifier(parseSourceHeader(bytes));
  if (draft !== undefined) onDiagnostic(draftSchemaMessage(draft));
}

/**
 * Refuse a store parsed from `bytes` whose DATA section has content but no
 * entity. The tolerant parser skips records it cannot read, so a DATA section
 * of only `#1=garbage;` or a stray line parses to an empty store with no
 * diagnostic. An empty DATA section stays valid: an empty model (for example a
 * delta export with no changes) has nothing to misread. The byte walk runs only
 * for a store with no entity.
 */
export function assertParsedEntities(
  store: { entityCount: number },
  bytes: Uint8Array,
  label = 'input',
): void {
  if (store.entityCount !== 0) return;
  const envelope = inspectStepEnvelope(bytes);
  // A caller without validateStepInput's footer check (parseAuto, the delivery loader) can hold a file cut
  // off inside DATA, say mid-comment: it is not an empty model either.
  if (!envelope.footer) {
    throw new IfcInputError('TRUNCATED_STEP', `${label} is truncated: it has no END-ISO-10303-21; terminator, and no IFC entity was read from it.`);
  }
  if (!envelope.data) throw new IfcInputError('MISSING_DATA', `${label} has no DATA section, so it contains no IFC entities.`);
  if (envelope.dataContent) {
    throw new IfcInputError('MISSING_DATA', `${label} has no record the parser can read in its DATA section, so it contains no IFC entities.`);
  }
}
