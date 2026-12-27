/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * @ifc-lite/validate/rattle: runs the formally verified Rattle programs on an
 * IFC file. Node on Linux x64 only; the package's other entries stay free of
 * Node built-ins and never import this one.
 *
 * The proofs cover each program from the file's bytes to its report. Starting
 * the programs, naming their numbered rules and writing messages happens here,
 * in ordinary TypeScript.
 */

export { compareWithJsValidator, type ValidatorComparison } from './compare.js';
export { locateRattleBinaries, type RattleBinaries, type RattleBinaryName, type RattleHost } from './locate.js';
export type { SourceSpan } from './protocol.js';
export type { RattleCheck, RattleFinding } from './source-index.js';
export {
  RattleExecutionError, RattleUnavailableError, validateWithRattle,
  type RattleAttestation, type RattleCheckStatus, type RattleOptions, type RattleValidationReport,
} from './validate.js';
