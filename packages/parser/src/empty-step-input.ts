/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isSpaceByte } from './step-lexing.js';
import { IfcInputError } from './ifc-input-error.js';
import { inspectStepEnvelope, type StepEnvelope } from './step-envelope.js';
import { inspectStepEnvelopeSource } from './step-envelope-source.js';
import { isSourceBytes, type IfcSourceBytes } from './source-bytes-contract.js';

const PREFIX_CHUNK_BYTES = 64 * 1024;

function assertEnvelopeEntities(envelope: StepEnvelope, label = 'input'): void {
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
  assertEnvelopeEntities(inspectStepEnvelope(bytes), label);
}

/** Bounded-read form of {@link assertParsedEntities} for resident or blocked sources. */
export function assertParsedSourceEntities(
  store: { entityCount: number },
  input: Uint8Array | IfcSourceBytes,
  label = 'input',
): void {
  if (store.entityCount !== 0) return;
  const envelope = isSourceBytes(input) ? inspectStepEnvelopeSource(input) : inspectStepEnvelope(input);
  assertEnvelopeEntities(envelope, label);
}

function readRecoveryPrefix(input: Uint8Array | IfcSourceBytes): { length: number; lead: Uint8Array; headBytes: Uint8Array } {
  if (!isSourceBytes(input) || input.isResident) {
    const bytes = isSourceBytes(input) ? input.materialize() : input;
    let start = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
    while (start < bytes.length && isSpaceByte(bytes[start])) start++;
    return { length: bytes.length, lead: bytes, headBytes: bytes.subarray(start, start + 256) };
  }
  const length = input.byteLength;
  const lead = input.slice(0, Math.min(4, length));
  let pos = lead[0] === 0xef && lead[1] === 0xbb && lead[2] === 0xbf ? 3 : 0;
  while (pos < length) {
    const chunk = input.slice(pos, Math.min(length, pos + PREFIX_CHUNK_BYTES));
    if (!chunk.length) break;
    let i = 0;
    while (i < chunk.length && isSpaceByte(chunk[i])) i++;
    if (i < chunk.length) {
      const start = pos + i;
      return { length, lead, headBytes: input.slice(start, Math.min(length, start + 256)) };
    }
    pos += chunk.length;
  }
  return { length, lead, headBytes: new Uint8Array(0) };
}

/** The recovery APIs deliberately keep the empty store. Give callers the same
 * reason as the validating loader without loading archive support in a worker. */
export function warnEmptyRecovery(input: Uint8Array | IfcSourceBytes): void {
  try {
    const { length, lead, headBytes } = readRecoveryPrefix(input);
    if (!length) throw new IfcInputError('EMPTY_INPUT', 'input is empty (0 bytes)');
    if (lead[0] === 80 && lead[1] === 75 && lead[2] === 3 && lead[3] === 4) {
      throw new IfcInputError('INVALID_ARCHIVE', 'expected unwrapped STEP bytes, received a ZIP archive');
    }
    // Count the prefix from the first non-space so a split signature stays intact.
    const head = new TextDecoder().decode(new Uint8Array(headBytes));
    if (!head.includes('ISO-10303-21') && !head.trimStart().startsWith('/*') && head.trim()) {
      throw new IfcInputError('INVALID_STEP', 'input is not an IFC/STEP file');
    }
    assertParsedSourceEntities({ entityCount: 0 }, input);
  } catch (error) {
    if (!(error instanceof IfcInputError)) throw error;
    console.warn('[IfcParser] Recovered no entities: ' + error.message.replace(/\.$/, '') + '. Use parseModel for IFCZIP support and errors on invalid input.');
  }
}
