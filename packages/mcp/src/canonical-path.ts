/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The file system questions `safe-path.ts` asks: where a path really is, and what stands there. */

import { lstat, realpath, stat } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { ToolErrorCode, ToolExecutionError } from './errors.js';

export type PathMode = 'read' | 'write';

/** Missing files have no identity; other filesystem failures must propagate. */
async function entryIfPresent(path: string, follow: boolean) {
  try {
    return follow ? await stat(path, { bigint: true }) : await lstat(path, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return undefined;
  }
}
export const statIfPresent = (path: string) => entryIfPresent(path, true);
export const lstatIfPresent = (path: string) => entryIfPresent(path, false);

/** The real path of `p`. With `write` it may not exist yet: then the real path of its closest existing ancestor, plus the rest. */
export async function canonicalise(p: string, mode: PathMode): Promise<string> {
  try {
    return await realpath(p);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  if (mode === 'read') {
    throw new ToolExecutionError({
      code: ToolErrorCode.INVALID_INPUT,
      message: `Path '${p}' does not exist`,
      details: { reason: 'missing' },
    });
  }
  // Write target: walk up until we find an existing ancestor, realpath it,
  // then reattach the missing tail. This catches symlinks anywhere along
  // the existing portion of the path. We use basename() for each segment
  // so the logic stays correct when an ancestor is the filesystem root
  // (where slice-by-length arithmetic would be off by one).
  let cursor = dirname(p);
  const tail: string[] = [basename(p)];
  while (true) {
    try {
      const real = await realpath(cursor);
      return resolve(real, ...tail);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    const parent = dirname(cursor);
    if (parent === cursor) {
      throw new ToolExecutionError({
        code: ToolErrorCode.INVALID_INPUT,
        message: `Path '${p}' has no existing ancestor`,
      });
    }
    tail.unshift(basename(cursor));
    cursor = parent;
  }
}
