/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14926: a project unit that is declared but cannot be read was taken for SI,
 * so 3000 of an unknown unit was read as 3000 m, m² or kg without a sign.
 */
import { describe, expect, it } from 'vitest';
import { QuantityType } from '@ifc-lite/data';
import { extractQuantitiesOnDemand, fileUnitByName, IfcParser } from './index.js';
import { extractMaterialVolumes } from './material-volumes.js';
import { scaledPropertyValue, scaledQuantityValue } from './measure-unit-scale.js';
import { declareProjectUnits, declaredProjectUnits } from './project-unit-set.js';
import { extractProjectUnits } from './project-units.js';
import { projectUnitSiScale, quantitySiScale } from './quantity-scale.js';

/** `#3` metre, `#4` millimetre, `#5` to `#8` units of one kind each that say no size, `#9` a unit with no kind. */
async function model(units: string, body = '') {
  return new IfcParser().parseColumnar(new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Proj000000000000000001',$,'P',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((${units}));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#4=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#5=IFCCONTEXTDEPENDENTUNIT(#20,.LENGTHUNIT.,'stick');
#6=IFCCONTEXTDEPENDENTUNIT(#21,.AREAUNIT.,'patch');
#7=IFCCONTEXTDEPENDENTUNIT(#22,.VOLUMEUNIT.,'heap');
#8=IFCCONTEXTDEPENDENTUNIT(#23,.MASSUNIT.,'stone of the yard');
#9=IFCCONVERSIONBASEDUNIT($,$,'?',$);
#20=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#21=IFCDIMENSIONALEXPONENTS(2,0,0,0,0,0,0);
#22=IFCDIMENSIONALEXPONENTS(3,0,0,0,0,0,0);
#23=IFCDIMENSIONALEXPONENTS(0,1,0,0,0,0,0);
${body}
ENDSEC;
END-ISO-10303-21;`).buffer as ArrayBuffer, { disableWorkerScan: true });
}
const unitsOf = async (units: string) => {
  const store = await model(units);
  return extractProjectUnits(store.source, store.entityIndex);
};
const quantity = (type: QuantityType, value = 3000) => ({ name: 'Q', type, value });

describe('a project unit that cannot be read is not SI (#14926)', () => {
  it('has no scale, and neither has an area or volume that would follow it', async () => {
    const units = await unitsOf('#5,#8');
    for (const type of [QuantityType.Length, QuantityType.Area, QuantityType.Volume, QuantityType.Weight]) {
      expect(quantitySiScale(quantity(type), units), QuantityType[type]).toBeNaN();
    }
    // The file leaves the time unit out, which is SI, and a count has no unit.
    expect(quantitySiScale(quantity(QuantityType.Time), units)).toBe(1);
    expect(quantitySiScale(quantity(QuantityType.Count), units)).toBe(1);
    expect(units.isOmitted('TIMEUNIT')).toBe(true);
    expect(units.isOmitted('AREAUNIT')).toBe(true);
    expect(units.isOmitted('LENGTHUNIT')).toBe(false);
  });

  it('does not take an unreadable area unit for the square of the length unit', async () => {
    const units = await unitsOf('#4,#6');
    expect(quantitySiScale(quantity(QuantityType.Area), units)).toBeNaN();
    expect(quantitySiScale(quantity(QuantityType.Length), units)).toBe(0.001);
    // The volume unit is left out, so it still follows the length unit.
    expect(quantitySiScale(quantity(QuantityType.Volume), units)).toBeCloseTo(1e-9, 20);
  });

  it('knows no kind that is missing when a member of the assignment does not say its kind', async () => {
    const units = await unitsOf('#4,#9');
    expect(quantitySiScale(quantity(QuantityType.Length), units)).toBe(0.001);
    expect(projectUnitSiScale(units, 'AREAUNIT')).toBeNaN();
    expect(projectUnitSiScale(units, 'MASSUNIT')).toBeNaN();
  });

  it('leaves an own unit of the quantity in force', async () => {
    const units = await unitsOf('#5');
    expect(quantitySiScale({ ...quantity(QuantityType.Length), explicitUnitSiScale: 0.001 }, units)).toBe(0.001);
  });

  it('keeps a shared model that states its length unit apart from one that states nothing', () => {
    const known = {}, nothing = {};
    declareProjectUnits(known, new Map([['LENGTHUNIT', { symbol: 'mm', siScale: 0.001 }], ['MASSUNIT', null]]));
    declareProjectUnits(nothing, new Map());
    expect(projectUnitSiScale(declaredProjectUnits(known)!, 'AREAUNIT')).toBeCloseTo(1e-6, 15);
    expect(projectUnitSiScale(declaredProjectUnits(known)!, 'MASSUNIT')).toBeNaN();
    expect(projectUnitSiScale(declaredProjectUnits(nothing)!, 'AREAUNIT')).toBeNaN();
  });
});

describe('comparing values in a unit that cannot be read (#14926)', () => {
  it('prefers a resolved property unit and keeps an unresolved one distinct from project metres', async () => {
    const metre = await unitsOf('#3'), stick = await unitsOf('#5');
    expect(scaledPropertyValue(2, 'IFCLENGTHMEASURE', metre, { unit: '#88' })).toBe('2 ?');
    expect(scaledPropertyValue(2000, 'IFCLENGTHMEASURE', stick, { unit: 'mm', unitSiScale: 0.001 })).toEqual({ UnitType: 'LENGTHUNIT', value: 2 });
    expect(scaledPropertyValue(68, 'IFCTHERMODYNAMICTEMPERATUREMEASURE', metre, {
      unit: '°F', unitSiScale: 5 / 9, unitSiOffset: 273.15 - 32 * 5 / 9,
    })).toEqual({ UnitType: 'THERMODYNAMICTEMPERATUREUNIT', value: 293.15 });
  });

  it('does not equal the same number in metres, or in another unknown unit', async () => {
    const metre = await unitsOf('#3'), stick = await unitsOf('#5');
    const rope = await model('#30', "#30=IFCCONTEXTDEPENDENTUNIT(#20,.LENGTHUNIT.,'rope');");
    const other = extractProjectUnits(rope.source, rope.entityIndex);
    const length = quantity(QuantityType.Length);
    expect(scaledQuantityValue(length, metre)).toBe(3000);
    expect(scaledQuantityValue(length, stick)).toMatch(/^3000 \? .*'stick'/);
    expect(scaledQuantityValue(length, other)).not.toBe(scaledQuantityValue(length, stick));
    expect(scaledPropertyValue(3000, 'IFCLENGTHMEASURE', stick)).toBe(scaledQuantityValue(length, stick));
    expect(scaledPropertyValue(3000, 'IFCLENGTHMEASURE', metre)).toBe(3000);
    // No unit, so nothing that cannot be read.
    expect(scaledPropertyValue(3000, 'IFCREAL', stick)).toBe(3000);
  });

  it('keeps an area or volume apart by the length unit where the file leaves its own unit out', async () => {
    const metre = await unitsOf('#3'), stick = await unitsOf('#5');
    const rope = await model('#30', "#30=IFCCONTEXTDEPENDENTUNIT(#20,.LENGTHUNIT.,'rope');");
    const other = extractProjectUnits(rope.source, rope.entityIndex);
    for (const [type, measure] of [[QuantityType.Area, 'IFCAREAMEASURE'], [QuantityType.Volume, 'IFCVOLUMEMEASURE']] as const) {
      expect(scaledQuantityValue(quantity(type), stick)).toMatch(/^3000 \? .*'stick'/);
      expect(scaledQuantityValue(quantity(type), other)).toMatch(/^3000 \? .*'rope'/);
      expect(scaledPropertyValue(3000, measure, stick)).toBe(scaledQuantityValue(quantity(type), stick));
      expect(scaledPropertyValue(3000, measure, other)).toBe(scaledQuantityValue(quantity(type), other));
      expect(scaledPropertyValue(3000, measure, metre)).toBe(3000);
    }
  });

  it('equals itself after the file was written again with other record numbers', async () => {
    const stick = await unitsOf('#5');
    const again = await model('#50', "#50=IFCCONTEXTDEPENDENTUNIT( #51, .LENGTHUNIT., 'stick' );\n#51=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);");
    const length = quantity(QuantityType.Length);
    expect(scaledQuantityValue(length, extractProjectUnits(again.source, again.entityIndex))).toBe(scaledQuantityValue(length, stick));
  });
});

describe('quantities and material volumes with an unusable unit (#14926)', () => {
  const VOLUME = `#40=IFCWALL('0Wall000000000000000001',$,'W',$,$,$,$,$,$);
#41=IFCQUANTITYVOLUME('NetVolume',$,$,12.,$);
#42=IFCELEMENTQUANTITY('0Qset000000000000000001',$,'Qto_WallBaseQuantities',$,$,(#41));
#43=IFCRELDEFINESBYPROPERTIES('0Rel0000000000000000001',$,$,$,(#40),#42);
#44=IFCMATERIAL('Concrete',$,$);
#45=IFCRELASSOCIATESMATERIAL('0Rel0000000000000000002',$,$,$,(#40),#44);`;

  it('does not report 12 of an unknown unit as 12 m³ of concrete', async () => {
    expect(extractMaterialVolumes(await model('#3,#7', VOLUME), 40)).toMatchObject({ elementVolume: null, complete: false });
    expect(extractMaterialVolumes(await model('#3', VOLUME), 40)).toMatchObject({ elementVolume: 12, complete: true });
  });

  it('does not take the factor of a force unit for a weight', async () => {
    const store = await model('#3', `#40=IFCWALL('0Wall000000000000000001',$,'W',$,$,$,$,$,$);
#41=IFCQUANTITYWEIGHT('GrossWeight',$,#46,5.,$);
#42=IFCELEMENTQUANTITY('0Qset000000000000000001',$,'Qto_WallBaseQuantities',$,$,(#41));
#43=IFCRELDEFINESBYPROPERTIES('0Rel0000000000000000001',$,$,$,(#40),#42);
#46=IFCSIUNIT(*,.FORCEUNIT.,.KILO.,.NEWTON.);`);
    const [weight] = extractQuantitiesOnDemand(store, 40)[0].quantities;
    expect(quantitySiScale(weight, extractProjectUnits(store.source, store.entityIndex))).toBeNaN();
  });
});

