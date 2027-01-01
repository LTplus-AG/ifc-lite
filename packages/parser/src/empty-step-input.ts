/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isSpaceByte } from './step-lexing.js';
import { IfcInputError } from './ifc-input-error.js';
import { inspectStepEnvelope } from './step-envelope.js';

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

/** The recovery APIs deliberately keep the empty store. Give callers the same
 * reason as the validating loader without loading archive support in a worker. */
export function warnEmptyRecovery(bytes: Uint8Array): void {
  try {
    if (!bytes.length) throw new IfcInputError('EMPTY_INPUT', 'input is empty (0 bytes)');
    if (bytes[0] === 80 && bytes[1] === 75 && bytes[2] === 3 && bytes[3] === 4) {
      throw new IfcInputError('INVALID_ARCHIVE', 'expected unwrapped STEP bytes, received a ZIP archive');
    }
    // Count the prefix from the first non-space so a split signature stays intact.
    let start = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
    while (start < bytes.length && isSpaceByte(bytes[start])) start++;
    const head = new TextDecoder().decode(new Uint8Array(bytes.subarray(start, start + 256)));
    if (!head.includes('ISO-10303-21') && !head.trimStart().startsWith('/*') && head.trim()) {
      throw new IfcInputError('INVALID_STEP', 'input is not an IFC/STEP file');
    }
    assertParsedEntities({ entityCount: 0 }, bytes);
  } catch (error) {
    if (!(error instanceof IfcInputError)) throw error;
    console.warn('[IfcParser] Recovered no entities: ' + error.message.replace(/\.$/, '') + '. Use parseModel for IFCZIP support and errors on invalid input.');
  }
}
