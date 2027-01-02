/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Compare and its details read a property in its own `Unit`, and list it when its value in SI changed. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DiffEntry } from '@ifc-lite/diff';
import type { MeshData } from '@ifc-lite/geometry';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import type { FederatedModel } from '../../store/types.js';
import { buildEntityFingerprints, type CompareRef } from './buildFingerprints.js';
import { describeChange } from './describeChange.js';

const WALL = 4, M = '#11', MM = '#12', K = '#13', C = '#14', KM = '#15', FOOT = '#16', US_FOOT = '#17';

function load(value: string, unit = '$', { projectUnits = `${M},${K}`, quantity = "IFCQUANTITYLENGTH('Length',$,$,3.,$)", property = `IFCPROPERTYSINGLEVALUE('Size',$,${value},${unit})`, second = '$' } = {}): Promise<IfcDataStore> {
  const text = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('0Project1aaaaaaaaaaaaa',$,'P',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((${projectUnits}));
#${WALL}=IFCWALL('0Wall1aaaaaaaaaaaaaaaa',$,'W',$,$,$,$,$,$);
#5=${property};
#6=IFCPROPERTYSET('0Pset1aaaaaaaaaaaaaaaa',$,'Pset_X',$,(#5,#21));
#21=IFCPROPERTYSINGLEVALUE('${second === '$' ? 'Other' : 'Size'}',$,${second},$);
#7=IFCRELDEFINESBYPROPERTIES('0RelPs1aaaaaaaaaaaaaaa',$,$,$,(#${WALL}),#6);
#8=${quantity};
#9=IFCELEMENTQUANTITY('0Qset1aaaaaaaaaaaaaaaa',$,'Qto_WallBaseQuantities',$,$,(#8));
#10=IFCRELDEFINESBYPROPERTIES('0RelQt1aaaaaaaaaaaaaaa',$,$,$,(#${WALL}),#9);
#11=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#12=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#13=IFCSIUNIT(*,.THERMODYNAMICTEMPERATUREUNIT.,$,.KELVIN.);
#14=IFCSIUNIT(*,.THERMODYNAMICTEMPERATUREUNIT.,$,.DEGREE_CELSIUS.);
#15=IFCSIUNIT(*,.LENGTHUNIT.,.KILO.,.METRE.);
#16=IFCCONVERSIONBASEDUNIT(#18,.LENGTHUNIT.,'FOOT',#19);
#17=IFCCONVERSIONBASEDUNIT(#18,.LENGTHUNIT.,'FOOT',#20);
#18=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#19=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#11);
#20=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3148),#11);
#22=IFCSIUNIT(*,.PRESSUREUNIT.,$,.PASCAL.);
#23=IFCSIUNIT(*,.PRESSUREUNIT.,.GIGA.,.PASCAL.);
#24=IFCSIUNIT(*,.PRESSUREUNIT.,.MEGA.,.PASCAL.);
ENDSEC;
END-ISO-10303-21;
`;
  return new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer, { disableWorkerScan: true });
}

/** Whether the compare calls the wall changed, and the rows of its details. */
async function compare(a: Promise<IfcDataStore>, b: Promise<IfcDataStore>) {
  const stores = [await a, await b];
  const hashes = await Promise.all(stores.map(async (store) => (await buildEntityFingerprints({
    modelId: 'A', store, meshes: [{ expressId: WALL, geometryHash: 7n } as MeshData], idOffset: 0,
  })).find((f) => f.ref.localId === WALL)!.dataHash));
  const side = (modelId: string) => ({ key: 'k', ifcType: 'IfcWall', dataHash: modelId, ref: { modelId, localId: WALL, globalId: WALL } });
  const entry: DiffEntry<CompareRef> = { key: 'k', state: 'modified', changeKinds: ['data'], base: side('A'), head: side('B') };
  const detail = describeChange(entry, new Map(stores.map((store, i) => ['AB'[i], { ifcDataStore: store, geometryResult: null } as FederatedModel])));
  return { changed: hashes[0] !== hashes[1], rows: detail!.data.map((row) => `${row.name}: ${row.before} -> ${row.after}`) };
}

const length = (value: string) => `IFCLENGTHMEASURE(${value})`, temperature = (value: string) => `IFCTHERMODYNAMICTEMPERATUREMEASURE(${value})`;
const SAME = { changed: false, rows: [] };

describe('compare reads a property in its own unit', () => {
  it('and one value in two units is no change', async () => {
    assert.deepEqual(await compare(load(length('2.5')), load(length('2500.'), MM)), SAME);
    assert.deepEqual(await compare(load('IFCREAL(2.5)', M), load('IFCREAL(2500.)', MM)), SAME);
    assert.deepEqual(await compare(load(temperature('20.'), C), load(temperature('293.15'))), SAME);
  });

  it('and the same number in two units is one, shown with the units', async () => {
    assert.deepEqual(await compare(load(length('2.5')), load(length('2.5'), MM)), { changed: true, rows: ['Size: 2.5 m -> 2.5 mm'] });
    assert.deepEqual(await compare(load(temperature('20.'), C), load(temperature('20.'))), { changed: true, rows: ['Size: 20 °C -> 20 K'] });
  });

  it('and a plain number that becomes a length is a change, shown with the unit', async () => {
    assert.deepEqual(await compare(load('IFCREAL(2.)'), load(length('2.'))), { changed: true, rows: ['Size: 2 -> 2 m'] });
    assert.deepEqual(await compare(load(length('2.')), load('IFCREAL(2.)')), { changed: true, rows: ['Size: 2 m -> 2'] });
  });

  it('and a change in one unit is shown as the file has it', async () => {
    assert.deepEqual(await compare(load(length('2500.'), MM), load(length('3000.'), MM)), { changed: true, rows: ['Size: 2500 -> 3000'] });
  });
});

describe('the details of a change', () => {
  it('do not list one value in two project units, neither a property nor a quantity', async () => {
    const mm = { projectUnits: `${MM},${C}`, quantity: "IFCQUANTITYLENGTH('Length',$,$,3000.,$)" };
    assert.deepEqual(await compare(load(length('2.5')), load(length('2500.'), '$', mm)), SAME);
    assert.deepEqual(await compare(load(temperature('293.15')), load(temperature('20.'), '$', mm)), SAME);
  });

  it('show small values that differ with digits that tell them apart, a property and a quantity', async () => {
    const km = (quantity: string) => ({ projectUnits: KM, quantity: `IFCQUANTITYLENGTH('Length',$,$,${quantity},$)` });
    assert.deepEqual(await compare(load(length('0.00001'), '$', km('3.')), load(length('0.00002'), '$', km('3.'))), { changed: true, rows: ['Size: 0.00001 -> 0.00002'] });
    assert.deepEqual(await compare(load(length('3.'), '$', km('0.00001')), load(length('3.'), '$', km('0.00002'))), { changed: true, rows: ['Length: 0.00001 -> 0.00002'] });
    assert.deepEqual(await compare(load(length('1.00001'), KM), load(length('1.00002'), KM)), { changed: true, rows: ['Size: 1.00001 -> 1.00002'] });
  });

  it('do not list float noise, and keep 4 decimals where they tell the values apart', async () => {
    const noise = { quantity: "IFCQUANTITYLENGTH('Length',$,$,3.0000001,$)" };
    assert.deepEqual(await compare(load(length('3.5')), load(length('3.5000001'), '$', noise)), SAME);
    assert.deepEqual(await compare(load(length('3.5000001')), load(length('4.123456'))), { changed: true, rows: ['Size: 3.5 -> 4.1235'] });
  });

  it('never show a value as 0 that the comparison does not take as 0, and never show -0', async () => {
    const size = async (a: [string, string?], b: [string, string?]) => (await compare(load(length(a[0]), a[1]), load(length(b[0]), b[1]))).rows;
    assert.deepEqual(await size(['-0.00001', KM], ['0.', KM]), ['Size: -0.00001 -> 0']);
    assert.deepEqual(await size(['-0.00001', KM], ['0.00001', KM]), ['Size: -0.00001 -> 0.00001']);
    assert.deepEqual(await size(['0.00001', KM], ['20.', MM]), ['Size: 0.00001 km -> 20 mm']);
    assert.deepEqual(await size(['0.00001', KM], ['0.', M]), ['Size: 0.00001 km -> 0 m']);
    assert.deepEqual(await size(['0.00001', KM], ['0.00011', KM]), ['Size: 0.00001 -> 0.00011']);
    const quantity = (value: string) => load(length('3.'), '$', { quantity: `IFCQUANTITYLENGTH('Length',$,${KM},${value},$)` });
    assert.deepEqual((await compare(quantity('-0.00001'), quantity('0.'))).rows, ['Length: -0.00001 -> 0']);
    assert.deepEqual((await compare(quantity('0.00001'), quantity('0.00011'))).rows, ['Length: 0.00001 -> 0.00011']);
  });

  it('show a value as 0 that the comparison takes as 0', async () => {
    assert.deepEqual((await compare(load(length('1.E-17')), load(length('5.')))).rows, ['Size: 0 -> 5']);
    assert.deepEqual((await compare(load(length('-1.E-17')), load(length('5.')))).rows, ['Size: 0 -> 5']);
    assert.deepEqual((await compare(load(temperature('-1.E-17'), C), load(temperature('5.'), C))).rows, ['Size: 0 -> 5']);
    assert.deepEqual((await compare(load(length('0.01'), MM), load(length('5.'), MM))).rows, ['Size: 0.01 -> 5'], 'other rows keep their digits');
    assert.deepEqual(await compare(load(length('-1.E-17')), load(length('0.'))), SAME);
    assert.deepEqual(await compare(load('IFCREAL(-1.E-17)'), load('IFCREAL(0.)')), SAME);
    assert.deepEqual(await compare(load('IFCREAL(2.E-16)'), load('IFCREAL(4.E-16)')), SAME);
    assert.deepEqual((await compare(load('IFCREAL(-1.E-17)'), load('IFCREAL(5.)'))).rows, ['Size: 0 -> 5']);
  });

  it('list a small number without a unit against 0, and a tiny one in a measure', async () => {
    assert.deepEqual(await compare(load('IFCREAL(0.000012)'), load('IFCREAL(0.)')), { changed: true, rows: ['Size: 0.000012 -> 0'] });
    assert.deepEqual(await compare(load('IFCREAL(2.E-10)'), load('IFCREAL(0.)')), { changed: true, rows: ['Size: 2e-10 -> 0'] });
    assert.deepEqual(await compare(load('IFCVAPORPERMEABILITYMEASURE(1.E-16)'), load('IFCVAPORPERMEABILITYMEASURE(0.)')), { changed: true, rows: ['Size: 1e-16 -> 0'] });
  });

  it('list the same number of a quantity in another unit', async () => {
    const mm = { quantity: `IFCQUANTITYLENGTH('Length',$,${MM},3.,$)` };
    assert.deepEqual(await compare(load(length('2.5')), load(length('2.5'), '$', mm)), { changed: true, rows: ['Length: 3 m -> 3 mm'] });
  });

  it('list small values that differ, with digits that show it', async () => {
    const area = (value: string) => ({ quantity: `IFCQUANTITYAREA('Area',$,$,${value},$)` });
    assert.deepEqual(await compare(load('IFCREAL(1.2E-5)'), load('IFCREAL(2.4E-5)')), { changed: true, rows: ['Size: 0.000012 -> 0.000024'] });
    assert.deepEqual(await compare(load('IFCREAL(1.23456E-5)'), load('IFCREAL(0.5)')), { changed: true, rows: ['Size: 0.00001235 -> 0.5'] });
    assert.deepEqual(await compare(load(length('0.000012')), load(length('0.000024'))), { changed: true, rows: ['Size: 0.000012 -> 0.000024'] });
    assert.deepEqual(await compare(load('IFCREAL(2.E-15)'), load('IFCREAL(4.E-15)')), { changed: true, rows: ['Size: 2e-15 -> 4e-15'] });
    assert.deepEqual(await compare(load('IFCREAL(1.)', '$', area('0.000012')), load('IFCREAL(1.)', '$', area('0.000024'))), { changed: true, rows: ['Area: 0.000012 -> 0.000024'] });
    assert.deepEqual(await compare(load(length('0.00001'), KM), load(length('20.'), MM)), { changed: true, rows: ['Size: 0.00001 km -> 20 mm'] });
  });

  it('list large whole numbers that differ', async () => {
    assert.deepEqual(await compare(load('IFCINTEGER(10012345678901)'), load('IFCINTEGER(10012345678902)')), { changed: true, rows: ['Size: 10012345678901 -> 10012345678902'] });
  });

  it('do not list noise', async () => {
    assert.deepEqual(await compare(load('IFCREAL(3.5)'), load('IFCREAL(3.5000001)')), SAME);
    assert.deepEqual(await compare(load(length('0.')), load(length('0.0000005'))), SAME);
  });

  it('do not list a large value that only changed its unit', async () => {
    const Pa = '#22', GPa = '#23', MPa = '#24';
    const pressure = (value: string, unit: string) => load(`IFCPRESSUREMEASURE(${value})`, unit, { projectUnits: '#22' });
    assert.deepEqual(await compare(pressure('260.958', GPa), pressure('260958000000.', Pa)), SAME);
    assert.deepEqual(await compare(pressure('260958.', MPa), pressure('260.958', GPa)), SAME);
    assert.deepEqual(await compare(pressure('260.958', GPa), pressure('260958000001.', Pa)), { changed: true, rows: ['Size: 260.958 GPa -> 260958000001 Pa'] });
    assert.deepEqual(await compare(pressure('1234567890123456.', Pa), pressure('1234567890123457.', Pa)), { changed: true, rows: ['Size: 1234567890123456 -> 1234567890123457'] });
  });

  it('take a length up to 1e11 m in m and in mm as one, and keep real differences of any size', async () => {
    const same = (metres: string, millimetres: string) => compare(load(length(metres)), load(length(millimetres), MM));
    for (const [metres, millimetres] of [['5264868310.31035', '5264868310310.35'], ['10000000000.125', '10000000000125.'], ['99999999999.1257', '99999999999125.7']]) {
      assert.deepEqual(await same(metres, millimetres), SAME, metres);
    }
    assert.deepEqual(await compare(load('IFCPRESSUREMEASURE(559512755.23345)', '#22'), load('IFCPRESSUREMEASURE(559.51275523345)', '#24')), SAME);
    assert.equal((await same('99999999999.1257', '99999999999125.8')).changed, true);
    assert.deepEqual(await same('1000000000000.125', '1000000000000125.'), SAME);
    assert.deepEqual(await compare(load(length('1000000000000.125')), load(length('1000000000000.126'))), { changed: true, rows: ['Size: 1000000000000.125 -> 1000000000000.126'] });
    assert.deepEqual(await compare(load(length('1000000000000125.'), MM), load(length('1000000000000126.'), MM)), { changed: true, rows: ['Size: 1000000000000125 -> 1000000000000126'] });
    assert.equal((await same('1000000000000.125', '1000000000000126.')).changed, true);
  });

  it('list a change of either of two properties with one name', async () => {
    const two = (first: string, second: string) => load(`IFCLABEL('${first}')`, '$', { second: `IFCLABEL('${second}')` });
    assert.deepEqual(await compare(two('a', 'b'), two('c', 'b')), { changed: true, rows: ['Size: a -> c'] });
    assert.deepEqual(await compare(two('a', 'b'), two('b', 'c')), { changed: true, rows: ['Size: a -> c'] });
    assert.deepEqual(await compare(two('a', 'b'), two('b', 'a')), SAME);
    assert.deepEqual(await compare(two('a', 'a'), load("IFCLABEL('a')", '$', { second: '$' })), { changed: true, rows: ['Other: undefined -> ∅', 'Size: a -> undefined'] });
  });

  it('say that a range or a list became a single value', async () => {
    const as = (property: string) => load('', '$', { property });
    assert.deepEqual(await compare(as("IFCPROPERTYBOUNDEDVALUE('Size',$,IFCREAL(20.),$,$,$)"), load('IFCREAL(20.)')), { changed: true, rows: ['Size: 20 (range) -> 20'] });
    assert.deepEqual(await compare(as("IFCPROPERTYLISTVALUE('Size',$,(IFCREAL(20.)),$)"), load('IFCREAL(20.)')), { changed: true, rows: ['Size: 20 (list) -> 20'] });
  });

  it('never show the same text on both sides', async () => {
    const quantity = (value: string) => ({ quantity: `IFCQUANTITYLENGTH('Length',$,${KM},${value},$)` });
    assert.deepEqual(await compare(load(length('1.00001'), KM), load(length('1.00002'), KM)), { changed: true, rows: ['Size: 1.00001 -> 1.00002'] });
    assert.deepEqual(await compare(load('IFCREAL(1.)', '$', quantity('1.00001')), load('IFCREAL(1.)', '$', quantity('1.00002'))), { changed: true, rows: ['Length: 1.00001 -> 1.00002'] });
    assert.deepEqual(await compare(load('IFCREAL(2.)'), load("IFCLABEL('2')")), { changed: true, rows: ['Size: 2 (IFCREAL) -> 2 (IFCLABEL)'] });
    const feet = await compare(load(length('3.'), FOOT), load(length('3.'), US_FOOT));
    assert.deepEqual(feet, { changed: true, rows: ['Size: 3 (SI: 0.9144) -> 3 (SI: 0.9444)'] });
  });
});
