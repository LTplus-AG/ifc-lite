/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { lstatSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { InputError } from '../param/json-input.js';

// Track both the inode replaced by rename and the installed file. A later part may
// be a hard link to the old destination even though that link now has a different name.
function outputWriter(written: string[]) {
  const originals = new Map<string, string>();
  return (path: string, value: string): string => {
    const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    if (stat && !stat.isFile()) throw new InputError(`${path} is not a regular file`);
    if (stat?.ino) {
      const key = `${stat.dev}:${stat.ino}`;
      const prior = originals.get(key);
      if (prior) throw new InputError(`${path} and ${prior} name the same output file`);
      // After replacement, the next alias may be the only remaining link.
      if (stat.nlink > 1n) originals.set(key, path);
    }
    const dir = mkdtempSync(join(realpathSync.native(dirname(path)), '.ifcx-batch-'));
    try {
      const temp = join(dir, 'part');
      writeFileSync(temp, value, { flag: 'wx', mode: stat ? Number(stat.mode & 0o777n) : 0o666 });
      const installed = lstatSync(temp, { bigint: true });
      renameSync(temp, path);
      if (installed.ino) originals.set(`${installed.dev}:${installed.ino}`, path);
      written.push(path);
      return path;
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  };
}

// Each replacement is atomic. A failed later write must identify files already installed.
export function withOutputWriter<T>(written: string[], run: (write: ReturnType<typeof outputWriter>) => T): T {
  try {
    return run(outputWriter(written));
  } catch (error) {
    const completed = written.length ? `\nWritten before that: ${written.join(', ')}` : '';
    if (error instanceof InputError || (error instanceof Error && 'code' in error)) {
      throw new InputError(error.message + completed);
    }
    throw error;
  }
}
