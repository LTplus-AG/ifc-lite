/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `IfcDoorLiningProperties`, `IfcDoorPanelProperties`, `IfcWindowLiningProperties`
 * and `IfcWindowPanelProperties` are property sets whose properties are their
 * own attributes. The on-demand readers kept only `IfcPropertySet`, so a door
 * or window type returned none of them although the IDS bridge read them (#12375).
 */

import { describe, it, expect, vi } from 'vitest';
import { PropertyValueType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import {
  EntityExtractor,
  IfcParser,
  extractPredefinedPropertySetNames,
  extractTypeEntityOwnProperties,
  extractTypePropertiesOnDemand,
  readPredefinedPropertySet,
} from '../src/index.js';

// Millimetre project. Door type #20 owns a lining, a panel, a nameless lining,
// an all-unset lining and an ordinary IfcPropertySet. A type reaches its
// predefined sets through `HasPropertySets`, where IFC4 and IFC2X3 put them.
const IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('','2026-12-02T00:00:00',(),(),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('1hqIFTRjfV6AWq_bMtnZwI',$,$,$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#3=IFCUNITASSIGNMENT((#2));
#10=IFCDOOR('0Bd9sN2uK6fQ1oM5lR3zT0',$,'D1',$,$,$,$,$,2100.,900.,$,$,$);
#20=IFCDOORTYPE('2Yv7qL0sH4bN9mK3jP1xR8',$,'DT',$,$,(#21,#22,#23,#24,#25,#28),$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$);
#5=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,1);
#21=IFCDOORLININGPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU1',#5,'Door Lining',$,100.,50.,$,$,$,$,$,$,$,$,$,$,$);
#22=IFCDOORPANELPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU2',$,'Door Panel',$,40.,.SWINGING.,0.9,.RIGHT.,$);
#23=IFCDOORLININGPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU3',$,$,$,100.,$,$,$,$,$,$,$,$,$,$,$,$);
#24=IFCDOORLININGPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU4',$,'Empty Lining',$,$,$,$,$,$,$,$,$,$,$,$,$,$);
#28=IFCDOORLININGPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU8',$,'',$,100.,$,$,$,$,$,$,$,$,$,$,$,$);
#25=IFCPROPERTYSET('1Ce0tO3vL7gR2pN6mS4aU5',$,'Pset_DoorCommon',$,(#26));
#26=IFCPROPERTYSINGLEVALUE('Reference',$,IFCIDENTIFIER('D-01'),$);
#50=IFCREINFORCEMENTDEFINITIONPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU9',$,'Reinforcement',$,'',());
#27=IFCRELDEFINESBYTYPE('2Df1uP4wM8hS3qO7nT5bV2',$,$,$,(#10),#20);
#40=IFCWINDOW('0Bd9sN2uK6fQ1oM5lR3zT1',$,'W1',$,$,$,$,$,1200.,900.,$,$,$);
#41=IFCWINDOWTYPE('2Yv7qL0sH4bN9mK3jP1xR9',$,'WT',$,$,(#42,#43),$,$,$,.WINDOW.,.SINGLE_PANEL.,$,$);
#42=IFCWINDOWLININGPROPERTIES('3Eg2vQ5xN9iT4rP8oU6cW1',$,'Window Lining',$,60.,30.,$,$,$,$,$,$,$,$,$,$);
#43=IFCWINDOWPANELPROPERTIES('3Eg2vQ5xN9iT4rP8oU6cW3',$,'Window Panel',$,.SIDEHUNGRIGHTHAND.,.LEFT.,0.8,0.5,$);
#44=IFCRELDEFINESBYTYPE('2Df1uP4wM8hS3qO7nT5bV3',$,$,$,(#40),#41);
ENDSEC;
END-ISO-10303-21;
`;

async function parse() {
  const bytes = new TextEncoder().encode(IFC);
  return new IfcParser().parseColumnar(bytes.buffer.slice(0) as ArrayBuffer);
}

describe('predefined property sets on the on-demand readers (#12375)', () => {
  it('lists a type\'s lining and panel sets by their Name, with the ordinary set as control', async () => {
    const store = await parse();
    const type = extractTypePropertiesOnDemand(store, 10);
    expect(type?.properties.map((s) => s.name)).toEqual(['Door Lining', 'Door Panel', 'Pset_DoorCommon']);
    // The flag, not the name, says the set is read-only; the ordinary set carries none.
    expect(type?.properties.map((s) => s.predefined)).toEqual([true, true, undefined]);
  });

  it('reads the attributes after the set header, as written, with the schema type', async () => {
    const store = await parse();
    const sets = extractTypePropertiesOnDemand(store, 10)!.properties;
    const lining = sets.find((s) => s.name === 'Door Lining')!;
    expect(lining.globalId).toBe('1Ce0tO3vL7gR2pN6mS4aU1');
    expect(lining.properties.map((p) => p.name)).toEqual(['LiningDepth', 'LiningThickness']);
    expect(lining.properties[0]).toMatchObject({ value: 100, type: PropertyValueType.Real, dataType: 'IFCPOSITIVELENGTHMEASURE' });
    expect(lining.properties.some((p) => p.unit !== undefined)).toBe(false);

    const panel = sets.find((s) => s.name === 'Door Panel')!;
    expect(panel.properties.map((p) => [p.name, p.value])).toEqual([
      ['PanelDepth', 40], ['PanelOperation', 'SWINGING'], ['PanelWidth', 0.9], ['PanelPosition', 'RIGHT'],
    ]);
    expect(panel.properties.find((p) => p.name === 'PanelOperation')?.type).toBe(PropertyValueType.String);
    expect(panel.properties.find((p) => p.name === 'PanelWidth')?.type).toBe(PropertyValueType.Real);
  });

  it('leaves out a nameless set and a set with no valued attribute', async () => {
    const store = await parse();
    expect(readPredefinedPropertySet(store, 23, 'IFCDOORLININGPROPERTIES')).toBeNull();
    expect(readPredefinedPropertySet(store, 28, 'IFCDOORLININGPROPERTIES')).toBeNull();
    const names = extractTypePropertiesOnDemand(store, 10)!.properties.map((s) => s.name);
    expect(names).not.toContain('');
    expect(names).not.toContain('Empty Lining');
  });

  it('names the empty record for the edit guard while the display readers still omit it', async () => {
    const store = await parse();
    const view = new MutablePropertyView(null, 'm');
    expect(extractPredefinedPropertySetNames(store, 20, view)).toEqual(expect.arrayContaining(['Door Lining', 'Empty Lining']));
    expect(extractPredefinedPropertySetNames(store, 20, view)).not.toContain('Pset_DoorCommon');
    expect(extractTypeEntityOwnProperties(store, 20).map((s) => s.name)).not.toContain('Empty Lining');
  });

  it('reads the type object\'s own sets when it is the selected entity', async () => {
    const store = await parse();
    expect(extractTypeEntityOwnProperties(store, 20).map((s) => s.name)).toEqual(['Door Lining', 'Door Panel', 'Pset_DoorCommon']);
  });

  it('reads window lining and panel sets as well', async () => {
    const store = await parse();
    const sets = extractTypePropertiesOnDemand(store, 40)!.properties;
    expect(sets.map((s) => s.name)).toEqual(['Window Lining', 'Window Panel']);
    expect(sets[0].properties.map((p) => [p.name, p.value])).toEqual([['LiningDepth', 60], ['LiningThickness', 30]]);
    expect(sets[1].properties.map((p) => [p.name, p.value])).toEqual([
      ['OperationType', 'SIDEHUNGRIGHTHAND'], ['PanelPosition', 'LEFT'], ['FrameDepth', 0.8], ['FrameThickness', 0.5],
    ]);
  });

  it('does not read an empty string as a property value', async () => {
    const store = await parse();
    expect(readPredefinedPropertySet(store, 50, 'IFCREINFORCEMENTDEFINITIONPROPERTIES')).toEqual({
      name: 'Reinforcement', globalId: '1Ce0tO3vL7gR2pN6mS4aU9', properties: [],
    });
  });

  it('control: a model with only ordinary property sets reads as before', async () => {
    const store = await parse();
    const control = extractTypePropertiesOnDemand(store, 10)!.properties.find((s) => s.name === 'Pset_DoorCommon')!;
    expect(control.properties).toMatchObject([{ name: 'Reference', value: 'D-01' }]);
  });

  it('preserves quoted Name values like .T. and .Lining. without display normalization while normalizing property values (#12375)', async () => {
    const quotedNamesIfc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('','2026-12-09T00:00:00',(),(),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('1hqIFTRjfV6AWq_bMtnZwI',$,$,$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#3=IFCUNITASSIGNMENT((#2));
#10=IFCDOOR('0Bd9sN2uK6fQ1oM5lR3zT0',$,'D1',$,$,$,$,$,2100.,900.,$,$,$);
#20=IFCDOORTYPE('2Yv7qL0sH4bN9mK3jP1xR8',$,'DT',$,$,(#21,#22,#23),$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$);
#21=IFCDOORLININGPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU1',$,'.T.',$,100.,$,$,$,$,$,$,$,$,$,$,$,$);
#22=IFCDOORLININGPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU2',$,'.Lining.',$,80.,$,$,$,$,$,$,$,$,$,$,$,$);
#23=IFCDOORPANELPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU3',$,'Door Panel',$,40.,.SWINGING.,0.9,.RIGHT.,$);
#27=IFCRELDEFINESBYTYPE('2Df1uP4wM8hS3qO7nT5bV2',$,$,$,(#10),#20);
ENDSEC;
END-ISO-10303-21;
`;
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(quotedNamesIfc).buffer.slice(0) as ArrayBuffer);

    expect(readPredefinedPropertySet(store, 21, 'IFCDOORLININGPROPERTIES')).toEqual({
      name: '.T.',
      globalId: '1Ce0tO3vL7gR2pN6mS4aU1',
      properties: [{ name: 'LiningDepth', value: 100, dataType: 'IFCPOSITIVELENGTHMEASURE' }],
    });
    expect(readPredefinedPropertySet(store, 22, 'IFCDOORLININGPROPERTIES')).toEqual({
      name: '.Lining.',
      globalId: '1Ce0tO3vL7gR2pN6mS4aU2',
      properties: [{ name: 'LiningDepth', value: 80, dataType: 'IFCPOSITIVELENGTHMEASURE' }],
    });
    expect(readPredefinedPropertySet(store, 23, 'IFCDOORPANELPROPERTIES')).toEqual({
      name: 'Door Panel',
      globalId: '1Ce0tO3vL7gR2pN6mS4aU3',
      properties: [
        { name: 'PanelDepth', value: 40, dataType: 'IFCPOSITIVELENGTHMEASURE' },
        { name: 'PanelOperation', value: 'SWINGING', dataType: 'IFCDOORPANELOPERATIONENUM' },
        { name: 'PanelWidth', value: 0.9, dataType: 'IFCNORMALISEDRATIOMEASURE' },
        { name: 'PanelPosition', value: 'RIGHT', dataType: 'IFCDOORPANELPOSITIONENUM' },
      ],
    });

    expect(extractTypePropertiesOnDemand(store, 10)?.properties.map((s) => s.name)).toEqual([
      '.T.',
      '.Lining.',
      'Door Panel',
    ]);
    const ownSets = extractTypeEntityOwnProperties(store, 20);
    expect(ownSets.map((s) => s.name)).toEqual(['.T.', '.Lining.', 'Door Panel']);
    expect(ownSets[2].properties.map((p) => [p.name, p.value])).toEqual([
      ['PanelDepth', 40],
      ['PanelOperation', 'SWINGING'],
      ['PanelWidth', 0.9],
      ['PanelPosition', 'RIGHT'],
    ]);
  });

  it('excludes STEP entity-reference attributes such as ShapeAspectStyle from scalar properties (#12375)', async () => {
    const buildShapeAspectIfc = (shapeId: number) => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('','2026-12-09T00:00:00',(),(),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('1hqIFTRjfV6AWq_bMtnZwI',$,$,$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#3=IFCUNITASSIGNMENT((#2));
#10=IFCDOOR('0Bd9sN2uK6fQ1oM5lR3zT0',$,'D1',$,$,$,$,$,2100.,900.,$,$,$);
#20=IFCDOORTYPE('2Yv7qL0sH4bN9mK3jP1xR8',$,'DT',$,$,(#21,#22,#29),$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$);
#${shapeId}=IFCSHAPEASPECT($,'Frame',$,$,$);
#21=IFCDOORLININGPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU1',$,'Door Lining',$,100.,50.,$,$,$,$,$,$,$,$,#${shapeId},$,$);
#22=IFCDOORPANELPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU2',$,'Door Panel',$,40.,.SWINGING.,0.9,.LEFT.,#${shapeId});
#29=IFCDOORLININGPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU9',$,'ShapeOnly Lining',$,$,$,$,$,$,$,$,$,$,$,#${shapeId},$,$);
#27=IFCRELDEFINESBYTYPE('2Df1uP4wM8hS3qO7nT5bV2',$,$,$,(#10),#20);
ENDSEC;
END-ISO-10303-21;
`;
    const storeA = await new IfcParser().parseColumnar(new TextEncoder().encode(buildShapeAspectIfc(123)).buffer.slice(0) as ArrayBuffer);
    const storeB = await new IfcParser().parseColumnar(new TextEncoder().encode(buildShapeAspectIfc(456)).buffer.slice(0) as ArrayBuffer);

    expect(readPredefinedPropertySet(storeA, 21, 'IFCDOORLININGPROPERTIES')).toEqual(
      readPredefinedPropertySet(storeB, 21, 'IFCDOORLININGPROPERTIES'),
    );
    expect(readPredefinedPropertySet(storeA, 22, 'IFCDOORPANELPROPERTIES')).toEqual(
      readPredefinedPropertySet(storeB, 22, 'IFCDOORPANELPROPERTIES'),
    );
    expect(readPredefinedPropertySet(storeA, 29, 'IFCDOORLININGPROPERTIES')).toEqual({
      name: 'ShapeOnly Lining',
      globalId: '1Ce0tO3vL7gR2pN6mS4aU9',
      properties: [],
    });

    const typePropsA = extractTypePropertiesOnDemand(storeA, 10)?.properties;
    const typePropsB = extractTypePropertiesOnDemand(storeB, 10)?.properties;
    expect(typePropsA).toEqual(typePropsB);
    expect(typePropsA?.map((s) => s.name)).toEqual(['Door Lining', 'Door Panel']);
    expect(typePropsA?.[0].properties.map((p) => [p.name, p.value])).toEqual([
      ['LiningDepth', 100],
      ['LiningThickness', 50],
    ]);
    expect(typePropsA?.[1].properties.map((p) => [p.name, p.value])).toEqual([
      ['PanelDepth', 40],
      ['PanelOperation', 'SWINGING'],
      ['PanelWidth', 0.9],
      ['PanelPosition', 'LEFT'],
    ]);

    expect(extractTypeEntityOwnProperties(storeA, 20)).toEqual(extractTypeEntityOwnProperties(storeB, 20));
    const view = new MutablePropertyView(null, 'm');
    expect(extractPredefinedPropertySetNames(storeA, 20, view)).toEqual(
      expect.arrayContaining(['Door Lining', 'Door Panel', 'ShapeOnly Lining']),
    );
  });

  it('decodes each predefined record once during extractTypePropertiesOnDemand (#12375)', async () => {
    const store = await parse();
    const extractSpy = vi.spyOn(EntityExtractor.prototype, 'extractEntity');
    try {
      const info = extractTypePropertiesOnDemand(store, 10);
      expect(info?.properties.map((s) => s.name)).toEqual(['Door Lining', 'Door Panel', 'Pset_DoorCommon']);
      const ids = extractSpy.mock.calls.map(([ref]) => ref.expressId);
      expect(ids.filter((id) => id === 21)).toHaveLength(1);
      expect(ids.filter((id) => id === 22)).toHaveLength(1);
    } finally {
      extractSpy.mockRestore();
    }
  });
});
