/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12374: `stats` labelled raw quantities m2/m3. A square-foot project with a
 * wall whose GrossSideArea is 100 must print about 9.29 m2, in text and --json.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { statsCommand } from './stats.js';

const MODEL = (areaUnit: string) => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('s.ifc','2026-12-02T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPERSON($,$,'',$,$,$,$,$);
#2=IFCORGANIZATION($,'',$,$,$);
#3=IFCPERSONANDORGANIZATION(#1,#2,$);
#4=IFCAPPLICATION(#2,'1','t','t');
#5=IFCOWNERHISTORY(#3,#4,$,.ADDED.,$,$,$,0);
#7=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
${areaUnit}
#21=IFCUNITASSIGNMENT((#7,#13));
#22=IFCPROJECT('0000000000000000000001',#5,'P',$,$,$,$,$,#21);
#40=IFCWALL('0000000000000000000010',#5,'W1',$,$,$,$,$,.NOTDEFINED.);
#41=IFCRELDEFINESBYPROPERTIES('0000000000000000000011',#5,$,$,(#40),#42);
#42=IFCELEMENTQUANTITY('0000000000000000000012',#5,'Qto_WallBaseQuantities',$,$,(#43));
#43=IFCQUANTITYAREA('GrossSideArea',$,$,100.,$);
ENDSEC;
END-ISO-10303-21;
`;

const SQUARE_FOOT = `#10=IFCDIMENSIONALEXPONENTS(2,0,0,0,0,0,0);
#11=IFCMEASUREWITHUNIT(IFCAREAMEASURE(0.09290304),#12);
#12=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#13=IFCCONVERSIONBASEDUNIT(#10,.AREAUNIT.,'square foot',#11);`;
const SQUARE_METRE = `#13=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);`;

let dir: string | undefined;
afterEach(() => {
  vi.restoreAllMocks();
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

async function run(areaUnit: string, args: string[] = []): Promise<string> {
  dir = mkdtempSync(join(tmpdir(), 'stats-units-'));
  const file = join(dir, 's.ifc');
  writeFileSync(file, MODEL(areaUnit));
  let out = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    out += String(chunk);
    return true;
  });
  await statsCommand([file, ...args]);
  return out;
}

describe('ifc-lite stats reports SI areas (#12374)', () => {
  it('prints 9.29 m2 and states the source unit for 100 ft2', async () => {
    expect(await run(SQUARE_FOOT)).toContain('Total wall area: 9.29 m2 (converted from square foot)');
  });

  it('gives --json in SI with sourceUnits metadata', async () => {
    const stats = JSON.parse(await run(SQUARE_FOOT, ['--json']));
    expect(stats.quantities.totalWallArea).toBe(9.29);
    expect(stats.quantities.sourceUnits).toEqual({ totalWallArea: ['square foot'] });
  });

  it('prints an SI model as written with no conversion suffix', async () => {
    const text = await run(SQUARE_METRE);
    expect(text).toContain('Total wall area: 100 m2');
    expect(text).not.toContain('converted from');
    const json = JSON.parse(await run(SQUARE_METRE, ['--json']));
    expect(json.quantities.sourceUnits).toBeUndefined();
  });
});
