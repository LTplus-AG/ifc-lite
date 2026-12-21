#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The ifcx-param slice contracts alone, for the CI job that runs on every PR.
 * `pnpm test:wasm-contract` runs them with the rest of the suite and skips them
 * when the payload is not built; here a missing payload is a failure (#14214).
 */
import { runIfcxParamSliceContracts } from './lib/wasm-ifcx-param-slice-contracts.mjs';
import { createContractRunner } from './wasm-contract/harness.mjs';

const { test, skip, drainAndFinish } = createContractRunner();
runIfcxParamSliceContracts(test, skip);
const { passed, skipped, exitCode } = await drainAndFinish({ minExecuted: 1 });
console.log(`${passed} passed, ${skipped} skipped`);
process.exitCode = skipped > 0 ? 1 : exitCode;
