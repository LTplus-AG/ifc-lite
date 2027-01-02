/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

export { decodeIfcString, encodeIfcString } from './ifc-string.js';
export { decodeStepStringLiteral } from './step-string-literal.js';
export { isStepPageQuoteOperand, stepStringLiteralEnd } from './step-string-end.js';
export { AMBIGUITY_REASONS, OPEN_FILE_REASONS, ambiguityOf, sourceAmbiguity, type Ambiguity } from './step-ambiguity.js';
export { splitStepTopLevel } from './step-top-level-split.js';
export { stepRecordWidthRefusal } from './step-record-width.js';
export {
  uuidToIfcGuid,
  ifcGuidToUuid,
  generateIfcGuid,
  generateUuid,
  isValidIfcGuid,
  isValidUuid,
} from './guid.js';
export type { RandomSource } from './guid.js';
export { uuidFromSeed } from './deterministic-uuid.js';
export { uuidV5 } from './uuid-v5.js';
export { isWhollyNumeric, numberUnlessBlank } from './numeric-literal.js';
export { parsePropertyValue } from './property-value.js';
export type { ParsedPropertyValue } from './property-value.js';
