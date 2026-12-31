/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * @ifc-lite/validate/rattle: runs the formally verified Rattle programs on an
 * IFC file. Runs natively on Linux x64 and cross-platform on macOS/Windows via
 * Docker (`--rattle-docker` / `IFC_LITE_RATTLE_DOCKER`). The package's other
 * entries stay free of Node built-ins and never import this one.
 *
 * The proofs cover each program from the file's bytes to its report. Starting
 * the programs, naming their numbered rules and writing messages happens here,
 * in ordinary TypeScript.
 */

export { compareWithJsValidator, type ValidatorComparison } from './compare.js';
export {
  buildDockerRunArgs, createDockerRunner, DEFAULT_RATTLE_DOCKER_IMAGE, RATTLE_DOCKER_BIN_DIR,
  resolveDockerImage, runDockerProgram, validateDockerImageRef,
  type DockerSpawnFn, type DockerTransportOptions,
} from './docker.js';
export {
  defaultRattleCacheDir, locateRattleBinaries, RATTLE_BINARIES, RATTLE_BUNDLES, RATTLE_PLATFORM_PACKAGE,
  type RattleBinaries, type RattleBinaryName, type RattleBundleName, type RattleHost, type RattleLocationSource,
} from './locate.js';
export {
  installRattleBinaries, parseSha256Sums, RattleIntegrityError, verifyRattleManifest,
  type InstallRattleOptions, type InstallRattleResult, type RattleManifestEntry,
  type RattleManifestVerification, type VerifyRattleManifestOptions,
} from './manifest.js';
export type { OrdinaryChecks } from './ordinary.js';
export type { SourceSpan } from './protocol.js';
export type { RattleCheck, RattleFinding } from './source-index.js';
export {
  RattleExecutionError, RattleUnavailableError, validateWithRattle,
  type RattleAttestation, type RattleCheckStatus, type RattleOptions, type RattleTransport, type RattleValidationReport,
} from './validate.js';
