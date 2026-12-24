/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** `bim.export.ifc()` returns only the file, so what it could not hold reaches the caller through `onWarning` (#14672). */

import { PropertyValueType } from '@ifc-lite/data';
import { parseModel } from '@ifc-lite/parser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBimContext } from '../context.js';
import { HeadlessBackend } from '../headless.js';

const FILE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0YvCT2_$X3_xJG3rzD8L_8',$,'Project',$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#3=IFCUNITASSIGNMENT((#2));
#20=IFCWALL('0WallGlobalId000000020',$,'Wall A',$,$,$,$,$,$);
ENDSEC;
END-ISO-10303-21;
`;
const WARNING = 'The unit "furlong" could not be written for Pset_New.A of IfcWall "Wall A" (#20). '
  + "The value was saved without a unit and will be read in the project's unit.";

afterEach(() => { vi.restoreAllMocks(); });

async function withLostUnit(run: (bim: ReturnType<typeof createBimContext>) => void): Promise<void> {
  const { store } = await parseModel(new TextEncoder().encode(FILE), { disableWorkerScan: true });
  const backend = new HeadlessBackend(store, 'm.ifc', 'm');
  const bim = createBimContext({ backend });
  try {
    bim.mutate.setProperty({ modelId: 'm', expressId: 20 }, 'Pset_New', 'B', 'text');
    backend.getMutationView()!.setProperty(20, 'Pset_New', 'A', 2, PropertyValueType.Real, 'furlong', false, 'IFCLENGTHMEASURE');
    run(bim);
  } finally {
    backend.dispose();
  }
}

describe('warnings of bim.export.ifc', () => {
  it('hands each warning to the caller and still returns the file', async () => {
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await withLostUnit(bim => {
      const warnings: string[] = [];
      const file = String(bim.export.ifc(undefined, { onWarning: message => warnings.push(message) }));
      expect(file).toContain("IFCPROPERTYSINGLEVALUE('A',$,IFCLENGTHMEASURE(2.),$)");
      expect(warnings).toEqual([WARNING]);
      // A caller that passes no callback still finds it on the console, which is stderr in the CLI.
      consoleWarn.mockClear();
      bim.export.ifc();
      expect(consoleWarn.mock.calls.flat().join('\n')).toContain(WARNING);
    });
  });

  it('says nothing about edits it was told to leave out', async () => {
    await withLostUnit(bim => {
      const warnings: string[] = [];
      bim.export.ifc(undefined, { includeMutations: false, onWarning: message => warnings.push(message) });
      expect(warnings).toEqual([]);
    });
  });
});
