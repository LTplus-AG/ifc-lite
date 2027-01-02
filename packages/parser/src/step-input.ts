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

import { OPEN_FILE_REASONS, sourceAmbiguity } from '@ifc-lite/encoding';
import { IfcInputError, type IfcInputErrorCode } from './ifc-input-error.js';
import { unwrapIfcZipView } from './ifczip.js';
import { STEP_TRIVIA } from './step-trivia.js';
import { readHeader } from './step-header-quotes.js';
import { inspectStepEnvelope, inspectStepEnvelopeSource } from './step-envelope.js';
import { isPageQuoteOperand } from './step-lexing.js';
import { StepTokenizer } from './tokenizer.js';
export {
  getModelNotEvaluated,
  getUnreadRecords,
  type NotEvaluatedEntry,
  type UnreadRecord,
} from './unread-records.js';

import { assertParsedEntities as assertParsedBytesEntities } from './empty-step-input.js';
export { IfcInputError, type IfcInputErrorCode };

// Fall back to the full parser before reaching V8's Set limit on unordered input.
const MAX_TRACKED_IDS = 16_777_215;
const LATIN1 = new TextDecoder('latin1');
const STEP_START = new RegExp(`^${STEP_TRIVIA}ISO-10303-21${STEP_TRIVIA};`);

function decodeHeaderSnippet(bytes: Uint8Array): string {
  const head = bytes.subarray(0, Math.min(bytes.byteLength, 256));
  // SharedArrayBuffer views are rejected by TextDecoder.decode in browsers.
  const view = head.buffer instanceof ArrayBuffer ? head : new Uint8Array(head);
  return new TextDecoder('utf-8').decode(view);
}

/** Validate a STEP envelope and unwrap IFCZIP. Signature mode preserves recovery loaders. Never exits the process. */
export async function validateStepInput(
  input: Uint8Array | ArrayBuffer,
  label = 'input',
  options: { envelope?: 'complete' | 'signature' } = {},
): Promise<Uint8Array> {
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

  if (options.envelope === 'signature') return bytes;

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

  return bytes;
}

/**
 * The STEP bytes of a model that a full parse would accept without a word, or
 * `undefined` when it might refuse the input or report something about it.
 *
 * For callers that only hand the bytes on. A model this function is not sure
 * about belongs in the full parser, which then says what is wrong (#7610). So a
 * doubt costs time, never a message. Every record is scanned.
 */
export async function plainStepModelBytes(input: Uint8Array | ArrayBuffer): Promise<Uint8Array | undefined> {
  let bytes: Uint8Array;
  try {
    bytes = await validateStepInput(input);
  } catch (error) {
    if (error instanceof IfcInputError) return undefined;
    throw error;
  }
  if (readHeader(bytes) === 'damaged' || !namesPlainSchema(bytes)) return undefined;
  const tokenizer = new StepTokenizer(bytes);
  let start = -1;
  let prevId = -1;
  let seenIds: Set<number> | undefined;
  for (const { expressId, offset } of tokenizer.scanEntitiesFast()) {
    if (seenIds === undefined && expressId <= prevId) {
      if (expressId === prevId) return undefined;
      seenIds = new Set<number>();
      for (const prior of new StepTokenizer(bytes).scanEntitiesFast()) {
        if (prior.offset >= offset) break;
        if (seenIds.size >= MAX_TRACKED_IDS) return undefined;
        seenIds.add(prior.expressId);
      }
    }
    if (seenIds !== undefined) {
      if (seenIds.size >= MAX_TRACKED_IDS || seenIds.has(expressId)) return undefined;
      seenIds.add(expressId);
    } else {
      prevId = expressId;
    }
    if (start >= 0 && mayBeRefused(bytes, start, offset)) return undefined;
    start = offset;
  }
  // No record at all: an empty model or an unreadable one, which the parser tells apart.
  if (start < 0 || mayBeRefused(bytes, start, bytes.byteLength)) return undefined;
  return tokenizer.oversizedIdCount > 0 || tokenizer.malformedRecordCount > 0 ? undefined : bytes;
}

const PLAIN_SCHEMA = /^FILE_SCHEMA\s*\(\s*\(\s*'(?:IFC2X3|IFC4|IFC4X3|IFC4X3_ADD2)'\s*\)\s*\)\s*;/;

/** One FILE_SCHEMA in any spelling, outside comments, naming a released schema without escapes. */
function namesPlainSchema(bytes: Uint8Array): boolean {
  const head = LATIN1.decode(bytes.slice(0, 256 * 1024));
  const found = [...head.matchAll(/FILE_SCHEMA/gi)];
  if (found.length !== 1) return false;
  const at = found[0].index;
  if (/\w/.test(head.charAt(at - 1))) return false;
  const comment = head.lastIndexOf('/*', at);
  const outside = comment < 0 || head.lastIndexOf('*/', at) >= comment + 2;
  return outside && PLAIN_SCHEMA.test(head.slice(at, at + 200));
}

