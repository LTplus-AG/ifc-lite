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
  /** Disable optional < 2 GiB default streaming (e.g., when restoring a multi-model federation). */
  allowOptional?: boolean;
}

export type LocalStreamingMode = 'off' | 'optional' | 'mandatory';

/**
 * Standalone local STEP only.
 * - `>= 2 GiB` (`WASM_SOURCE_BYTE_LIMIT`) or explicit `?perf.unbounded=1`: `'mandatory'`.
 * - Default (unset / `null` / `'500mib'`) for `500 MiB .. < 2 GiB`: `'optional'` (falls back
 *   to standard local admission when WebGPU/OPFS/quota is unavailable, and skipped during
 *   multi-model federation restoration).
 * - Explicit kill switch (`false` / `'false'` / `0` / `'0'`): `'off'` below 2 GiB.
 */
export const localStreamingMode = (
  { file, primary, exact, merging, overlays, allowOptional = true }: Candidate,
  flag = readPerfFlag('unbounded'),
): LocalStreamingMode => {
  if (!file?.size || !/\.ifc$/i.test(file.name) || !primary || !exact || merging || overlays) {
    return 'off';
  }
  if (file.size >= WASM_SOURCE_BYTE_LIMIT || FORCE_ALL_VALUES.includes(flag)) {
    return 'mandatory';
  }
  if (!allowOptional) return 'off';
  const normalized = typeof flag === 'string' ? flag.trim().toLowerCase() : flag;
  if (OPT_OUT_VALUES.includes(normalized)) return 'off';
  if (normalized === undefined || normalized === null || normalized === '' || ROLLOUT_500MIB_VALUES.includes(normalized)) {
    return file.size >= UNBOUNDED_POSTHOG_MIN_BYTES ? 'optional' : 'off';
  }
  return 'off';
};

export const wantsLocalStreaming = (
  candidate: Candidate,
  flag = readPerfFlag('unbounded'),
): boolean => localStreamingMode(candidate, flag) !== 'off';