describe('a unit of the file by its name (#14926)', () => {
  const yard = (id: number, factor: number) => `#${id}=IFCCONVERSIONBASEDUNIT(#20,.LENGTHUNIT.,'YARD',#${id + 1});
#${id + 1}=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(${factor}),#3);`;

  it('has the size that the file gives it', async () => {
    const store = await model('#3', yard(50, 0.9144));
    expect(fileUnitByName(store, 'mm')?.siScale).toBe(0.001);
    expect(fileUnitByName(store, 'yd')?.siScale).toBe(0.9144);
  });

  it('is not guessed when the file has none of that name, or two of different sizes', async () => {
    const store = await model('#3', `${yard(50, 0.9144)}\n${yard(60, 0.914402)}`);
    expect(fileUnitByName(store, 'ft')).toBeNull();
    expect(fileUnitByName(store, 'yd')).toBeNull();
  });

  it('treats absent and zero offsets as the same unit', async () => {
    const withZeroOffset = `#60=IFCCONVERSIONBASEDUNITWITHOFFSET(#20,.LENGTHUNIT.,'YARD',#61,0.);\n#61=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.9144),#3);`;
    const store = await model('#3', `${yard(50, 0.9144)}\n${withZeroOffset}`);
    expect(fileUnitByName(store, 'yd')?.siScale).toBe(0.9144);
  });
});
