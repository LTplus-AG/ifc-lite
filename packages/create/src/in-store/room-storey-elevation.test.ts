/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { IfcParser, resolveEffectiveEntityRecord } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { effectiveStoreyElevation } from './room-storey-elevation.js';

const MILLIMETRE_STOREY_FILE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0aaaTW4LLX4xv5uCqZZG01',$,'P',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#4=IFCBUILDING('0aaaTW4LLX4xv5uCqZZG04',$,'B',$,$,$,$,$,.ELEMENT.,9000.,$,$);
#5=IFCBUILDINGSTOREY('0aaaTW4LLX4xv5uCqZZG05',$,'Level 0',$,$,$,$,$,.ELEMENT.,1500.);
#6=IFCSPACE('0aaaTW4LLX4xv5uCqZZG06',$,'Space 1',$,$,$,$,$,.ELEMENT.,2750.);
#7=IFCRELAGGREGATES('0aaaTW4LLX4xv5uCqZZG07',$,$,$,#1,(#4));
#8=IFCRELAGGREGATES('0aaaTW4LLX4xv5uCqZZG08',$,$,$,#4,(#5));
ENDSEC;
END-ISO-10303-21;
`;

async function parseMillimetreStore() {
  const bytes = new TextEncoder().encode(MILLIMETRE_STOREY_FILE);
  return new IfcParser().parseColumnar(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), {
    disableWorkerScan: true,
  });
}

function elevationViaRecord(
  entity: { type: string; attributes: unknown[] },
  view: MutablePropertyView,
  id: number,
  schemaVersion: string | undefined,
  lengthUnitScale: number,
): number | undefined {
  const record = resolveEffectiveEntityRecord(entity, {
    retype: view.getEntityTypeMutation(id)?.newType,
    named: view.getAttributeMutationsForEntity(id).map(({ name, value }) => [name, value] as const),
    positional: view.getPositionalMutationsForEntity(id) ?? [],
  }, schemaVersion);
  const value = record.attributes[9];
  const raw = typeof value === 'number' ? value
    : typeof value === 'string' && value.trim() ? Number(value)
    : value && typeof value === 'object' && 'real' in value && typeof value.real === 'number'
      ? value.real
    : Array.isArray(value) && typeof value[1] === 'number' ? value[1]
    : Array.isArray(value) && typeof value[1] === 'string' && value[1].trim() ? Number(value[1])
    : undefined;
  return raw !== undefined && Number.isFinite(raw) ? raw * lengthUnitScale : undefined;
}

describe('effectiveStoreyElevation parity with resolveEffectiveEntityRecord', () => {
  it('unwraps { literal } values in positional edits, tuples, and created entities, and honors named/positional precedence', async () => {
    const store = await parseMillimetreStore();
    const scale = store.lengthUnitScale ?? 1;
    expect(scale).toBeCloseTo(0.001, 9);

    const viewNamed = new MutablePropertyView(store.properties, 'm1');
    viewNamed.setAttribute(5, 'Elevation', '3200');
    const expectedNamed = elevationViaRecord(
      { type: 'IFCBUILDINGSTOREY', attributes: ['0aaaTW4LLX4xv5uCqZZG05', null, 'Level 0', null, null, null, null, null, 'ELEMENT', 1500] },
      viewNamed,
      5,
      store.schemaVersion,
      scale,
    );
    expect(expectedNamed).toBeCloseTo(3.2, 6);
    expect(effectiveStoreyElevation(store, viewNamed, 5)).toBeCloseTo(expectedNamed!, 6);

    const viewPositional = new MutablePropertyView(store.properties, 'm1');
    viewPositional.setAttribute(5, 'Elevation', '3200');
    viewPositional.setPositionalAttribute(5, 9, { literal: '4100' });
    const expectedPositional = elevationViaRecord(
      { type: 'IFCBUILDINGSTOREY', attributes: ['0aaaTW4LLX4xv5uCqZZG05', null, 'Level 0', null, null, null, null, null, 'ELEMENT', 1500] },
      viewPositional,
      5,
      store.schemaVersion,
      scale,
    );
    expect(expectedPositional).toBeCloseTo(4.1, 6);
    expect(effectiveStoreyElevation(store, viewPositional, 5)).toBeCloseTo(expectedPositional!, 6);

    const viewTuple = new MutablePropertyView(store.properties, 'm1');
    viewTuple.setPositionalAttribute(5, 9, ['IFCLENGTHMEASURE', { literal: '4500' }]);
    const expectedTuple = elevationViaRecord(
      { type: 'IFCBUILDINGSTOREY', attributes: ['0aaaTW4LLX4xv5uCqZZG05', null, 'Level 0', null, null, null, null, null, 'ELEMENT', 1500] },
      viewTuple,
      5,
      store.schemaVersion,
      scale,
    );
    expect(expectedTuple).toBeCloseTo(4.5, 6);
    expect(effectiveStoreyElevation(store, viewTuple, 5)).toBeCloseTo(expectedTuple!, 6);

    const viewCreated = new MutablePropertyView(store.properties, 'm1');
    const editor = new StoreEditor(store, viewCreated);
    const created = editor.addEntity('IfcBuildingStorey', [
      '0aaaTW4LLX4xv5uCqZZ900', null, 'Roof', null, null, null, null, null, 'ELEMENT', { literal: '6400' },
    ]);
    const createdEntity = viewCreated.getNewEntity(created.expressId)!;
    const expectedCreated = elevationViaRecord(
      { type: createdEntity.type, attributes: createdEntity.attributes },
      viewCreated,
      created.expressId,
      store.schemaVersion,
      scale,
    );
    expect(expectedCreated).toBeCloseTo(6.4, 6);
    expect(effectiveStoreyElevation(store, viewCreated, created.expressId)).toBeCloseTo(expectedCreated!, 6);
  });

  it('matches resolveEffectiveEntityRecord cross-type retype rules for known and unknown source classes', async () => {
    const store = await parseMillimetreStore();
    const scale = store.lengthUnitScale ?? 1;

    // Known class IfcSpace (slot 9 is ElevationWithFlooring, NOT Elevation) retyped to IfcBuildingStorey:
    // resolveEffectiveEntityRecord resets slot 9 to null, so effectiveStoreyElevation falls back to hierarchy (0).
    const viewKnownRetype = new MutablePropertyView(store.properties, 'm1');
    viewKnownRetype.setEntityType(6, 'IfcBuildingStorey', undefined, 'IfcSpace');
    expect(elevationViaRecord(
      { type: 'IFCSPACE', attributes: ['0aaaTW4LLX4xv5uCqZZG06', null, 'Space 1', null, null, null, null, null, 'ELEMENT', 2750] },
      viewKnownRetype,
      6,
      store.schemaVersion,
      scale,
    )).toBeUndefined();
    expect(effectiveStoreyElevation(store, viewKnownRetype, 6)).toBe(0);

    // Same cross-type retype WITH an explicit named Elevation edit picks up the named value.
    viewKnownRetype.setAttribute(6, 'Elevation', '3000');
    expect(effectiveStoreyElevation(store, viewKnownRetype, 6)).toBeCloseTo(3.0, 6);

    // Unknown vendor source class retyped to IfcBuildingStorey: resolveEffectiveEntityRecord keeps
    // the positional list verbatim (keyword-only swap), so slot 9 (2750) is preserved.
    const viewUnknownRetype = new MutablePropertyView(store.properties, 'm1');
    const editor = new StoreEditor(store, viewUnknownRetype);
    const vendor = editor.addEntity('IfcCustomVendorStorey', [
      '0aaaTW4LLX4xv5uCqZZ901', null, 'Vendor', null, null, null, null, null, 'ELEMENT', 2750,
    ]);
    viewUnknownRetype.setEntityType(vendor.expressId, 'IfcBuildingStorey', undefined, 'IfcCustomVendorStorey');
    const vendorEntity = viewUnknownRetype.getNewEntity(vendor.expressId)!;
    const expectedUnknown = elevationViaRecord(
      { type: vendorEntity.type, attributes: vendorEntity.attributes },
      viewUnknownRetype,
      vendor.expressId,
      store.schemaVersion,
      scale,
    );
    expect(expectedUnknown).toBeCloseTo(2.75, 6);
    expect(effectiveStoreyElevation(store, viewUnknownRetype, vendor.expressId)).toBeCloseTo(expectedUnknown!, 6);

    // Same-class retype preserves slot 9.
    const viewSameRetype = new MutablePropertyView(store.properties, 'm1');
    viewSameRetype.setEntityType(5, 'IfcBuildingStorey', undefined, 'IfcBuildingStorey');
    expect(effectiveStoreyElevation(store, viewSameRetype, 5)).toBeCloseTo(1.5, 6);
  });
});
