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
  it('reads a square-foot project: 100 ft2 is 9.29 m2 and reports source units', async () => {
    const { quantities } = await stats(IMPERIAL_UNITS);
    expect(quantities.totalWallArea).toBe(9.29);
    expect(quantities.totalWindowArea).toBe(0.37); // 4 ft2
    expect(quantities.sourceUnits).toEqual({
      totalWallArea: ['square foot'],
      totalFloorArea: ['mm²'],
      grossFloorArea: ['mm²'],
      totalWindowArea: ['square foot'],
      totalVolume: ['cubic foot', 'mm³'],
    });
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

  it('leaves a quantity in a project unit that cannot be read out of the totals and counts it (#14926)', async () => {
    const { quantities, validation } = await stats(SI_UNITS, true, (ifc) => ifc.replace('#12=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);', "#12=IFCCONTEXTDEPENDENTUNIT($,.AREAUNIT.,'patch');"));
    expect(quantities.totalWallArea).toBe(0); // not 100 m2
    expect(quantities.totalFloorArea).toBe(2); // its own Unit can be read
    expect(quantities.totalVolume).toBe(13);
    expect(validation.unresolvedQuantityUnits).toBe(2); // the wall and the window area
  });

  it('derives area from the length unit when the project declares no area unit', async () => {
    const { quantities } = await stats(MILLI_UNITS, true, (ifc) => ifc.replace("'GrossSideArea',$,$,100.", "'GrossSideArea',$,$,1000000."));
    expect(quantities.totalWallArea).toBe(1); // 1e6 mm2 = 1 m2: a zero or wrong-exponent conversion fails
    expect(quantities.totalFloorArea).toBe(2); // own Unit still wins
    expect(quantities.totalWindowArea).toBe(0); // 4 mm2 = 0.000004 m2, rounded to 2 dp
  });

  it('leaves a model in SI byte for byte as written with no sourceUnits conversion note', async () => {
    const { quantities } = await stats(SI_UNITS, false);
    expect(quantities.totalWallArea).toBe(100);
    expect(quantities.totalWindowArea).toBe(4);
    expect(quantities.totalFloorArea).toBe(2000000);
    expect(quantities.totalVolume).toBe(3000000010);
    expect(quantities.sourceUnits).toBeUndefined();
  });

  it('scales entities in a two-project file by each entity owning IfcProject units and respects pending containment edits', async () => {
    const twoProjectIfc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('two-projects.ifc','2026-12-06T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPERSON($,$,'',$,$,$,$,$);
#2=IFCORGANIZATION($,'',$,$,$);
#3=IFCPERSONANDORGANIZATION(#1,#2,$);
#4=IFCAPPLICATION(#2,'1','t','t');
#5=IFCOWNERHISTORY(#3,#4,$,.ADDED.,$,$,$,0);
#7=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#12=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#16=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#21=IFCUNITASSIGNMENT((#7,#12,#16));
#22=IFCPROJECT('0000000000000000000001',#5,'P_SI',$,$,$,$,$,#21);
#23=IFCSITE('0000000000000000000002',#5,'Site1',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);
#24=IFCBUILDING('0000000000000000000003',#5,'Bldg1',$,$,$,$,$,.ELEMENT.,$,$,$);
#25=IFCBUILDINGSTOREY('0000000000000000000004',#5,'L1',$,$,$,$,$,.ELEMENT.,0.);
#26=IFCRELAGGREGATES('0000000000000000000005',#5,$,$,#22,(#23));
#27=IFCRELAGGREGATES('0000000000000000000006',#5,$,$,#23,(#24));
#28=IFCRELAGGREGATES('0000000000000000000007',#5,$,$,#24,(#25));
#29=IFCRELDEFINESBYPROPERTIES('0000000000000000000008',#5,$,$,(#25),#32);
#32=IFCELEMENTQUANTITY('0000000000000000000009',#5,'Qto_BuildingStoreyBaseQuantities',$,$,(#33));
#33=IFCQUANTITYAREA('GrossFloorArea',$,$,50.,$);
#30=IFCSIUNIT(*,.AREAUNIT.,.MILLI.,.SQUARE_METRE.);
#40=IFCWALL('0000000000000000000010',#5,'W_SI',$,$,$,$,$,.NOTDEFINED.);
#41=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000011',#5,$,$,(#40),#25);
#42=IFCRELDEFINESBYPROPERTIES('0000000000000000000012',#5,$,$,(#40),#43);
#43=IFCELEMENTQUANTITY('0000000000000000000013',#5,'Qto_WallBaseQuantities',$,$,(#44,#45));
#44=IFCQUANTITYAREA('GrossSideArea',$,$,100.,$);
#45=IFCQUANTITYVOLUME('GrossVolume',$,$,10.,$);
#106=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#108=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#7);
#109=IFCCONVERSIONBASEDUNIT(#106,.LENGTHUNIT.,'foot',#108);
#110=IFCDIMENSIONALEXPONENTS(2,0,0,0,0,0,0);
#111=IFCMEASUREWITHUNIT(IFCAREAMEASURE(0.09290304),#12);
#113=IFCCONVERSIONBASEDUNIT(#110,.AREAUNIT.,'square foot',#111);
#114=IFCDIMENSIONALEXPONENTS(3,0,0,0,0,0,0);
#115=IFCMEASUREWITHUNIT(IFCVOLUMEMEASURE(0.0283168466),#16);
#117=IFCCONVERSIONBASEDUNIT(#114,.VOLUMEUNIT.,'cubic foot',#115);
#121=IFCUNITASSIGNMENT((#109,#113,#117));
#122=IFCPROJECT('0000000000000000000101',#5,'P_IMP',$,$,$,$,$,#121);
#123=IFCSITE('0000000000000000000102',#5,'Site2',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);
#124=IFCBUILDING('0000000000000000000103',#5,'Bldg2',$,$,$,$,$,.ELEMENT.,$,$,$);
#125=IFCBUILDINGSTOREY('0000000000000000000104',#5,'L2',$,$,$,$,$,.ELEMENT.,0.);
#126=IFCRELAGGREGATES('0000000000000000000105',#5,$,$,#122,(#123));
#127=IFCRELAGGREGATES('0000000000000000000106',#5,$,$,#123,(#124));
#128=IFCRELAGGREGATES('0000000000000000000107',#5,$,$,#124,(#125));
#129=IFCRELDEFINESBYPROPERTIES('0000000000000000000108',#5,$,$,(#125),#132);
#132=IFCELEMENTQUANTITY('0000000000000000000109',#5,'Qto_BuildingStoreyBaseQuantities',$,$,(#133));
#133=IFCQUANTITYAREA('GrossFloorArea',$,$,100.,$);
#140=IFCWALL('0000000000000000000110',#5,'W_IMP',$,$,$,$,$,.NOTDEFINED.);
#141=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000111',#5,$,$,(#140),#125);
#142=IFCRELDEFINESBYPROPERTIES('0000000000000000000112',#5,$,$,(#140),#143);
#143=IFCELEMENTQUANTITY('0000000000000000000113',#5,'Qto_WallBaseQuantities',$,$,(#144,#145));
#144=IFCQUANTITYAREA('GrossSideArea',$,$,200.,$);
#145=IFCQUANTITYVOLUME('GrossVolume',$,$,20.,$);
#150=IFCSLAB('0000000000000000000120',#5,'S_IMP',$,$,$,$,$,.FLOOR.);
#151=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000121',#5,$,$,(#150),#125);
#152=IFCRELDEFINESBYPROPERTIES('0000000000000000000122',#5,$,$,(#150),#153);
#153=IFCELEMENTQUANTITY('0000000000000000000123',#5,'Qto_SlabBaseQuantities',$,$,(#154));
#154=IFCQUANTITYAREA('GrossArea',$,#30,2000000.,$);
ENDSEC;
END-ISO-10303-21;
`;
    const session = await openModel(new TextEncoder().encode(twoProjectIfc), { modelId: 'm', disableWorkerScan: true });
    const { quantities, validation } = computeModelStats(session.bim, session.store);
    // Wall 1 (100 m2) + Wall 2 (200 ft2 = 18.58 m2); swapping containment yields 209.29, global SI yields 300.
    expect(quantities.totalWallArea).toBe(118.58);
    // Wall 1 (10 m3) + Wall 2 (20 ft3 = 0.57 m3); swapping containment yields 20.28, global SI yields 30.
    expect(quantities.totalVolume).toBe(10.57);
    // Storey 1 (50 m2) + Storey 2 (100 ft2 = 9.29 m2); applying Project 1 SI globally would give 150.
    expect(quantities.grossFloorArea).toBe(59.29);
    // Slab 2 own Unit (#30 mm2) still overrides its owning Imperial project.
    expect(quantities.totalFloorArea).toBe(2);
    expect(quantities.sourceUnits).toEqual({
      totalWallArea: ['m²', 'square foot'],
      totalFloorArea: ['mm²'],
      grossFloorArea: ['m²', 'square foot'],
      totalVolume: ['m³', 'cubic foot'],
    });
    expect(validation.unresolvedQuantityUnits).toBe(0);

    // Move Wall 2's containment from Imperial storey (#125) to SI storey (#25) via pending positional edit.
    session.bim.store.setPositionalAttribute({ modelId: 'm', expressId: 141 }, 5, '#25');
    const afterMove = computeModelStats(session.bim, session.store);
    expect(afterMove.quantities.totalWallArea).toBe(300);
    expect(afterMove.quantities.totalVolume).toBe(30);
    expect(afterMove.quantities.sourceUnits?.totalWallArea).toBeUndefined();
    expect(afterMove.quantities.sourceUnits?.totalVolume).toBeUndefined();
    expect(afterMove.quantities.sourceUnits?.grossFloorArea).toEqual(['m²', 'square foot']);
    expect(afterMove.quantities.sourceUnits?.totalFloorArea).toEqual(['mm²']);
  });

  it('reads a later project without a length unit in the units of the file, not in SI (#14634)', async () => {
    const { quantities, validation } = await stats(MILLI_UNITS, true, (ifc) => ifc
      .replace("'GrossSideArea',$,$,100.", "'GrossSideArea',$,$,7000000.")
      .replace('ENDSEC;\nEND-ISO', `#70=IFCPROJECT('0000000000000000000070',#5,'Q',$,$,$,$,$,$);
#71=IFCBUILDING('0000000000000000000071',#5,'B',$,$,$,$,$,.ELEMENT.,$,$,$);
#72=IFCRELAGGREGATES('0000000000000000000072',#5,$,$,#70,(#71));
#73=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000073',#5,$,$,(#40),#71);
ENDSEC;\nEND-ISO`));
    expect(quantities.totalWallArea).toBe(7); // 7e6 mm2, not 7e6 m2
    expect(validation.unresolvedQuantityUnits).toBe(0);
  });

  it('keeps the area unit a later project declares when that project declares no length unit (#14634)', async () => {
    const { quantities } = await stats(IMPERIAL_UNITS, true, (ifc) => ifc.replace('ENDSEC;\nEND-ISO', `#70=IFCPROJECT('0000000000000000000070',#5,'Q',$,$,$,$,$,#74);
#71=IFCBUILDING('0000000000000000000071',#5,'B',$,$,$,$,$,.ELEMENT.,$,$,$);
#72=IFCRELAGGREGATES('0000000000000000000072',#5,$,$,#70,(#71));
#73=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000073',#5,$,$,(#40),#71);
#74=IFCUNITASSIGNMENT((#12));
ENDSEC;\nEND-ISO`));
    expect(quantities.totalWallArea).toBe(100); // 100 m2, not 100 ft2
  });

  it('counts same-named omitted members in different quantity sets separately', async () => {
    const extraQset = `
#55=IFCRELDEFINESBYPROPERTIES('0000000000000000000025',#5,$,$,(#50),#56);
#56=IFCELEMENTQUANTITY('0000000000000000000026',#5,'Custom_SlabQuantities',$,$,(#57));
#57=IFCQUANTITYAREA('GrossArea',$,#999,1000000.,$);`;
    const { quantities, validation } = await stats(
      IMPERIAL_UNITS,
      true,
      (ifc) => ifc.replace("'GrossArea',$,#30", "'GrossArea',$,#999").replace('ENDSEC;', `${extraQset}\nENDSEC;`),
    );
    expect(quantities.totalFloorArea).toBe(0);
    expect(validation.unresolvedQuantityUnits).toBe(2);
  });

  it('does not count unreadable quantities that no total reads, and deduplicates a member read by two totals', async () => {
    const unreadMembers = `
#46=IFCQUANTITYAREA('GrossArea',$,#999,500.,$);
#64=IFCQUANTITYAREA('GrossArea',$,#999,500.,$);
#70=IFCDOOR('0000000000000000000040',#5,'D1',$,$,$,$,$,$,$);
#71=IFCRELDEFINESBYPROPERTIES('0000000000000000000041',#5,$,$,(#70),#72);
#72=IFCELEMENTQUANTITY('0000000000000000000042',#5,'Qto_DoorBaseQuantities',$,$,(#73));
#73=IFCQUANTITYVOLUME('GrossVolume',$,#999,2.,$);`;
    const unread = await stats(
      IMPERIAL_UNITS,
      true,
      (ifc) => ifc
        .replace('(#43,#44)', '(#43,#44,#46)')
        .replace('(#63)', '(#63,#64)')
        .replace('ENDSEC;', `${unreadMembers}\nENDSEC;`),
    );
    expect(unread.validation.unresolvedQuantityUnits).toBe(0);
    expect(unread.quantities.totalWallArea).toBe(9.29);
    expect(unread.quantities.totalWindowArea).toBe(0.37);

    // Wall GrossVolume is read by both aggregateWalls and computeMaterialSummary: one omitted member counts as 1.
    const wallMaterial = `
#80=IFCMATERIAL('Concrete',$,$);
#81=IFCRELASSOCIATESMATERIAL('0000000000000000000050',#5,$,$,(#40),#80);`;
    const dedup = await stats(
      IMPERIAL_UNITS,
      true,
      (ifc) => ifc
        .replace("'GrossVolume',$,$,10.", "'GrossVolume',$,#999,10.")
        .replace('ENDSEC;', `${wallMaterial}\nENDSEC;`),
    );
    expect(dedup.validation.unresolvedQuantityUnits).toBe(1);
    expect(dedup.materials).toEqual([{ name: 'Concrete', count: 1, volume: 0 }]);
  });
});
