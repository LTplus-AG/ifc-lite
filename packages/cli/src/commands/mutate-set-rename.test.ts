/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15089 Step 1 CLI test: `ifc-lite mutate` refuses `--set Name=...` on a set
 * record with pending edits before writing output, while plain set renames succeed.
 */

import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { extractPropertiesOnDemand } from '@ifc-lite/parser';
import { loadIfcBytes } from '../loader.js';
import { mutateCommand } from './mutate.js';

const SOURCE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m','2026',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCWALL('0aaaaaaaaaaaaaaaaaaaaa',$,'Wall',$,$,$,$,$,.NOTDEFINED.);
#2=IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('a'),$);
#3=IFCPROPERTYSET('0ccccccccccccccccccccc',$,'P',$,(#2));
#4=IFCRELDEFINESBYPROPERTIES('0ddddddddddddddddddddd',$,$,$,(#1),#3);
ENDSEC;
END-ISO-10303-21;`;

describe('CLI mutate set-rename refusal (#15089 Step 1)', () => {
  it('refuses renaming a set record that has a pending property edit without writing output', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ifc-cli-set-rename-'));
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`process.exit(${code ?? 0})`);
    }) as never);
    const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const input = join(dir, 'in.ifc');
      const output = join(dir, 'out.ifc');
      await writeFile(input, SOURCE);
      await expect(
        mutateCommand([input, '--type', 'IfcWall,IfcPropertySet', '--set', 'P.N=z', '--set', 'Name=R', '--out', output]),
      ).rejects.toThrow(/process\.exit\(1\)/);
      expect(existsSync(output)).toBe(false);
      const stderr = errSpy.mock.calls.map(c => String(c[0])).join('');
      expect(stderr).toContain('"P"');
      expect(stderr).toContain('#1');
    } finally {
      exitSpy.mockRestore();
      errSpy.mockRestore();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('allows plain set rename with no pending edits', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ifc-cli-set-rename-ok-'));
    try {
      const input = join(dir, 'in.ifc');
      const output = join(dir, 'out.ifc');
      await writeFile(input, SOURCE);
      await mutateCommand([input, '--id', '3', '--set', 'Name=R', '--out', output]);
      const store = await loadIfcBytes(await readFile(output), 'renamed');
      expect(extractPropertiesOnDemand(store, 1).map(s => s.name)).toEqual(['R']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
