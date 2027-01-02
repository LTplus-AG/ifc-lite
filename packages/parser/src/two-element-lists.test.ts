/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #16136: two-element STEP lists such as `RelatedElements=(#100,#101)`,
 * `SurfaceReinforcement1=(0.0005,0.0005)`, or string pairs `('IFCWALL','A')`
 * must not be flattened as typed values by `namedAttributeValues` or other
 * readers. Real STEP typed values (`IFCREAL`, `IFCBOOLEAN`, `IFCLABEL`,
 * `IFCLOGICAL`, and overlay `{ typed }` values) stay unchanged.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser, extractAllEntityAttributes, extractProjectUnits } from './index.js';
import { namedAttributeValues } from './columnar-parser-root-attributes.js';
import { effectiveMetadataRecord, SOURCE_ONLY_VIEW, type MetadataReadView } from './effective-metadata-record.js';
import { parsePropertyValue } from './property-value-parser.js';
import { extractElevation } from './spatial-hierarchy-attributes.js';
import { planeAngleUnitToDegrees } from './georef-coordinate-operation.js';
import { decodedStepArray } from './decoded-step-kind.js';
import type { IfcAttributeValue, IfcEntity } from '@ifc-lite/data';

const MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('two-element-lists.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0PROJ00000000000000001',$,'Proj',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#4));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#4=IFCCONVERSIONBASEDUNIT(#5,.LENGTHUNIT.,'BROKEN_PAIR',#6);
#5=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#6=IFCMEASUREWITHUNIT((1.0,0.3048),#3);
#10=IFCBUILDINGSTOREY('0STOR00000000000000010',$,'L1',$,$,$,$,$,.ELEMENT.,(1.0,2.5));
#15=IFCSURFACEREINFORCEMENTAREA('Mesh-1',(0.0005,0.0005),(0.0004,0.0004,0.0004),0.0001);
#16=IFCPERSON('id-1','Doe','Jane',('IFCWALL','A'),('Dr.','Ing.'),$,$,$);
#17=IFCCOSTVALUE('Cost-1',$,IFCREAL(42.5),$,$,$,$,$,$,$);
#18=IFCPROPERTYSINGLEVALUE('Flag',$,IFCBOOLEAN(.T.),$);
#19=IFCPROPERTYSINGLEVALUE('Unknown',$,IFCLOGICAL(.U.),$);
#20=IFCPROPERTYSINGLEVALUE('Label',$,IFCLABEL('Fire-Rated'),$);
#21=IFCPROPERTYSINGLEVALUE('BadList',$,(10,20),$);
#100=IFCWALL('0WALL00000000000000100',$,'W-1',$,$,$,$,$,.STANDARD.);
#101=IFCWALL('0WALL00000000000000101',$,'W-2',$,$,$,$,$,.STANDARD.);
#300=IFCRELCONTAINEDINSPATIALSTRUCTURE('0RELC00000000000000300',$,'Rel-1',$,(#100,#101),#10);
ENDSEC;
END-ISO-10303-21;
`;

async function parseTestModel() {
  const bytes = new TextEncoder().encode(MODEL);
  return new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
}

describe('two-element STEP lists are not treated as typed values (#16136)', () => {
  it('omits two-element reference, numeric, and string lists in extractAllEntityAttributes', async () => {
    const store = await parseTestModel();

    const relAttrs = extractAllEntityAttributes(store, 300);
    expect(relAttrs.find((a) => a.name === 'RelatedElements')).toBeUndefined();
    expect(relAttrs).toEqual([
      { name: 'Name', value: 'Rel-1' },
      { name: 'RelatingStructure', value: 10 },
    ]);

    const reinfAttrs = extractAllEntityAttributes(store, 15);
    expect(reinfAttrs.find((a) => a.name === 'SurfaceReinforcement1')).toBeUndefined();
    expect(reinfAttrs.find((a) => a.name === 'SurfaceReinforcement2')).toBeUndefined();
    expect(reinfAttrs).toEqual([
      { name: 'Name', value: 'Mesh-1' },
      { name: 'ShearReinforcement', value: 0.0001 },
    ]);

    const personAttrs = extractAllEntityAttributes(store, 16);
    expect(personAttrs.find((a) => a.name === 'MiddleNames')).toBeUndefined();
    expect(personAttrs.find((a) => a.name === 'PrefixTitles')).toBeUndefined();
    expect(personAttrs).toEqual([
      { name: 'Identification', value: 'id-1' },
      { name: 'FamilyName', value: 'Doe' },
      { name: 'GivenName', value: 'Jane' },
    ]);
  });

  it('preserves real STEP typed values in extractAllEntityAttributes', async () => {
    const store = await parseTestModel();

    expect(extractAllEntityAttributes(store, 17)).toEqual([
      { name: 'Name', value: 'Cost-1' },
      { name: 'AppliedValue', value: 42.5 },
    ]);
    expect(extractAllEntityAttributes(store, 18)).toEqual([
      { name: 'Name', value: 'Flag' },
      { name: 'NominalValue', value: true },
    ]);
    expect(extractAllEntityAttributes(store, 19)).toEqual([
      { name: 'Name', value: 'Unknown' },
    ]);
    expect(extractAllEntityAttributes(store, 20)).toEqual([
      { name: 'Name', value: 'Label' },
      { name: 'NominalValue', value: 'Fire-Rated' },
    ]);
  });

  it('preserves real typed values and rejects two-element lists through overlays and edited stores', async () => {
    const store = await parseTestModel();

    const positionalById = new Map<number, ReadonlyMap<number, IfcAttributeValue>>([
      [17, new Map<number, IfcAttributeValue>([[2, { typed: { type: 'IfcReal', value: 99.25 } }]])],
      [15, new Map<number, IfcAttributeValue>([[1, [0.001, 0.002]]])],
    ]);
    const view: MetadataReadView = {
      ...SOURCE_ONLY_VIEW,
      getMutationRevision: () => 1,
      getPositionalMutationsForEntity: (id) => positionalById.get(id) ?? null,
    };

    const editedCost = effectiveMetadataRecord(store, 17, view);
    expect(editedCost).not.toBeNull();
    expect(namedAttributeValues(editedCost!.type, editedCost!.attributes, undefined, store.schemaVersion)).toEqual([
      { name: 'Name', value: 'Cost-1' },
      { name: 'AppliedValue', value: 99.25 },
    ]);

    const editedReinf = effectiveMetadataRecord(store, 15, view);
    expect(editedReinf).not.toBeNull();
    expect(
      namedAttributeValues(editedReinf!.type, editedReinf!.attributes, undefined, store.schemaVersion)
        .find((a) => a.name === 'SurfaceReinforcement1'),
    ).toBeUndefined();

    // A source two-element list whose first string looks like an IFC name (`('IFCWALL','A')`)
    // must remain a list after `effectiveMetadataRecord` copies the decoded attributes.
    const overlaidPerson = effectiveMetadataRecord(store, 16, view);
    expect(overlaidPerson).not.toBeNull();
    expect(
      namedAttributeValues(overlaidPerson!.type, overlaidPerson!.attributes, undefined, store.schemaVersion)
        .find((a) => a.name === 'MiddleNames'),
    ).toBeUndefined();
  });

  it('does not misread two-element lists as typed values in property values, units, or storey elevation', async () => {
    const store = await parseTestModel();

    // Storey #10 has Elevation=(1.0,2.5) (a two-element list, not a typed measure)
    expect(extractElevation(10, store.source, store.entityIndex)).toBeUndefined();

    // Conversion unit #4 has ValueComponent=(1.0,0.3048) (a two-element list, not a typed measure)
    const units = extractProjectUnits(store.source, store.entityIndex);
    expect(units.unitForMeasure('IFCLENGTHMEASURE')).toBeNull();

    // Property #21 has NominalValue=(10,20) — must not invent dataType "10" and value 20
    const entity = store.getEntity(21);
    expect(entity).not.toBeNull();
    const parsed = parsePropertyValue(entity!);
    expect(parsed.dataType).toBeUndefined();
    expect(parsed.value).not.toBe(20);
  });

  it('rejects two-element lists in georef-coordinate-operation while keeping real typed measures', () => {
    const entities = new Map<number, IfcEntity>([
      [1, { expressId: 1, type: 'IFCSIUNIT', attributes: ['*', '.PLANEANGLEUNIT.', null, '.RADIAN.'] }],
      [2, { expressId: 2, type: 'IFCMEASUREWITHUNIT', attributes: [decodedStepArray([1.0, 0.017453292519943295], false), 1] }],
      [3, { expressId: 3, type: 'IFCCONVERSIONBASEDUNIT', attributes: [null, '.PLANEANGLEUNIT.', 'BROKEN', 2] }],
      [4, { expressId: 4, type: 'IFCMEASUREWITHUNIT', attributes: [decodedStepArray(['IFCPLANEANGLEMEASURE', 0.017453292519943295], true), 1] }],
      [5, { expressId: 5, type: 'IFCCONVERSIONBASEDUNIT', attributes: [null, '.PLANEANGLEUNIT.', 'DEGREE', 4] }],
    ]);
    const resolve = (id: number) => entities.get(id);
    expect(planeAngleUnitToDegrees(3, resolve)).toBeUndefined();
    expect(planeAngleUnitToDegrees(5, resolve)).toBeCloseTo(1, 9);
  });
});
