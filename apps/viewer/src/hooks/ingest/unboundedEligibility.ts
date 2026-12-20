/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { WASM_SOURCE_BYTE_LIMIT } from '@ifc-lite/parser';
import { readPerfFlag } from '../../lib/perf/flags.js';

/** Minimum local STEP size streamed by default (and via `?perf.unbounded=500mib`). */
export const UNBOUNDED_POSTHOG_MIN_BYTES = 500 * 1024 * 1024;

const FORCE_ALL_VALUES: readonly unknown[] = [true, 'true', 1, '1'];
const OPT_OUT_VALUES: readonly unknown[] = [false, 'false', 0, '0'];
const ROLLOUT_500MIB_VALUES: readonly unknown[] = ['500mib', '500mb', '500m'];

interface Candidate {
  file?: File;
  primary: boolean;
  exact: boolean;
  merging: boolean;
  overlays: boolean;
}

/**
 * Standalone local STEP only.
 * - Default (unset / `null` / `'500mib'`): auto-routes at `>= 500 MiB` so 1 GB+
 *   models stay well below 2.5 GB RAM on 8 GB laptops while `< 500 MiB` keeps
 *   the full-edit loader.
 * - Explicit kill switch (`false` / `'false'` / `0` / `'0'`): keeps `500 MiB .. < 2 GiB`
 *   on the full-edit loader; `>= 2 GiB` (`WASM_SOURCE_BYTE_LIMIT`) remains mandatory.
 * - Explicit override (`true` / `'1'`): forces streaming at any size (e.g. `?perf.unbounded=1`).
 */
export const wantsLocalStreaming = (
  { file, primary, exact, merging, overlays }: Candidate,
  flag = readPerfFlag('unbounded'),
): boolean => {
  if (!file?.size || !/\.ifc$/i.test(file.name) || !primary || !exact || merging || overlays) {
    return false;
  }
  if (file.size >= WASM_SOURCE_BYTE_LIMIT || FORCE_ALL_VALUES.includes(flag)) {
    return true;
  }
  const normalized = typeof flag === 'string' ? flag.trim().toLowerCase() : flag;
  if (OPT_OUT_VALUES.includes(normalized)) return false;
  if (normalized === undefined || normalized === null || normalized === '' || ROLLOUT_500MIB_VALUES.includes(normalized)) {
    return file.size >= UNBOUNDED_POSTHOG_MIN_BYTES;
  }
  return false;
};
