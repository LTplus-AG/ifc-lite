/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { linkSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { exportCommand } from './export.js';
import { exportKernel } from './export-retained.js';

describe('export refuses an output that is the input (#13652)', () => {
  it.each(['--out', '--retained-report'])('refuses %s as a symlink or hard link to the input, before reading it', async (flag) => {
    const dir = mkdtempSync(join(tmpdir(), 'ifc-lite-export-out-'));
    const input = join(dir, 'model.ifc');
    writeFileSync(input, 'ISO-10303-21;');
    symlinkSync(input, join(dir, 'sym.obj'));
    linkSync(input, join(dir, 'hard.obj'));
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit'); });
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      for (const out of [join(dir, 'sym.obj'), join(dir, 'hard.obj')]) {
        await expect(exportCommand([input, '--format', 'obj', flag, out])).rejects.toThrow('exit');
        expect(stderr.mock.calls.join('\n')).toContain(`${flag} ${out} is the input model`);
      }
      expect(readFileSync(input, 'utf8')).toBe('ISO-10303-21;');
    } finally {
      exit.mockRestore();
      stderr.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses a retained OBJ and report that are one file through a link', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ifc-lite-retained-out-'));
    try {
      writeFileSync(join(dir, 'out.obj'), '');
      symlinkSync(join(dir, 'out.obj'), join(dir, 'report.json'));
      const args = ['m.ifc', '--format', 'obj', '--kernel', 'retained', '--out', join(dir, 'out.obj'), '--retained-report', join(dir, 'report.json')];
      await expect(exportKernel(args, 'obj')).rejects.toThrow('OBJ and retained report must have different paths');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
