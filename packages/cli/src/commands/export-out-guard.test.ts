/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exportCommand } from './export.js';
import { exportKernel } from './export-retained.js';

describe('export refuses an output that is the input (#13652)', () => {
  // No engine, so a retained export that passes the path check still rejects, for a known reason.
  beforeEach(() => vi.stubEnv('IFCLITE_RETAINED_ENGINE', ''));
  afterEach(() => vi.unstubAllEnvs());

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

  it('refuses the input path itself as --out, including an in-place IFC export', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ifc-lite-export-same-'));
    const input = join(dir, 'model.ifc');
    writeFileSync(input, 'ISO-10303-21;');
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit'); });
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      await expect(exportCommand([input, '--format', 'ifc', '--out', input])).rejects.toThrow('exit');
      expect(stderr.mock.calls.join('\n')).toContain(`--out ${input} is the input model`);
      expect(readFileSync(input, 'utf8')).toBe('ISO-10303-21;');
    } finally {
      exit.mockRestore();
      stderr.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('judges dir-link/../name by where the link leads, not by the spelling', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ifc-lite-export-dotdot-'));
    try {
      writeFileSync(join(dir, 'model.ifc'), 'ISO-10303-21;');
      mkdirSync(join(dir, 'other', 'sub'), { recursive: true });
      writeFileSync(join(dir, 'other', 'model.ifc'), 'other');
      symlinkSync(join(dir, 'other', 'sub'), join(dir, 'jump'));
      // jump/../model.ifc is other/model.ifc, a different file: allowed.
      const args = ['m.ifc', '--format', 'obj', '--kernel', 'retained', '--out', join(dir, 'model.ifc'), '--retained-report', `${join(dir, 'jump')}/../model.ifc`];
      await expect(exportKernel(args, 'obj')).rejects.toThrow('Retained export requires --retained-engine');
      // Not yet created, so judged by the real parent: jump/../new.obj is other/new.obj.
      const fresh = ['m.ifc', '--format', 'obj', '--kernel', 'retained', '--out', join(dir, 'other', 'new.obj'), '--retained-report', `${join(dir, 'jump')}/../new.obj`];
      await expect(exportKernel(fresh, 'obj')).rejects.toThrow('OBJ and retained report must have different paths');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('treats - as a file: the writers never map it to stdout, so a - linked to the input is refused', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ifc-lite-export-dash-'));
    const cwd = process.cwd();
    try {
      writeFileSync(join(dir, 'model.ifc'), 'ISO-10303-21;');
      linkSync(join(dir, 'model.ifc'), join(dir, '-'));
      process.chdir(dir);
      const args = ['m.ifc', '--format', 'obj', '--kernel', 'retained', '--out', 'model.ifc', '--retained-report', '-'];
      await expect(exportKernel(args, 'obj')).rejects.toThrow('OBJ and retained report must have different paths');
    } finally {
      process.chdir(cwd);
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