/**
 * Whether the record between two offsets might be refused for its width
 * (`stepRecordWidthRefusal`: 256 attributes, 2 ** 24 values) or reported for
 * its depth (`parseAttributeValue`: 100 levels). Comments count as a doubt, and
 * so do a quote that does not start a value, which opens no string there, and
 * the `\S\'` of a string, which does not close it.
 */
function mayBeRefused(bytes: Uint8Array, start: number, end: number): boolean {
  if (end - start < 200) return false; // too short for either
  if (end - start >= 2 ** 24) return true;
  let depth = 0;
  let separators = 0;
  let before = 0; // the last byte that is not blank
  for (let i = start; i < end; i++) {
    const c = bytes[i];
    if (c <= 0x20) continue;
    if (c === 0x27 /* ' */) {
      // A doubled quote closes one string and opens the next.
      if (before !== 0x28 && before !== 0x2c && bytes[i - 1] !== 0x27) return true;
      i = bytes.indexOf(0x27, i + 1);
      if (i < 0 || i >= end || isPageQuoteOperand(bytes, i)) return true;
    } else if (c === 0x28 /* ( */) {
      if (++depth > 100) return true;
    } else if (c === 0x29 /* ) */) {
      if (--depth === 0) return false;
    } else if (c === 0x2c /* , */) {
      if (depth === 1 && ++separators >= 256) return true;
    } else if (c === 0x2f /* / */) {
      return true;
    }
    before = c;
  }
  return true;
}

/**
 * Before evaluating a parsed model, refuse ONLY when nothing reliable can be read:
 * whole-file STEP ambiguity (page-quote escape, slash-star-slash, NUL bytes), a missing or broken STEP
 * envelope, a non-empty DATA section with 0 parsed entities, or a non-empty STEP
 * store that dropped its retained source bytes.
 *
 * Partial-read diagnostics (`scanWarnings` / `unreadRecords`) do NOT throw here;
 * callers surface them gently via `getUnreadRecords` / `getModelNotEvaluated`.
 */
export function assertParsedEntities(
  store: {
    entityCount: number;
    source: Parameters<typeof sourceAmbiguity>[0];
    sourceKind?: 'step' | 'tabular';
    scanWarnings?: readonly string[];
  },
  mode: 'check',
): void;
/**
 * Refuse a store parsed from `bytes` whose DATA section has content but no
 * entity. The tolerant parser skips records it cannot read, so a DATA section
 * of only `#1=garbage;` or a stray line parses to an empty store with no
 * diagnostic. An empty DATA section stays valid: an empty model (for example a
 * delta export with no changes) has nothing to misread. The byte walk runs only
 * for a store with no entity.
 */
export function assertParsedEntities(store: { entityCount: number }, bytes: Uint8Array, label?: string): void;
export function assertParsedEntities(
  store: {
    entityCount: number;
    source?: Parameters<typeof sourceAmbiguity>[0];
    sourceKind?: 'step' | 'tabular';
    scanWarnings?: readonly string[];
  },
  bytes: Uint8Array | 'check',
  label = 'input',
): void {
  if (bytes === 'check') {
    if (store.sourceKind === 'step' && store.entityCount > 0 && store.source?.byteLength === 0) {
      throw new IfcInputError('MISSING_DATA', 'NOT EVALUATED: The model has no retained STEP source bytes to check.');
    }
    const ambiguity = store.sourceKind === 'tabular' || !store.source
      ? undefined
      : sourceAmbiguity(store.source, store.sourceKind === 'step' ? { step: true } : undefined);
    if (ambiguity) {
      throw new IfcInputError('MISSING_DATA', `NOT EVALUATED: ${OPEN_FILE_REASONS[ambiguity]}`);
    }
    if (store.sourceKind === 'step' && store.source && (store.source.byteLength ?? 0) > 0) {
      const envelope = inspectStepEnvelopeSource(store.source);
      if (envelope) {
        if (!envelope.footer) {
          throw new IfcInputError(
            'TRUNCATED_STEP',
            'NOT EVALUATED: The model is truncated: it has no END-ISO-10303-21; terminator, so any check would describe only the part that arrived.',
          );
        }
        if (!envelope.data) {
          throw new IfcInputError('MISSING_DATA', 'NOT EVALUATED: The model has no DATA section, so it contains no IFC entities.');
        }
        if (store.entityCount === 0 && envelope.dataContent) {
          throw new IfcInputError('MISSING_DATA', 'NOT EVALUATED: The model has no record the parser can read in its DATA section, so it contains no IFC entities.');
        }
      }
    }
    return;
  }
  assertParsedBytesEntities(store, bytes, label);
}
