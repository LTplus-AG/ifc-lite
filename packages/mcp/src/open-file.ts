/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { constants } from 'node:fs';
import { open, stat } from 'node:fs/promises';

/** Which file on disk was opened, whatever is at its path later. */
export interface FileIdentity { readonly dev: bigint; readonly ino: bigint }

/**
 * Read the regular file at the real path `canonical`, and say which file that was. An error calls it `shown`.
 *
 * Refuse special files before opening them: opening a device can have side effects, and a FIFO with no writer blocks.
 * Then open without blocking and without following a symlink swapped in since realpath, and check the opened
 * descriptor again in case the path changed in between.
 */
export async function readRegularFile(canonical: string, shown: string): Promise<{ bytes: Buffer; opened: FileIdentity }> {
  if (!(await stat(canonical)).isFile()) throw new Error(`Path '${shown}' is not a regular file`);
  const handle = await open(canonical, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
  try {
    const info = await handle.stat({ bigint: true });
    if (!info.isFile()) throw new Error(`Path '${shown}' is not a regular file`);
    return { bytes: await handle.readFile(), opened: { dev: info.dev, ino: info.ino } };
  } finally {
    await handle.close();
  }
}
