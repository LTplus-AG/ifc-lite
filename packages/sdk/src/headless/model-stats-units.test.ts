/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { openModel } from '../headless.js';
import { computeModelStats } from './model-stats.js';

// #12374: stats summed IfcQuantityArea/Volume as written and labelled them m2/m3.

const IMPERIAL_UNITS = `
#6=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#7=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#8=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#7);
#9=IFCCONVERSIONBASEDUNIT(#6,.LENGTHUNIT.,'foot',#8);
#10=IFCDIMENSIONALEXPONENTS(2,0,0,0,0,0,0);
#11=IFCMEASUREWITHUNIT(IFCAREAMEASURE(0.09290304),#12);
#12=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#13=IFCCONVERSIONBASEDUNIT(#10,.AREAUNIT.,'square foot',#11);
#14=IFCDIMENSIONALEXPONENTS(3,0,0,0,0,0,0);
#15=IFCMEASUREWITHUNIT(IFCVOLUMEMEASURE(0.0283168466),#16);
#16=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#17=IFCCONVERSIONBASEDUNIT(#14,.VOLUMEUNIT.,'cubic foot',#15);
#21=IFCUNITASSIGNMENT((#9,#13,#17));`;

const SI_UNITS = `
#7=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#12=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#16=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#21=IFCUNITASSIGNMENT((#7,#12,#16));`;

// Length in millimetres, no AREAUNIT/VOLUMEUNIT: the area is the length squared.
const MILLI_UNITS = `
#7=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#21=IFCUNITASSIGNMENT((#7));`;

function model(units: string, ownUnits = true): string {
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('syn.ifc','2026-12-02T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPERSON($,$,'',$,$,$,$,$);
#2=IFCORGANIZATION($,'',$,$,$);
#3=IFCPERSONANDORGANIZATION(#1,#2,$);
#4=IFCAPPLICATION(#2,'1','t','t');
#5=IFCOWNERHISTORY(#3,#4,$,.ADDED.,$,$,$,0);${units}
#22=IFCPROJECT('0000000000000000000001',#5,'P',$,$,$,$,$,#21);
#30=IFCSIUNIT(*,.AREAUNIT.,.MILLI.,.SQUARE_METRE.);
#31=IFCSIUNIT(*,.VOLUMEUNIT.,.MILLI.,.CUBIC_METRE.);
#40=IFCWALL('0000000000000000000010',#5,'W1',$,$,$,$,$,.NOTDEFINED.);
#41=IFCRELDEFINESBYPROPERTIES('0000000000000000000011',#5,$,$,(#40),#42);
#42=IFCELEMENTQUANTITY('0000000000000000000012',#5,'Qto_WallBaseQuantities',$,$,(#43,#44));
#43=IFCQUANTITYAREA('GrossSideArea',$,$,100.,$);
#44=IFCQUANTITYVOLUME('GrossVolume',$,$,10.,$);
#50=IFCSLAB('0000000000000000000020',#5,'S1',$,$,$,$,$,.FLOOR.);
#51=IFCRELDEFINESBYPROPERTIES('0000000000000000000021',#5,$,$,(#50),#52);
#52=IFCELEMENTQUANTITY('0000000000000000000022',#5,'Qto_SlabBaseQuantities',$,$,(#53,#54));
#53=IFCQUANTITYAREA('GrossArea',$,${ownUnits ? '#30' : '$'},2000000.,$);
#54=IFCQUANTITYVOLUME('GrossVolume',$,${ownUnits ? '#31' : '$'},3000000000.,$);
#60=IFCWINDOW('0000000000000000000030',#5,'Win1',$,$,$,$,$,$,$);
#61=IFCRELDEFINESBYPROPERTIES('0000000000000000000031',#5,$,$,(#60),#62);
#62=IFCELEMENTQUANTITY('0000000000000000000032',#5,'Qto_WindowBaseQuantities',$,$,(#63));
#63=IFCQUANTITYAREA('Area',$,$,4.,$);
ENDSEC;
END-ISO-10303-21;
`;
}

async function stats(units: string, ownUnits = true, edit: (ifc: string) => string = (ifc) => ifc) {
  const session = await openModel(new TextEncoder().encode(edit(model(units, ownUnits))), { disableWorkerScan: true });
  return computeModelStats(session.bim, session.store);
}

describe('computeModelStats converts area and volume to SI (#12374)', () => {
  it('reads a square-foot project: 100 ft2 is 9.29 m2', async () => {
    const { quantities } = await stats(IMPERIAL_UNITS);
    expect(quantities.totalWallArea).toBe(9.29);
    expect(quantities.totalWindowArea).toBe(0.37); // 4 ft2
  });

  it('converts a quantity with its own Unit by that unit, not by the project unit', async () => {
    // Slab: 2e6 mm2 = 2 m2 and 3e9 mm3 = 3 m3, in a project that is imperial.
    const imperial = (await stats(IMPERIAL_UNITS)).quantities;
    expect(imperial.totalFloorArea).toBe(2);
    expect(imperial.totalVolume).toBe(3.28); // wall 10 ft3 = 0.28 + slab 3
  });

  it('leaves a quantity whose own Unit cannot be read out of the totals and counts it, rather than summing the raw value as m2', async () => {
    const { quantities, validation } = await stats(IMPERIAL_UNITS, true, (ifc) => ifc.replace("'GrossArea',$,#30", "'GrossArea',$,#999"));
    expect(quantities.totalFloorArea).toBe(0); // not 2000000, and not rescaled by the project's factor
    expect(quantities.totalVolume).toBe(3.28); // the slab's readable GrossVolume still counts
    expect(validation.unresolvedQuantityUnits).toBe(1);
    expect((await stats(IMPERIAL_UNITS)).validation.unresolvedQuantityUnits).toBe(0);
  });

  it('derives area from the length unit when the project declares no area unit', async () => {
    const { quantities } = await stats(MILLI_UNITS, true, (ifc) => ifc.replace("'GrossSideArea',$,$,100.", "'GrossSideArea',$,$,1000000."));
    expect(quantities.totalWallArea).toBe(1); // 1e6 mm2 = 1 m2: a zero or wrong-exponent conversion fails
    expect(quantities.totalFloorArea).toBe(2); // own Unit still wins
    expect(quantities.totalWindowArea).toBe(0); // 4 mm2 = 0.000004 m2, rounded to 2 dp
  });

  it('leaves a model in SI byte for byte as written', async () => {
    const { quantities } = await stats(SI_UNITS, false);
    expect(quantities.totalWallArea).toBe(100);
    expect(quantities.totalWindowArea).toBe(4);
    expect(quantities.totalFloorArea).toBe(2000000);
    expect(quantities.totalVolume).toBe(3000000010);
  });
});
