/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { WASM_SOURCE_BYTE_LIMIT } from '@ifc-lite/parser';
import { readPerfFlag } from '../../lib/perf/flags.js';

/** Minimum local STEP size eligible for the optional PostHog `perf-unbounded` rollout (`500mib`). */
export const UNBOUNDED_POSTHOG_MIN_BYTES = 500 * 1024 * 1024;

const FORCE_ALL_VALUES: readonly unknown[] = [true, 'true', 1, '1'];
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
 * - Default (`false` / unset): auto-routes only at `>= 2 GiB` (`WASM_SOURCE_BYTE_LIMIT`).
 * - PostHog variant `'500mib'` (or `'500mb'`): opts in `500 MiB .. < 2 GiB` while keeping `< 500 MiB` on the full-edit loader.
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
  return ROLLOUT_500MIB_VALUES.includes(normalized) && file.size >= UNBOUNDED_POSTHOG_MIN_BYTES;
};
