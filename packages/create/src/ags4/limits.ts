/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Input limits for AGS 4 parsing and conversion.
 *
 * Every bound is checked eagerly so oversized files or tables fail with a
 * named `Ags4Error('LIMIT_EXCEEDED', ...)` before allocating unbounded memory.
 */

import { Ags4Error, type Ags4Limits } from './types.js';

/** Default input bounds for AGS 4 files. */
export const DEFAULT_AGS4_LIMITS: Readonly<Ags4Limits> = Object.freeze({
  maxBytes: 50 * 1024 * 1024,
  maxLines: 500_000,
  maxGroups: 500,
  maxColumnsPerGroup: 256,
  maxRowsPerGroup: 200_000,
  maxTotalRows: 500_000,
  maxBoreholes: 25_000,
  maxFieldLength: 65_536,
});

const LIMIT_KEYS: readonly (keyof Ags4Limits)[] = [
  'maxBytes',
  'maxLines',
  'maxGroups',
  'maxColumnsPerGroup',
  'maxRowsPerGroup',
  'maxTotalRows',
  'maxBoreholes',
  'maxFieldLength',
];

/** Merge caller-supplied limit overrides with defaults and validate each value. */
export function resolveAgs4Limits(overrides?: Partial<Ags4Limits>): Ags4Limits {
  if (!overrides) return { ...DEFAULT_AGS4_LIMITS };
  const resolved: Ags4Limits = { ...DEFAULT_AGS4_LIMITS };
  for (const key of LIMIT_KEYS) {
    const candidate = overrides[key];
    if (candidate === undefined) continue;
    if (!Number.isInteger(candidate) || candidate <= 0) {
      throw new Ags4Error(
        'INVALID_OPTION',
        `AGS 4 limit "${key}" must be a positive integer (got ${String(candidate)})`,
      );
    }
    resolved[key] = candidate;
  }
  return resolved;
}
