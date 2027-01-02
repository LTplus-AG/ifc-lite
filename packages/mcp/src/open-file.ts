/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { constants } from 'node:fs';
import { lstat, open, type FileHandle } from 'node:fs/promises';

/** Which file on disk was opened, whatever is at its path later. */
export interface FileIdentity { readonly dev: bigint; readonly ino: bigint }

/**
 * Inspect a regular file without following a final symlink. An error calls it `shown`.
 *
 * Refuse special files before opening them: opening a device can have side effects, and a FIFO with no writer blocks.
 * Then open without blocking and without following a symlink swapped in since realpath, and check the opened
 * descriptor again in case the path changed in between.
 */
async function withRegularFile<T>(
  path: string, shown: string, inspect: (handle: FileHandle, opened: FileIdentity) => Promise<T> | T,
): Promise<T> {
  if (!(await lstat(path)).isFile()) throw new Error(`Path '${shown}' is not a regular file`);
  const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
  try {
    const info = await handle.stat({ bigint: true });
    if (!info.isFile()) throw new Error(`Path '${shown}' is not a regular file`);
    return await inspect(handle, { dev: info.dev, ino: info.ino });
  } finally {
    await handle.close();
  }
}

export function regularFileIdentity(path: string): Promise<FileIdentity> {
  return withRegularFile(path, path, (_, opened) => opened);
}

/** Compare the open descriptor with the original before reading any bytes. */
export function readRegularFile(path: string, shown: string, original?: FileIdentity): Promise<{ bytes: Buffer; opened: FileIdentity }> {
  return withRegularFile(path, shown, async (handle, opened) => {
    if (original && (original.dev !== opened.dev || original.ino !== opened.ino)) {
      throw new Error(`Path '${shown}' no longer refers to the original file`);
    }
    return { bytes: await handle.readFile(), opened };
  });
}
