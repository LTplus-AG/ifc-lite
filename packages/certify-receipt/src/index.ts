/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Types and the platform-independent parts. Signing is in `./node`, verification in `./node` and `./browser`. */

export { canonicalize } from './jcs.js';
export { parsePublicKeys } from './keys.js';
export { parseReceipt, ReceiptFormatError } from './parse.js';
export * from './types.js';
export type { StepResult, VerifyOptions, VerifyResult } from './verify.js';
