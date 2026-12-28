/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCommand } from './create.js';

describe('create --pset with text under a numeric type (#14651)', () => {
  let dir: string;
  let out: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'ifc-create-pset-'));
    out = join(dir, 'wall.ifc');
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  });

  const createArgs = (NominalValue: string, Type: string) => [
    'wall', '--out', out,
    '--pset', JSON.stringify({ Name: 'Pset_T', Properties: [{ Name: 'P', NominalValue, Type }] }),
  ];
  const create = (NominalValue: string, Type: string) => createCommand(createArgs(NominalValue, Type));

  it.each([
    ['2.5', 'IfcLengthMeasure', 'IFCLENGTHMEASURE(2.5)'],
    ['12', 'IfcInteger', 'IFCINTEGER(12)'],
    ['', 'IfcInteger', '$'],
    ['abc', 'IfcLabel', "IFCLABEL('abc')"],
  ])('writes %j as %s in the form %s', async (text, type, written) => {
    await create(text, type);
    // @source-text-assertion-ok the read file is the command's IFC output, the subject, not a source file
    expect(await readFile(out, 'utf-8')).toContain(`IFCPROPERTYSINGLEVALUE('P',$,${written},$)`);
  });

  it('refuses text that is no number and writes no file', async () => {
    await expect(create('abc', 'IfcReal')).rejects.toThrow(/Property 'P': "abc" is not a number.*IfcReal/);
    expect(existsSync(out)).toBe(false);
  });

  it('ends the program with exit code 1 on such text', async () => {
    // Same source-loading setup as out-flag-main.test.ts.
    const config = join(dir, 'tsconfig.json');
    await writeFile(config, JSON.stringify({ compilerOptions: { module: 'NodeNext', moduleResolution: 'NodeNext', target: 'ES2022', paths: {} } }));
    const entry = fileURLToPath(new URL('../index.ts', import.meta.url));
    const preload = createRequire(import.meta.url).resolve('tsx');
    const result = spawnSync(process.execPath, ['--import', preload, entry, 'create', ...createArgs('abc', 'IfcReal')], {
      cwd: dir, encoding: 'utf8', timeout: 60_000, env: { ...process.env, TSX_TSCONFIG_PATH: config },
    });
    expect(result.status, result.stderr).toBe(1);
    // @source-text-assertion-ok the text is the program's own error output, the subject, not a source file
    expect(result.stderr).toMatch(/Property 'P': "abc" is not a number/);
    expect(existsSync(out)).toBe(false);
  }, 90_000);
});
