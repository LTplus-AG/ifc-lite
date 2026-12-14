/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { WASM_SOURCE_BYTE_LIMIT } from '@ifc-lite/parser';
import { readPerfFlag } from '../../lib/perf/flags.js';

interface Candidate {
  file?: File;
  primary: boolean;
  exact: boolean;
  merging: boolean;
  overlays: boolean;
}

/** Standalone local STEP only. The rollout flag governs files the ordinary loader can accept. */
export const wantsLocalStreaming = (
  { file, primary, exact, merging, overlays }: Candidate, flag = readPerfFlag('unbounded'),
): boolean =>
  !!file?.size && /\.ifc$/i.test(file.name) && primary && exact && !merging && !overlays &&
  (file.size >= WASM_SOURCE_BYTE_LIMIT || ([true, 'true', 1, '1'] as readonly unknown[]).includes(flag));
