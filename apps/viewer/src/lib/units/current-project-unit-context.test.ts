/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildIfcxDataStore, IfcParser, readCurrentProjectUnits } from '@ifc-lite/parser';
import { parseIfcx } from '@ifc-lite/ifcx';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { propertyDisplayValue, quantityDisplayValue } from '@/components/viewer/properties/propertyDisplayValue';
import { currentProjectUnitContext } from './current-project-unit-context.js';

const STEP = (unitsInContext: string) => `ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0xScRe4drECQ4DMSqUjd6d',$,'P',$,$,$,$,$,${unitsInContext});
#2=IFCUNITASSIGNMENT((#3));
#4=IFCUNITASSIGNMENT((#5));
#5=IFCCONVERSIONBASEDUNIT(#6,.LENGTHUNIT.,'FOOT',#7);
#6=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#7=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(304.8),#3);
#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
ENDSEC;
END-ISO-10303-21;
`;

async function parse(source: string) {
  const bytes = new TextEncoder().encode(source);
  return new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
}

describe('project unit context with a mutation view (#11591)', () => {
  it('#14288 shows SI units on a stored parametric basin width', async () => {
    const bytes = Uint8Array.from(readFileSync(new URL('../../../public/samples/param-slice.ifcx', import.meta.url)));
    const result = await parseIfcx(bytes.buffer);
    const store = buildIfcxDataStore(result, bytes.buffer);
    const basin = result.pathToId.get('15bbc808-7d36-5635-991b-5c0be4ebb278')!;
    const width = store.properties.getForEntity(basin).find(set => set.name === 'IfcxParam_Values')
      ?.properties.find(prop => prop.name === 'width');
    assert.ok(width);
    // #14288: display defaults must not turn an invalid project selection into a valid unit context.
    for (const unit of ['VOLUMEUNIT', 'LENGTHUNIT']) {
      const current = readCurrentProjectUnits(store, undefined, Number.MAX_SAFE_INTEGER, new Set([unit]));
      assert.equal(current.status, 'unavailable');
      assert.equal(current.value, null);
    }
    for (const view of [null, new MutablePropertyView(store.properties, 'm')]) {
      const context = currentProjectUnitContext(store, view);
      assert.ok(context.value);
      assert.equal(propertyDisplayValue(width, context.value, {}).full, '0.6 m');
      assert.equal(propertyDisplayValue(width, context.value, { LENGTHUNIT: 'mm' }).full, '600 mm');
    }
  });

  it('#14288 shows ordinary IFCX quantities in SI and leaves unitless properties alone', async () => {
    const bytes = new TextEncoder().encode(JSON.stringify({
      header: { ifcxVersion: 'ifcx_alpha' },
      data: [{ path: 'wall', attributes: {
        'bsi::ifc::class': { code: 'IfcWall' },
        'bsi::ifc::v5a::Qto_WallBaseQuantities::Length': { type: 'IfcLengthMeasure', value: 0.6 },
        'bsi::ifc::v5a::Pset_Dimensions::Ratio': { type: 'IfcReal', value: 0.6 },
        'bsi::ifc::v5a::Pset_Dimensions::Width': { type: 'IfcLengthMeasure', value: 0.6 },
        'bsi::ifc::v5a::Pset_Dimensions::Depth': { type: 'IfcLengthMeasure', value: 600, unit: 'mm' },
        'bsi::ifc::v5a::Qto_WallBaseQuantities::Width': { type: 'IfcLengthMeasure', value: 600, unit: 'mm' },
      } }],
    }));
    const result = await parseIfcx(bytes.buffer);
    const store = buildIfcxDataStore(result, bytes.buffer);
    const view = new MutablePropertyView(store.properties, 'm');
    const context = currentProjectUnitContext(store, view);
    const wall = result.pathToId.get('wall')!;
    const quantity = result.quantities.getForEntity(wall).flatMap(set => set.quantities).find(q => q.name === 'Length');
    const ratio = store.properties.getForEntity(wall).flatMap(set => set.properties).find(prop => prop.name === 'Ratio');
    assert.ok(context.value && quantity && ratio);
    assert.equal(quantityDisplayValue(quantity, context.value, {}, 'en'), '0.6 m');
    assert.equal(propertyDisplayValue(ratio, context.value, {}).unit, null);
    const props = store.properties.getForEntity(wall).flatMap(set => set.properties);
    assert.equal(propertyDisplayValue(props.find(p => p.name === 'Width')!, context.value, {}).full, '0.6 m');
    const depth = props.find(p => p.name === 'Depth')!;
    assert.equal(propertyDisplayValue(depth, context.value, {}).full, '600 mm');
    assert.equal(propertyDisplayValue(depth, context.value, { LENGTHUNIT: 'm' }).full, '0.6 m');
    const width = result.quantities.getForEntity(wall).flatMap(set => set.quantities).find(q => q.name === 'Width')!;
    assert.equal(quantityDisplayValue(width, context.value, {}, 'en'), '600 mm');
    assert.equal(quantityDisplayValue(width, context.value, { LENGTHUNIT: 'm' }, 'en'), '0.6 m');
  });

  it('reports a project without UnitsInContext as available with SI defaults, like the source path', async () => {
    const store = await parse(STEP('$'));
    const withView = currentProjectUnitContext(store, new MutablePropertyView(store.properties, 'm'));
    const withoutView = currentProjectUnitContext(store, null);
    assert.equal(withView.status, 'available', String(withView.reason));
    assert.equal(withoutView.status, 'available');
    assert.equal(withView.value?.declaredCount, 0);
  });

  it('reads declared feet on both paths when UnitsInContext is set', async () => {
    const store = await parse(STEP('#4'));
    const context = currentProjectUnitContext(store, new MutablePropertyView(store.properties, 'm'));
    assert.equal(context.status, 'available');
    const foot = context.value?.unitForMeasure('IfcLengthMeasure');
    assert.equal(foot?.siScale, 0.3048);
    assert.deepEqual(foot, currentProjectUnitContext(store, null).value?.unitForMeasure('IfcLengthMeasure'));
  });

  for (const original of ['#2', '$']) it(`keeps an explicit clear unavailable when the saved slot was ${original} (#7357)`, async () => {
    const store = await parse(STEP(original));

    const view = new MutablePropertyView(store.properties, 'm');
    view.setPositionalAttribute(1, 8, '#2');
    view.setPositionalAttribute(1, 8, null);
    assert.equal(currentProjectUnitContext(store, view).status, 'unavailable');
  });
});
