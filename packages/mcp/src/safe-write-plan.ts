/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { BigIntStats } from 'node:fs';
import { basename, dirname, relative, sep } from 'node:path';
import { ToolErrorCode, ToolExecutionError } from './errors.js';

export interface SafeWritePlan {
  readonly path: string;
  readonly anchor: string;
  readonly anchorDev: string;
  readonly anchorIno: string;
  readonly parentSegments: readonly string[];
  readonly leaf: string;
  /** The allowed root is the target file itself, so its folder is not allowed. */
  readonly fileRoot?: boolean;
  readonly expectedTarget:
    | { readonly exists: false }
    | { readonly exists: true; readonly dev: string; readonly ino: string };
}

export function buildSafeWritePlan(
  path: string,
  anchor: string,
  anchorStat: BigIntStats,
  target: BigIntStats | undefined,
): SafeWritePlan {
  const parentRelative = relative(anchor, dirname(path));
  if (parentRelative === '..' || parentRelative.startsWith(`..${sep}`)) {
    throw new ToolExecutionError({
      code: ToolErrorCode.PERMISSION_DENIED,
      message: `Output path '${path}' cannot be reached beneath its allowed root.`,
      details: { reason: 'unanchored-target' },
    });
  }
  return {
    path,
    anchor,
    anchorDev: String(anchorStat.dev),
    anchorIno: String(anchorStat.ino),
    parentSegments: parentRelative === '' ? [] : parentRelative.split(sep),
    leaf: basename(path),
    expectedTarget: target
      ? { exists: true, dev: String(target.dev), ino: String(target.ino) }
      : { exists: false },
  };
}
