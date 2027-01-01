/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** `bim.export.ifc` returns the text alone, so it tells the caller what the export left out (#14882). */

import { PropertyValueType } from '@ifc-lite/data';
import { parseModel } from '@ifc-lite/parser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBimContext } from '../context.js';
import { HeadlessBackend, openModel } from '../headless.js';

const SOURCE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'P',$,$,$,$,$,$);
#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall',$,$,$,$,$,$);
#10=IFCQUANTITYNUMBER('Ratio',$,$,0.5,$);
#12=IFCELEMENTQUANTITY('0OSuGGYUFyIf0LtE29OSuL',$,'Qto_A',$,$,(#10));
#13=IFCRELDEFINESBYPROPERTIES('0OSuGGYUFyIf0LtE29OSuM',$,$,$,(#8),#12);
ENDSEC;
END-ISO-10303-21;
`;

afterEach(() => vi.restoreAllMocks());

it.each([true, false])('gives the warnings to onWarnings, with includeMutations %s', async (includeMutations) => {
  const model = await openModel(new TextEncoder().encode(SOURCE));
  const onWarnings = vi.fn();
  const text = model.bim.export.ifc(undefined, { schema: 'IFC4', includeMutations, onWarnings });
  expect(text).not.toContain('IFCQUANTITYNUMBER');
  expect(onWarnings).toHaveBeenCalledTimes(1);
  expect(onWarnings.mock.calls[0][0]).toContain(
    "Quantity 'Ratio' in 'Qto_A' of #8 (0OSuGGYUFyIf0LtE29OSuH): 0.5 was left out, because IFC4 has no IfcQuantityNumber.");
});

it('prints them without onWarnings, and stays quiet when there are none', async () => {
  const model = await openModel(new TextEncoder().encode(SOURCE));
  // Opening the small file has notices of its own, so only the export is watched.
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  model.bim.export.ifc();
  expect(warn).not.toHaveBeenCalled();
  model.bim.export.ifc(undefined, { schema: 'IFC4' });
  expect(warn.mock.calls.flat().join('\n')).toContain("Quantity 'Ratio' in 'Qto_A'");
});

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

describe('a value saved without its unit (#14672)', () => {
  it('hands each warning to the caller and still returns the file', async () => {
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await withLostUnit(bim => {
      const warnings: string[] = [];
      const file = String(bim.export.ifc(undefined, { onWarnings: list => { warnings.push(...list); } }));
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
      bim.export.ifc(undefined, { includeMutations: false, onWarnings: list => { warnings.push(...list); } });
      expect(warnings).toEqual([]);
    });
  });
});

const TWO_PROJECTS = FILE.replace('ENDSEC;\nEND-ISO', `#30=IFCPROJECT('0YvCT2_$X3_xJG3rzD8L_9',$,'Annex',$,$,$,$,$,#31);
#31=IFCUNITASSIGNMENT((#32));
#32=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#33=IFCSITE('0SiteGlobalId000000033',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);
#34=IFCRELAGGREGATES('0RelGlobalId0000000034',$,$,$,#30,(#33));
ENDSEC;
END-ISO`);
const LEFT_BEHIND = 'IfcProject #30 "Annex" was deleted, but its elements stay in the file. Their numbers are in mm and are now read in m, '
  + 'so they have 1000 times their real size (elements affected: 1).';

it('says what a deleted project leaves in another length unit, to the caller and on the console (#16082)', async () => {
  const { bim } = await openModel(new TextEncoder().encode(TWO_PROJECTS));
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const warnings: string[] = [];
  const save = () => bim.export.ifc(undefined, { onWarnings: (list) => { warnings.push(...list); } });
  save();
  expect(warnings).toEqual([]);
  const [model] = bim.model.list();
  bim.store.removeEntity({ modelId: model.id, expressId: 30 });
  save();
  expect(warnings).toContain(LEFT_BEHIND);
  warn.mockClear();
  bim.export.ifc();
  expect(warn.mock.calls.flat()).toContain(`[bim.export.ifc] ${LEFT_BEHIND}`);
});
