/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14926: a rule with a bound in SI read a number whose unit cannot be read as
 * metres, so 3000 of an unknown unit passed "at least 2 m". It has no answer.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { PropertyValueType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { extractPropertiesOnDemand, IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { storedUnitScaleOf } from '../ids/stored-unit-scale.js';
import { evaluateFilterRules } from './filter-evaluate.js';
import type { FilterRule } from './filter-rules.js';

const OWN = '#32';
/** `lengthUnit` 31 is the metre, 33 a unit of length that says no size. */
async function parse(lengthUnit: 31 | 33, ownUnit = '$'): Promise<IfcDataStore> {
  const bytes = new TextEncoder().encode(`ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('t','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1= IFCPROJECT('0Proj000000000000000001',$,'P',$,$,$,$,$,#30);
#30= IFCUNITASSIGNMENT((#${lengthUnit}));
#31= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#32= IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#33= IFCCONTEXTDEPENDENTUNIT(#34,.LENGTHUNIT.,'stick');
#34= IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#101= IFCWALL('0WallA0000000000000001A',$,'Wall A',$,$,$,$,$,$);
#102= IFCWALL('0WallB0000000000000002A',$,'Wall B',$,$,$,$,$,$);
#110= IFCQUANTITYLENGTH('Width',$,${ownUnit},3000.,$);
#111= IFCELEMENTQUANTITY('0Qto00000000000000111A',$,'Qto_WallBaseQuantities',$,$,(#110));
#112= IFCRELDEFINESBYPROPERTIES('0Rel00000000000000112A',$,$,$,(#101),#111);
#113= IFCPROPERTYSINGLEVALUE('Height',$,IFCLENGTHMEASURE(3000.),${ownUnit});
#115= IFCPROPERTYSINGLEVALUE('Label',$,IFCLABEL('5'),$);
#114= IFCPROPERTYSET('0Pset00000000000000114A',$,'Pset_Dims',$,(#113,#115));
#116= IFCRELDEFINESBYPROPERTIES('0Rel00000000000000116A',$,$,$,(#101),#114);
ENDSEC;
END-ISO-10303-21;
`);
  return new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
}
const width = { kind: 'quantity', setName: 'Qto_WallBaseQuantities', quantityName: 'Width', op: 'gte', value: 2, valueUnit: 'si' } as const;
const height = { kind: 'property', setName: 'Pset_Dims', propertyName: 'Height', op: 'gte', value: '2', valueUnit: 'si' } as const;
const names = (store: IfcDataStore, rule: FilterRule) => evaluateFilterRules('m', store, [rule], 'AND').map((e) => e.name);

describe('a rule in SI on a value whose unit cannot be read (#14926)', () => {
  it('is refused by name rather than answered on the bare number', async () => {
    const store = await parse(33);
    assert.throws(() => names(store, width), /Qto_WallBaseQuantities\.Width cannot be compared: its unit in the model cannot be read/);
    assert.throws(() => names(store, height), /Pset_Dims\.Height cannot be compared/);
  });

  it('still answers what needs no unit, and what has one of its own', async () => {
    const store = await parse(33);
    assert.deepEqual(names(store, { ...height, op: 'isSet', value: '' }), ['Wall A']);
    assert.deepEqual(names(store, { ...height, propertyName: 'Label', op: 'gte', value: '2' }), ['Wall A']);
    // Without a bound in SI the numbers are compared as the file has them.
    assert.deepEqual(names(store, { ...width, valueUnit: undefined }), ['Wall A']);
    const own = await parse(33, OWN);
    assert.deepEqual(names(own, width), ['Wall A']);
    assert.deepEqual(names(own, { ...width, value: 4 }), []);
    assert.deepEqual(names(own, height), ['Wall A']);
  });

  it('takes the size of a copied property from the unit of that name in the file', async () => {
    // A copied element has the unit of a property by its name alone. Wall B gets 3000 in it, Wall A has 3000 mm.
    const store = await parse(31, OWN);
    const matches = (unit: string, value: string) => {
      const mutationView = new MutablePropertyView(null, 'm');
      mutationView.setOnDemandExtractor((id) => extractPropertiesOnDemand(store, id));
      mutationView.createPropertySet(102, 'Pset_Dims', [{ name: 'Height', value: 3000, type: PropertyValueType.Real, unit, dataType: 'IFCLENGTHMEASURE' }]);
      return evaluateFilterRules('m', store, [{ ...height, value }], 'AND', { mutationView }).map((e) => e.name).sort();
    };
    assert.deepEqual(matches('mm', '2'), ['Wall A', 'Wall B']);
    assert.deepEqual(matches('mm', '4'), []);
    assert.throws(() => matches('yd', '2'), /Pset_Dims\.Height cannot be compared/);
  });

  it('gives no SI value for an IDS export', async () => {
    const scale = async (unit: 31 | 33) => storedUnitScaleOf([{ id: 'm', store: await parse(unit) }]);
    assert.deepEqual((await scale(31))(width), { kind: 'scale', scale: 1 });
    const unknown = (await scale(33))(width);
    assert.equal(unknown.kind, 'unknown');
    assert.match(unknown.kind === 'unknown' ? unknown.reason : '', /unit of Qto_WallBaseQuantities\.Width cannot be read/);
  });
});
