/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14995: an omitted area or volume unit follows the square and cube of the
 * project's length unit everywhere, while a file with no units stays in SI and
 * an unreadable length unit leaves omitted areas and volumes unknown.
 */
import { describe, expect, it } from 'vitest';
import { IfcParser } from './index.js';
import { scaleMeasureValue } from './measure-unit-scale.js';
import { declareProjectUnits, declaredProjectUnits } from './project-unit-set.js';
import { extractProjectUnits } from './project-units.js';
import { projectUnitSiScale } from './quantity-scale.js';

async function model(units: string, extra = '') {
  return new IfcParser().parseColumnar(new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Proj000000000000000001',$,'P',$,$,$,$,$,${units ? '#2' : '$'});
${units ? `#2=IFCUNITASSIGNMENT((${units}));` : ''}
#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#4=IFCCONVERSIONBASEDUNIT(#10,.LENGTHUNIT.,'FOOT',#11);
#10=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#11=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#12);
#12=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#5=IFCCONTEXTDEPENDENTUNIT(#10,.LENGTHUNIT.,'stick');
${extra}
ENDSEC;
END-ISO-10303-21;
`).buffer as ArrayBuffer);
}

describe('omitted area and volume units follow the project length unit (#14995)', () => {
  it('derives mm² and mm³ from LENGTHUNIT = mm when area and volume are omitted', async () => {
    const store = await model('#3');
    const units = extractProjectUnits(store.source, store.entityIndex);
    expect(units.unitForMeasure('IfcAreaMeasure')).toEqual({ symbol: 'mm²', siScale: 1e-6 });
    expect(units.unitForMeasure('IfcVolumeMeasure')).toEqual({ symbol: 'mm³', siScale: 1e-9 });
    expect(projectUnitSiScale(units, 'AREAUNIT')).toBe(1e-6);
    expect(projectUnitSiScale(units, 'VOLUMEUNIT')).toBe(1e-9);
    // 38,673,056.82 mm² -> 38.673 m² (never 38,673,057 m²)
    expect(scaleMeasureValue(38673056.82, 'IfcAreaMeasure', units)).toBeCloseTo(38.67305682, 6);
    // 9,570,000,000 mm³ -> 9.57 m³
    expect(scaleMeasureValue(9570000000, 'IfcVolumeMeasure', units)).toBeCloseTo(9.57, 6);
  });

  it('derives ft² and ft³ from LENGTHUNIT = FOOT when area and volume are omitted', async () => {
    const store = await model('#4');
    const units = extractProjectUnits(store.source, store.entityIndex);
    expect(units.unitForMeasure('IfcAreaMeasure')?.symbol).toBe('ft²');
    expect(units.unitForMeasure('IfcAreaMeasure')?.siScale).toBeCloseTo(0.3048 ** 2, 12);
    expect(units.unitForMeasure('IfcVolumeMeasure')?.symbol).toBe('ft³');
    expect(units.unitForMeasure('IfcVolumeMeasure')?.siScale).toBeCloseTo(0.3048 ** 3, 12);
  });

  it('keeps SI m² and m³ when the file declares no units at all', async () => {
    const store = await model('');
    const units = extractProjectUnits(store.source, store.entityIndex);
    expect(units.unitForMeasure('IfcAreaMeasure')).toEqual({ symbol: 'm²', siScale: 1 });
    expect(units.unitForMeasure('IfcVolumeMeasure')).toEqual({ symbol: 'm³', siScale: 1 });
  });

  it('keeps omitted area and volume unknown when LENGTHUNIT cannot be read', async () => {
    const store = await model('#5');
    const units = extractProjectUnits(store.source, store.entityIndex);
    expect(units.unitForMeasure('IfcAreaMeasure')).toBeNull();
    expect(units.unitForMeasure('IfcVolumeMeasure')).toBeNull();
    expect(Number.isNaN(projectUnitSiScale(units, 'AREAUNIT'))).toBe(true);
    expect(Number.isNaN(projectUnitSiScale(units, 'VOLUMEUNIT'))).toBe(true);
  });

  it('derives omitted area and volume in a shared model while keeping other undeclared kinds and empty rooms unlabelled', () => {
    const known = {}, empty = {}, massOnly = {}, badLength = {};
    declareProjectUnits(known, new Map([['LENGTHUNIT', { symbol: 'mm', siScale: 0.001 }]]));
    declareProjectUnits(empty, new Map());
    declareProjectUnits(massOnly, new Map([['MASSUNIT', { symbol: 'kg', siScale: 1 }]]));
    declareProjectUnits(badLength, new Map([['LENGTHUNIT', null], ['MASSUNIT', { symbol: 'kg', siScale: 1 }]]));
    const units = declaredProjectUnits(known)!;
    expect(units.unitForMeasure('IfcAreaMeasure')).toEqual({ symbol: 'mm²', siScale: 1e-6 });
    expect(units.unitForMeasure('IfcVolumeMeasure')).toEqual({ symbol: 'mm³', siScale: 1e-9 });
    expect(units.unitForMeasure('IfcMassMeasure')).toBeNull();
    expect(declaredProjectUnits(massOnly)!.unitForMeasure('IfcAreaMeasure')).toEqual({ symbol: 'm²', siScale: 1 });
    expect(declaredProjectUnits(badLength)!.unitForMeasure('IfcAreaMeasure')).toBeNull();
    expect(declaredProjectUnits(empty)!.unitForMeasure('IfcAreaMeasure')).toBeNull();
    expect(declaredProjectUnits(empty)!.unitForMeasure('IfcVolumeMeasure')).toBeNull();
  });
});
