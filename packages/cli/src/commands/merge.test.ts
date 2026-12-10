/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mergeCommand } from './merge.js';

const model = (data: string): string =>
  `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('t.ifc','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${data}\nENDSEC;\nEND-ISO-10303-21;\n`;
const project = (guid: string) => `#1=IFCPROJECT('${guid}',$,'P',$,$,$,$,(#2),#5);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#3,$);
#3=IFCAXIS2PLACEMENT3D(#4,$,$);
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCUNITASSIGNMENT((#6));
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);`;
const FACE_SET = `#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(0.,1.,0.)));
#11=IFCTRIANGULATEDFACESET(#10,$,$,((1,2,3)),$);
#12=IFCSHAPEREPRESENTATION(#2,'Body','Tessellation',(#11));`;

describe('mergeCommand conversion pre-check (#12710)', () => {
  let stderr = '';
  const dirs: string[] = [];
  const EXIT = 'process.exit called';
  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });
  const setup = async (second: string) => {
    stderr = '';
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => { stderr += chunk; return true; }) as typeof process.stderr.write);
    vi.spyOn(process, 'exit').mockImplementation((): never => { throw new Error(EXIT); });
    const dir = await mkdtemp(join(tmpdir(), 'ifc-lite-merge-'));
    dirs.push(dir);
    const [a, b, out] = ['a.ifc', 'b.ifc', 'out.ifc'].map((f) => join(dir, f));
    await writeFile(a, model(project('0YvctVUKr0kugbFTf53O9L')));
    await writeFile(b, model(`${project('1YvctVUKr0kugbFTf53O9L')}\n${second}`));
    return { a, b, out };
  };

  // The flag is read as convert reads it.
  it.each(['IFC2X3', 'ifc2x3'])('refuses a face set a merge into IFC2X3 cannot convert, naming it, and writes nothing (--schema %s)', async (flag) => {
    const { a, b, out } = await setup(FACE_SET);
    await expect(mergeCommand([a, b, '--schema', flag, '--out', out])).rejects.toThrow(EXIT);
    expect(stderr).toContain('Cannot merge b.ifc into IFC2X3');
    expect(stderr).toContain('IFCTRIANGULATEDFACESET');
    await expect(stat(out)).rejects.toThrow();
  });

  it('refuses a --schema it cannot merge into', async () => {
    const { a, b, out } = await setup('');
    await expect(mergeCommand([a, b, '--schema', 'IFC9', '--out', out])).rejects.toThrow(EXIT);
    expect(stderr).toContain('--schema must be one of: IFC2X3, IFC4, IFC4X3, IFC5');
    await expect(stat(out)).rejects.toThrow();
  });

  it('refuses a trailing valueless --schema flag without writing output', async () => {
    const { a, b, out } = await setup('');
    await expect(mergeCommand([a, b, '--out', out, '--schema'])).rejects.toThrow(EXIT);
    expect(stderr).toContain('--schema requires a value: one of IFC2X3, IFC4, IFC4X3, IFC5');
    await expect(stat(out)).rejects.toThrow();
  });

  it('still merges into IFC2X3 what converts, and into IFC4 the face set itself', async () => {
    const plain = await setup('');
    await mergeCommand([plain.a, plain.b, '--schema', 'IFC2X3', '--out', plain.out]);
    expect(await readFile(plain.out, 'utf-8')).toContain("FILE_SCHEMA(('IFC2X3'))");
    const same = await setup(FACE_SET);
    await mergeCommand([same.a, same.b, '--schema', 'IFC4', '--out', same.out]);
    expect(await readFile(same.out, 'utf-8')).toContain('IFCTRIANGULATEDFACESET');
  });
});
