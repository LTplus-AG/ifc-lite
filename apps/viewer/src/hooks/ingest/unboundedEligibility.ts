/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readPerfFlag } from '../../lib/perf/flags.js';

interface Candidate {
  file?: File;
  primary: boolean;
  exact: boolean;
  merging: boolean;
  overlays: boolean;
}

/** The experimental path applies only to a standalone local STEP model. */
export function wantsLocalStreaming(input: Candidate, flag = readPerfFlag('unbounded')): boolean {
  const { file, primary, exact, merging, overlays } = input;
  return !!file?.size && /\.ifc$/i.test(file.name) && primary && exact && !merging && !overlays &&
    (flag === true || flag === 'true' || flag === 1 || flag === '1');
}
