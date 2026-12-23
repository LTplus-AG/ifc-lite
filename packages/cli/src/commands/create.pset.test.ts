/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

  const create = (NominalValue: string, Type: string) => createCommand([
    'wall', '--out', out,
    '--pset', JSON.stringify({ Name: 'Pset_T', Properties: [{ Name: 'P', NominalValue, Type }] }),
  ]);

  it.each([
    ['2.5', 'IfcLengthMeasure', 'IFCLENGTHMEASURE(2.5)'],
    ['12', 'IfcInteger', 'IFCINTEGER(12)'],
    ['', 'IfcInteger', '$'],
    ['abc', 'IfcLabel', "IFCLABEL('abc')"],
  ])('writes %j as %s in the form %s', async (text, type, written) => {
    await create(text, type);
    expect(await readFile(out, 'utf-8')).toContain(`IFCPROPERTYSINGLEVALUE('P',$,${written},$)`);
  });

  it('refuses text that is no number and writes no file', async () => {
    await expect(create('abc', 'IfcReal')).rejects.toThrow(/Property 'P': "abc" is not a number.*IfcReal/);
    expect(existsSync(out)).toBe(false);
  });
});
