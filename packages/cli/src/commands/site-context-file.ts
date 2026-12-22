/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { open, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { constants } from 'node:fs';

/** Bound allocation and actual reads; NONBLOCK prevents a FIFO from hanging before fstat. */
export async function readBoundedContextFile(path: string, maxBytes: number, label: string): Promise<Buffer> {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw new RangeError(`${label} requires a regular local file`);
    if (stat.size > maxBytes) throw new RangeError(`${label} input exceeds the ${maxBytes / 1024 / 1024} MiB limit`);
    const bytes = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset !== stat.size) throw new RangeError(`${label} input changed while reading`);
    return bytes.subarray(0, offset);
  } finally { await file.close(); }
}


/** Refuse aliases of the source before loading a parser or creating an output. `option` is the flag that named `output`. */
export async function assertDistinctContextOutput(input: string, output: string, option = '--out'): Promise<void> {
  if (resolve(input) === resolve(output)) throw new RangeError(`${option} must not overwrite the import input`);
  const inputStat = await stat(input);
  try {
    const outputStat = await stat(output);
    if (inputStat.dev === outputStat.dev && inputStat.ino === outputStat.ino) {
      throw new RangeError(`${option} must not overwrite the import input (same file or link)`);
    }
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    // A missing output does not alias the existing input; creation is checked again below.
  }
}

/** Open without truncation and verify the destination handle before replacing its contents. `option` is the flag that named `output`. */
export async function writeDistinctContextOutput(input: string, output: string, bytes: Uint8Array, otherOutput?: string, option = '--out'): Promise<void> {
  if (resolve(input) === resolve(output)) throw new RangeError(`${option} must not overwrite the import input`);
  const inputStat = await stat(input);
  const file = await open(output, constants.O_WRONLY | constants.O_CREAT | constants.O_NONBLOCK, 0o666);
  try {
    const outputStat = await file.stat();
    if (!outputStat.isFile()) throw new RangeError(`${option} requires a regular local file`);
    if (inputStat.dev === outputStat.dev && inputStat.ino === outputStat.ino) {
      throw new RangeError(`${option} must not overwrite the import input (same file or link)`);
    }
    if (otherOutput !== undefined) {
      // Opening without truncation also exposes aliases through a previously dangling link.
      const other = await stat(otherOutput).catch((error: unknown) => {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
        throw error;
      });
      if (other && other.dev === outputStat.dev && other.ino === outputStat.ino) {
        throw new RangeError('--out-landxml must be distinct from --out');
      }
    }
    await file.truncate(0);
    await file.writeFile(bytes);
  } finally { await file.close(); }
}
