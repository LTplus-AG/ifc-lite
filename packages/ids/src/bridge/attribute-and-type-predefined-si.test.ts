/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IDS 1.0 compares every measure value in SI units (#7395, follow-ups):
 *   - an attribute whose declared EXPRESS type is a measure
 *     (`IfcDoor.OverallHeight`, an `IfcPositiveLengthMeasure`) is read in SI,
 *     not in the project's millimetres;
 *   - a predefined property set on a type object (`IfcDoorLiningProperties`
 *     in an `IfcDoorType`'s `HasPropertySets`) is inherited by the type's
 *     occurrences like an ordinary type property set, converted to SI.
 */

import { describe, it, expect, vi } from 'vitest';
import { EntityExtractor, IfcParser } from '@ifc-lite/parser';
import { parseIDS } from '../parser/xml-parser.js';
import { validateIDS } from '../validation/validator.js';
import { createDataAccessor, type PropertyOverride } from './data-accessor.js';

// Millimetre project. #10 is a door typed by #20, whose HasPropertySets holds
// the predefined set 'TypeLining'. #11 is a door of the same type that also
// carries its own 'TypeLining' with a different LiningDepth.
const IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('','2026-10-11T00:00:00',(),(),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('1hqIFTRjfV6AWq_bMtnZwI',$,$,$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#3=IFCUNITASSIGNMENT((#2));
#10=IFCDOOR('0Bd9sN2uK6fQ1oM5lR3zT0',$,'D1',$,$,$,$,$,2100.,900.,$,$,$);
#11=IFCDOOR('0Bd9sN2uK6fQ1oM5lR3zT1',$,'D2',$,$,$,$,$,2100.,900.,$,$,$);
#20=IFCDOORTYPE('2Yv7qL0sH4bN9mK3jP1xR8',$,'DT',$,$,(#21),$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$);
#21=IFCDOORLININGPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU1',$,'TypeLining',$,100.,50.,$,$,$,$,$,$,$,$,$,$,$);
#22=IFCRELDEFINESBYTYPE('2Df1uP4wM8hS3qO7nT5bV2',$,$,$,(#10,#11),#20);
#30=IFCDOORLININGPROPERTIES('3Eg2vQ5xN9iT4rP8oU6cW3',$,'TypeLining',$,120.,$,$,$,$,$,$,$,$,$,$,$,$);
#31=IFCRELDEFINESBYPROPERTIES('4Fh3wR6yO0jU5sQ9pV7dX4',$,$,$,(#11),#30);
ENDSEC;
END-ISO-10303-21;
`;

async function accessor() {
  const bytes = new TextEncoder().encode(IFC);
  return createDataAccessor(await new IfcParser().parseColumnar(bytes.buffer.slice(0) as ArrayBuffer));
}

async function status(requirement: string) {
  const xml = `<?xml version="1.0" encoding="utf-8"?>
<ids xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://standards.buildingsmart.org/IDS http://standards.buildingsmart.org/IDS/1.0/ids.xsd" xmlns="http://standards.buildingsmart.org/IDS">
  <info><title>SI</title></info>
  <specifications>
    <specification name="si" ifcVersion="IFC4">
      <applicability maxOccurs="unbounded">
        <entity><name><simpleValue>IFCDOOR</simpleValue></name></entity>
      </applicability>
      <requirements>${requirement}</requirements>
    </specification>
  </specifications>
</ids>
`;
  const report = await validateIDS(parseIDS(xml), await accessor(), {
    modelId: 'm1',
    schemaVersion: 'IFC4',
    entityCount: 5,
  });
  return report.specificationResults[0].status;
}

const attribute = (name: string, value: string) =>
  `<attribute><name><simpleValue>${name}</simpleValue></name><value><simpleValue>${value}</simpleValue></value></attribute>`;

describe('measure-typed attributes in SI (#7395)', () => {
  it('reads IfcDoor.OverallHeight and OverallWidth in metres', async () => {
    const a = await accessor();
    expect(a.getAttribute(10, 'OverallHeight')).toBeCloseTo(2.1, 12);
    expect(a.getAttribute(10, 'overallwidth')).toBeCloseTo(0.9, 12);
  });

  it('leaves a non-measure attribute as written', async () => {
    expect((await accessor()).getAttribute(10, 'Name')).toBe('D1');
  });

  it('passes "OverallHeight = 2.1" and fails "= 2100" end to end', async () => {
    expect(await status(attribute('OverallHeight', '2.1'))).toBe('pass');
    expect(await status(attribute('OverallHeight', '2100'))).toBe('fail');
  });
});

describe('predefined property sets on a type object (#7395)', () => {
  it('inherits the type IfcDoorLiningProperties on the occurrence, in metres', async () => {
    const lining = (await accessor()).getPropertySets(10).find((p) => p.name === 'TypeLining');
    expect(lining?.properties.find((p) => p.name === 'LiningDepth')?.value).toBeCloseTo(0.1, 12);
    expect(lining?.properties.find((p) => p.name === 'LiningThickness')?.value).toBeCloseTo(0.05, 12);
  });

  it("lets the occurrence's own predefined set win per property", async () => {
    const lining = (await accessor()).getPropertySets(11).find((p) => p.name === 'TypeLining');
    expect(lining?.properties.find((p) => p.name === 'LiningDepth')?.value).toBeCloseTo(0.12, 12);
    expect(lining?.properties.find((p) => p.name === 'LiningThickness')?.value).toBeCloseTo(0.05, 12);
  });
});

describe('a type predefined set sharing a name with an ordinary type set (#7395)', () => {
  it('inherits the properties of both sets on the occurrence', async () => {
    // #20's HasPropertySets holds an ordinary 'TypeLining' (FireRating) and
    // a predefined 'TypeLining' (LiningDepth); neither may hide the other.
    const ifc = IFC.replace(
      "#20=IFCDOORTYPE('2Yv7qL0sH4bN9mK3jP1xR8',$,'DT',$,$,(#21),$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$);",
      `#20=IFCDOORTYPE('2Yv7qL0sH4bN9mK3jP1xR8',$,'DT',$,$,(#40,#21),$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$);
#40=IFCPROPERTYSET('5Gi4xS7zP1kV6tR0qW8eY5',$,'TypeLining',$,(#41));
#41=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('EI30'),$);`
    );
    expect(ifc).not.toBe(IFC);
    const bytes = new TextEncoder().encode(ifc);
    const store = await new IfcParser().parseColumnar(bytes.buffer.slice(0) as ArrayBuffer);
    const lining = createDataAccessor(store).getPropertySets(10).filter((p) => p.name === 'TypeLining');
    const props = lining.flatMap((p) => p.properties);
    expect(props.find((p) => p.name === 'FireRating')?.value).toBe('EI30');
    expect(props.find((p) => p.name === 'LiningDepth')?.value).toBeCloseTo(0.1, 12);
  });

  it('passes end-to-end IDS checks for both Reference and LiningDepth on the type and its door when ordinary and predefined sets share a name (#12375)', async () => {
    const sharedIfc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('','2026-10-11T00:00:00',(),(),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('1hqIFTRjfV6AWq_bMtnZwI',$,$,$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#3=IFCUNITASSIGNMENT((#2));
#10=IFCDOOR('0Bd9sN2uK6fQ1oM5lR3zT0',$,'D1',$,$,$,$,$,2100.,900.,$,$,$);
#20=IFCDOORTYPE('2Yv7qL0sH4bN9mK3jP1xR8',$,'DT',$,$,(#40,#21),$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$);
#21=IFCDOORLININGPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU1',$,'Door Lining',$,100.,50.,$,$,$,$,$,$,$,$,$,$,$);
#40=IFCPROPERTYSET('5Gi4xS7zP1kV6tR0qW8eY5',$,'Door Lining',$,(#41));
#41=IFCPROPERTYSINGLEVALUE('Reference',$,IFCIDENTIFIER('D-01'),$);
#22=IFCRELDEFINESBYTYPE('2Df1uP4wM8hS3qO7nT5bV2',$,$,$,(#10),#20);
ENDSEC;
END-ISO-10303-21;
`;
    const relDefinedIfc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('','2026-10-11T00:00:00',(),(),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('1hqIFTRjfV6AWq_bMtnZwI',$,$,$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#3=IFCUNITASSIGNMENT((#2));
#20=IFCDOORTYPE('2Yv7qL0sH4bN9mK3jP1xR8',$,'DT',$,$,$,$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$);
#21=IFCDOORLININGPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU1',$,'Door Lining',$,120.,$,$,$,$,$,$,$,$,$,$,$,$);
#40=IFCPROPERTYSET('5Gi4xS7zP1kV6tR0qW8eY5',$,'Door Lining',$,(#41));
#41=IFCPROPERTYSINGLEVALUE('Reference',$,IFCIDENTIFIER('D-02'),$);
#42=IFCRELDEFINESBYPROPERTIES('6Hj5yT8aQ2lW7uS1rX9fZ6',$,$,$,(#20),#40);
#43=IFCRELDEFINESBYPROPERTIES('7Ik6zU9bR3mX8vT2sY0gA7',$,$,$,(#20),#21);
ENDSEC;
END-ISO-10303-21;
`;
    const checkProperty = async (ifcText: string, entity: string, baseName: string, value: string) => {
      const bytes = new TextEncoder().encode(ifcText);
      const store = await new IfcParser().parseColumnar(bytes.buffer.slice(0) as ArrayBuffer);
      const xml = `<?xml version="1.0" encoding="utf-8"?>
<ids xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://standards.buildingsmart.org/IDS http://standards.buildingsmart.org/IDS/1.0/ids.xsd" xmlns="http://standards.buildingsmart.org/IDS">
  <info><title>Same-name predefined</title></info>
  <specifications>
    <specification name="lining" ifcVersion="IFC4">
      <applicability maxOccurs="unbounded">
        <entity><name><simpleValue>${entity}</simpleValue></name></entity>
      </applicability>
      <requirements>
        <property>
          <propertySet><simpleValue>Door Lining</simpleValue></propertySet>
          <baseName><simpleValue>${baseName}</simpleValue></baseName>
          <value><simpleValue>${value}</simpleValue></value>
        </property>
      </requirements>
    </specification>
  </specifications>
</ids>
`;
      const report = await validateIDS(parseIDS(xml), createDataAccessor(store), {
        modelId: 'm1',
        schemaVersion: 'IFC4',
        entityCount: 5,
      });
      return report.specificationResults[0].status;
    };

    // HasPropertySets path on both IFCDOORTYPE and inherited IFCDOOR
    expect(await checkProperty(sharedIfc, 'IFCDOORTYPE', 'LiningDepth', '0.1')).toBe('pass');
    expect(await checkProperty(sharedIfc, 'IFCDOORTYPE', 'Reference', 'D-01')).toBe('pass');
    expect(await checkProperty(sharedIfc, 'IFCDOOR', 'LiningDepth', '0.1')).toBe('pass');
    expect(await checkProperty(sharedIfc, 'IFCDOOR', 'Reference', 'D-01')).toBe('pass');

    // IfcRelDefinesByProperties path (appendPredefinedPropertySets)
    expect(await checkProperty(relDefinedIfc, 'IFCDOORTYPE', 'LiningDepth', '0.12')).toBe('pass');
    expect(await checkProperty(relDefinedIfc, 'IFCDOORTYPE', 'Reference', 'D-02')).toBe('pass');
  });

  it('preserves distinct same-named predefined Door Panel records (LEFT and RIGHT) without merging or duplicating them (#12375)', async () => {
    const doubleLeafIfc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('','2026-10-11T00:00:00',(),(),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('1hqIFTRjfV6AWq_bMtnZwI',$,$,$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#3=IFCUNITASSIGNMENT((#2));
#10=IFCDOOR('0Bd9sN2uK6fQ1oM5lR3zT0',$,'D1',$,$,$,$,$,2100.,1800.,$,$,$);
#20=IFCDOORTYPE('2Yv7qL0sH4bN9mK3jP1xR8',$,'DT',$,$,(#21,#22),$,$,$,.DOOR.,.DOUBLE_DOOR_DOUBLE_SWING.,$,$);
#21=IFCDOORPANELPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU1',$,'Door Panel',$,50.,.SWINGING.,0.5,.LEFT.,$);
#22=IFCDOORPANELPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU2',$,'Door Panel',$,50.,.SWINGING.,0.5,.RIGHT.,$);
#23=IFCRELDEFINESBYTYPE('2Df1uP4wM8hS3qO7nT5bV2',$,$,$,(#10),#20);
ENDSEC;
END-ISO-10303-21;
`;
    const bytes = new TextEncoder().encode(doubleLeafIfc);
    const store = await new IfcParser().parseColumnar(bytes.buffer.slice(0) as ArrayBuffer);
    const acc = createDataAccessor(store);

    for (const id of [20, 10]) {
      const panels = acc.getPropertySets(id).filter((p) => p.name === 'Door Panel');
      expect(panels).toHaveLength(2);
      expect(
        panels.map((p) => p.properties.find((prop) => prop.name === 'PanelPosition')?.value).sort()
      ).toEqual(['LEFT', 'RIGHT']);
    }

    const validatePanel = async (entity: string, valueXml: string) => {
      const xml = `<?xml version="1.0" encoding="utf-8"?>
<ids xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://standards.buildingsmart.org/IDS http://standards.buildingsmart.org/IDS/1.0/ids.xsd" xmlns="http://standards.buildingsmart.org/IDS">
  <info><title>Double leaf panels</title></info>
  <specifications>
    <specification name="panel-position" ifcVersion="IFC4">
      <applicability maxOccurs="unbounded">
        <entity><name><simpleValue>${entity}</simpleValue></name></entity>
      </applicability>
      <requirements>
        <property>
          <propertySet><simpleValue>Door Panel</simpleValue></propertySet>
          <baseName><simpleValue>PanelPosition</simpleValue></baseName>
          <value>${valueXml}</value>
        </property>
      </requirements>
    </specification>
  </specifications>
</ids>
`;
      const report = await validateIDS(parseIDS(xml), acc, {
        modelId: 'm1',
        schemaVersion: 'IFC4',
        entityCount: 5,
      });
      return report.specificationResults[0].status;
    };

    const leftOnly = '<simpleValue>LEFT</simpleValue>';
    const rightOnly = '<simpleValue>RIGHT</simpleValue>';
    const leftOrRight = '<xs:restriction base="xs:string"><xs:enumeration value="LEFT"/><xs:enumeration value="RIGHT"/></xs:restriction>';

    // IDS checks every matching set: both LEFT-only and RIGHT-only must fail because the two Door Panels differ.
    expect(await validatePanel('IFCDOORTYPE', leftOnly)).toBe('fail');
    expect(await validatePanel('IFCDOOR', leftOnly)).toBe('fail');
    expect(await validatePanel('IFCDOORTYPE', rightOnly)).toBe('fail');
    expect(await validatePanel('IFCDOOR', rightOnly)).toBe('fail');
    expect(await validatePanel('IFCDOORTYPE', leftOrRight)).toBe('pass');
    expect(await validatePanel('IFCDOOR', leftOrRight)).toBe('pass');
  });

  it('preserves distinct LEFT and RIGHT Door Panel records alongside a same-named ordinary set carrying Reference (#12375)', async () => {
    const hasPropSetsIfc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('','2026-10-11T00:00:00',(),(),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('1hqIFTRjfV6AWq_bMtnZwI',$,$,$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#3=IFCUNITASSIGNMENT((#2));
#10=IFCDOOR('0Bd9sN2uK6fQ1oM5lR3zT0',$,'D1',$,$,$,$,$,2100.,1800.,$,$,$);
#20=IFCDOORTYPE('2Yv7qL0sH4bN9mK3jP1xR8',$,'DT',$,$,(#40,#21,#22),$,$,$,.DOOR.,.DOUBLE_DOOR_DOUBLE_SWING.,$,$);
#40=IFCPROPERTYSET('5Gi4xS7zP1kV6tR0qW8eY5',$,'Door Panel',$,(#41));
#41=IFCPROPERTYSINGLEVALUE('Reference',$,IFCIDENTIFIER('DP-01'),$);
#21=IFCDOORPANELPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU1',$,'Door Panel',$,50.,.SWINGING.,0.5,.LEFT.,$);
#22=IFCDOORPANELPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU2',$,'Door Panel',$,50.,.SWINGING.,0.5,.RIGHT.,$);
#23=IFCRELDEFINESBYTYPE('2Df1uP4wM8hS3qO7nT5bV2',$,$,$,(#10),#20);
ENDSEC;
END-ISO-10303-21;
`;
    const relDefinedIfc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('','2026-10-11T00:00:00',(),(),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('1hqIFTRjfV6AWq_bMtnZwI',$,$,$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#3=IFCUNITASSIGNMENT((#2));
#20=IFCDOORTYPE('2Yv7qL0sH4bN9mK3jP1xR8',$,'DT',$,$,$,$,$,$,.DOOR.,.DOUBLE_DOOR_DOUBLE_SWING.,$,$);
#40=IFCPROPERTYSET('5Gi4xS7zP1kV6tR0qW8eY5',$,'Door Panel',$,(#41));
#41=IFCPROPERTYSINGLEVALUE('Reference',$,IFCIDENTIFIER('DP-01'),$);
#21=IFCDOORPANELPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU1',$,'Door Panel',$,50.,.SWINGING.,0.5,.LEFT.,$);
#22=IFCDOORPANELPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU2',$,'Door Panel',$,50.,.SWINGING.,0.5,.RIGHT.,$);
#42=IFCRELDEFINESBYPROPERTIES('6Hj5yT8aQ2lW7uS1rX9fZ6',$,$,$,(#20),#40);
#43=IFCRELDEFINESBYPROPERTIES('7Ik6zU9bR3mX8vT2sY0gA7',$,$,$,(#20),#21);
#44=IFCRELDEFINESBYPROPERTIES('8Jl7aV0cS4nY9wU3tZ1hB8',$,$,$,(#20),#22);
ENDSEC;
END-ISO-10303-21;
`;
    const check = async (ifcText: string, entity: string, baseName: string, valueXml: string) => {
      const bytes = new TextEncoder().encode(ifcText);
      const store = await new IfcParser().parseColumnar(bytes.buffer.slice(0) as ArrayBuffer);
      const xml = `<?xml version="1.0" encoding="utf-8"?>
<ids xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://standards.buildingsmart.org/IDS http://standards.buildingsmart.org/IDS/1.0/ids.xsd" xmlns="http://standards.buildingsmart.org/IDS">
  <info><title>Ordinary plus double leaf panels</title></info>
  <specifications>
    <specification name="panel" ifcVersion="IFC4">
      <applicability maxOccurs="unbounded">
        <entity><name><simpleValue>${entity}</simpleValue></name></entity>
      </applicability>
      <requirements>
        <property>
          <propertySet><simpleValue>Door Panel</simpleValue></propertySet>
          <baseName><simpleValue>${baseName}</simpleValue></baseName>
          <value>${valueXml}</value>
        </property>
      </requirements>
    </specification>
  </specifications>
</ids>
`;
      const report = await validateIDS(parseIDS(xml), createDataAccessor(store), {
        modelId: 'm1',
        schemaVersion: 'IFC4',
        entityCount: 5,
      });
      return report.specificationResults[0].status;
    };

    for (const [ifcText, ids] of [[hasPropSetsIfc, [20, 10]], [relDefinedIfc, [20]]] as const) {
      const bytes = new TextEncoder().encode(ifcText);
      const store = await new IfcParser().parseColumnar(bytes.buffer.slice(0) as ArrayBuffer);
      const acc = createDataAccessor(store);
      for (const id of ids) {
        const panels = acc.getPropertySets(id).filter((p) => p.name === 'Door Panel');
        expect(panels).toHaveLength(2);
        expect(panels.map((p) => p.properties.find((prop) => prop.name === 'Reference')?.value)).toEqual(['DP-01', 'DP-01']);
        expect(panels.map((p) => p.properties.find((prop) => prop.name === 'PanelPosition')?.value).sort()).toEqual(['LEFT', 'RIGHT']);
      }
    }

    const refVal = '<simpleValue>DP-01</simpleValue>';
    const leftOnly = '<simpleValue>LEFT</simpleValue>';
    const rightOnly = '<simpleValue>RIGHT</simpleValue>';
    const leftOrRight = '<xs:restriction base="xs:string"><xs:enumeration value="LEFT"/><xs:enumeration value="RIGHT"/></xs:restriction>';

    for (const [ifcText, entity] of [
      [hasPropSetsIfc, 'IFCDOORTYPE'],
      [hasPropSetsIfc, 'IFCDOOR'],
      [relDefinedIfc, 'IFCDOORTYPE'],
    ] as const) {
      expect(await check(ifcText, entity, 'Reference', refVal)).toBe('pass');
      expect(await check(ifcText, entity, 'PanelPosition', leftOnly)).toBe('fail');
      expect(await check(ifcText, entity, 'PanelPosition', rightOnly)).toBe('fail');
      expect(await check(ifcText, entity, 'PanelPosition', leftOrRight)).toBe('pass');
    }
  });

  it('keeps distinct inherited LEFT and RIGHT Door Panel views when the occurrence has an ordinary Door Panel set (#12375)', async () => {
    const occOrdinaryPlusTypePanelsIfc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('','2026-10-11T00:00:00',(),(),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('1hqIFTRjfV6AWq_bMtnZwI',$,$,$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#3=IFCUNITASSIGNMENT((#2));
#10=IFCDOOR('0Bd9sN2uK6fQ1oM5lR3zT0',$,'D1',$,$,$,$,$,2100.,1800.,$,$,$);
#20=IFCDOORTYPE('2Yv7qL0sH4bN9mK3jP1xR8',$,'DT',$,$,(#21,#22),$,$,$,.DOOR.,.DOUBLE_DOOR_DOUBLE_SWING.,$,$);
#21=IFCDOORPANELPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU1',$,'Door Panel',$,50.,.SWINGING.,0.5,.LEFT.,$);
#22=IFCDOORPANELPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU2',$,'Door Panel',$,50.,.SWINGING.,0.5,.RIGHT.,$);
#23=IFCRELDEFINESBYTYPE('2Df1uP4wM8hS3qO7nT5bV2',$,$,$,(#10),#20);
#40=IFCPROPERTYSET('5Gi4xS7zP1kV6tR0qW8eY5',$,'Door Panel',$,(#41));
#41=IFCPROPERTYSINGLEVALUE('Reference',$,IFCIDENTIFIER('DP-OCC'),$);
#42=IFCRELDEFINESBYPROPERTIES('6Hj5yT8aQ2lW7uS1rX9fZ6',$,$,$,(#10),#40);
ENDSEC;
END-ISO-10303-21;
`;
    const bytes = new TextEncoder().encode(occOrdinaryPlusTypePanelsIfc);
    const store = await new IfcParser().parseColumnar(bytes.buffer.slice(0) as ArrayBuffer);
    const acc = createDataAccessor(store);

    const panels = acc.getPropertySets(10).filter((p) => p.name === 'Door Panel');
    expect(panels).toHaveLength(2);
    expect(panels.map((p) => p.properties.find((prop) => prop.name === 'Reference')?.value)).toEqual(['DP-OCC', 'DP-OCC']);
    expect(panels.map((p) => p.properties.find((prop) => prop.name === 'PanelPosition')?.value).sort()).toEqual(['LEFT', 'RIGHT']);

    const checkDoor = async (baseName: string, valueXml: string) => {
      const xml = `<?xml version="1.0" encoding="utf-8"?>
<ids xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://standards.buildingsmart.org/IDS http://standards.buildingsmart.org/IDS/1.0/ids.xsd" xmlns="http://standards.buildingsmart.org/IDS">
  <info><title>Occurrence ordinary plus inherited double leaf panels</title></info>
  <specifications>
    <specification name="panel" ifcVersion="IFC4">
      <applicability maxOccurs="unbounded">
        <entity><name><simpleValue>IFCDOOR</simpleValue></name></entity>
      </applicability>
      <requirements>
        <property>
          <propertySet><simpleValue>Door Panel</simpleValue></propertySet>
          <baseName><simpleValue>${baseName}</simpleValue></baseName>
          <value>${valueXml}</value>
        </property>
      </requirements>
    </specification>
  </specifications>
</ids>
`;
      const report = await validateIDS(parseIDS(xml), acc, {
        modelId: 'm1',
        schemaVersion: 'IFC4',
        entityCount: 5,
      });
      return report.specificationResults[0].status;
    };

    const leftOrRight = '<xs:restriction base="xs:string"><xs:enumeration value="LEFT"/><xs:enumeration value="RIGHT"/></xs:restriction>';
    expect(await checkDoor('Reference', '<simpleValue>DP-OCC</simpleValue>')).toBe('pass');
    expect(await checkDoor('PanelPosition', '<simpleValue>LEFT</simpleValue>')).toBe('fail');
    expect(await checkDoor('PanelPosition', '<simpleValue>RIGHT</simpleValue>')).toBe('fail');
    expect(await checkDoor('PanelPosition', leftOrRight)).toBe('pass');
  });

  it('retains a type entity\'s HasPropertySets predefined sets when an ordinary set is also attached via IfcRelDefinesByProperties (#12375)', async () => {
    const buildIfc = (ordinaryName: string) => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('','2026-10-11T00:00:00',(),(),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('1hqIFTRjfV6AWq_bMtnZwI',$,$,$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#3=IFCUNITASSIGNMENT((#2));
#20=IFCDOORTYPE('2Yv7qL0sH4bN9mK3jP1xR8',$,'DT',$,$,(#21),$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$);
#21=IFCDOORLININGPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU1',$,'Door Lining',$,100.,50.,$,$,$,$,$,$,$,$,$,$,$);
#40=IFCPROPERTYSET('5Gi4xS7zP1kV6tR0qW8eY5',$,'${ordinaryName}',$,(#41));
#41=IFCPROPERTYSINGLEVALUE('Reference',$,IFCIDENTIFIER('D-REL'),$);
#42=IFCRELDEFINESBYPROPERTIES('6Hj5yT8aQ2lW7uS1rX9fZ6',$,$,$,(#20),#40);
ENDSEC;
END-ISO-10303-21;
`;
    const checkType = async (ifcText: string, psetName: string, baseName: string, value: string) => {
      const bytes = new TextEncoder().encode(ifcText);
      const store = await new IfcParser().parseColumnar(bytes.buffer.slice(0) as ArrayBuffer);
      const acc = createDataAccessor(store);
      const xml = `<?xml version="1.0" encoding="utf-8"?>
<ids xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://standards.buildingsmart.org/IDS http://standards.buildingsmart.org/IDS/1.0/ids.xsd" xmlns="http://standards.buildingsmart.org/IDS">
  <info><title>Type HasPropertySets plus rel-attached ordinary set</title></info>
  <specifications>
    <specification name="lining" ifcVersion="IFC4">
      <applicability maxOccurs="unbounded">
        <entity><name><simpleValue>IFCDOORTYPE</simpleValue></name></entity>
      </applicability>
      <requirements>
        <property>
          <propertySet><simpleValue>${psetName}</simpleValue></propertySet>
          <baseName><simpleValue>${baseName}</simpleValue></baseName>
          <value><simpleValue>${value}</simpleValue></value>
        </property>
      </requirements>
    </specification>
  </specifications>
</ids>
`;
      const report = await validateIDS(parseIDS(xml), acc, {
        modelId: 'm1',
        schemaVersion: 'IFC4',
        entityCount: 5,
      });
      return report.specificationResults[0].status;
    };

    // Different-named ordinary set attached via IfcRelDefinesByProperties must not hide HasPropertySets lining.
    const distinctNameIfc = buildIfc('Pset_DoorCommon');
    expect(await checkType(distinctNameIfc, 'Pset_DoorCommon', 'Reference', 'D-REL')).toBe('pass');
    expect(await checkType(distinctNameIfc, 'Door Lining', 'LiningDepth', '0.1')).toBe('pass');

    // Same-named ordinary set attached via IfcRelDefinesByProperties must not suppress HasPropertySets lining.
    const sameNameIfc = buildIfc('Door Lining');
    expect(await checkType(sameNameIfc, 'Door Lining', 'Reference', 'D-REL')).toBe('pass');
    expect(await checkType(sameNameIfc, 'Door Lining', 'LiningDepth', '0.1')).toBe('pass');
  });

  it('copies inherited ordinary properties onto an occurrence\'s directly attached duplicate of a type predefined record (#12375)', async () => {
    const sharedRecordIfc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('','2026-10-11T00:00:00',(),(),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('1hqIFTRjfV6AWq_bMtnZwI',$,$,$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#3=IFCUNITASSIGNMENT((#2));
#10=IFCDOOR('0Bd9sN2uK6fQ1oM5lR3zT0',$,'D1',$,$,$,$,$,2100.,1800.,$,$,$);
#20=IFCDOORTYPE('2Yv7qL0sH4bN9mK3jP1xR8',$,'DT',$,$,(#40,#21,#22),$,$,$,.DOOR.,.DOUBLE_DOOR_DOUBLE_SWING.,$,$);
#40=IFCPROPERTYSET('5Gi4xS7zP1kV6tR0qW8eY5',$,'Door Panel',$,(#41));
#41=IFCPROPERTYSINGLEVALUE('Reference',$,IFCIDENTIFIER('DP-TYPE'),$);
#21=IFCDOORPANELPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU1',$,'Door Panel',$,50.,.SWINGING.,0.5,.LEFT.,$);
#22=IFCDOORPANELPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU2',$,'Door Panel',$,50.,.SWINGING.,0.5,.RIGHT.,$);
#23=IFCRELDEFINESBYTYPE('2Df1uP4wM8hS3qO7nT5bV2',$,$,$,(#10),#20);
#42=IFCRELDEFINESBYPROPERTIES('6Hj5yT8aQ2lW7uS1rX9fZ6',$,$,$,(#10),#21);
ENDSEC;
END-ISO-10303-21;
`;
    const bytes = new TextEncoder().encode(sharedRecordIfc);
    const store = await new IfcParser().parseColumnar(bytes.buffer.slice(0) as ArrayBuffer);
    const acc = createDataAccessor(store);
    const panels = acc.getPropertySets(10).filter((p) => p.name === 'Door Panel');
    expect(panels).toHaveLength(2);
    expect(panels.map((p) => p.properties.find((prop) => prop.name === 'Reference')?.value)).toEqual(['DP-TYPE', 'DP-TYPE']);
    expect(panels.map((p) => p.properties.find((prop) => prop.name === 'PanelPosition')?.value).sort()).toEqual(['LEFT', 'RIGHT']);
  });

  it('propagates a type\'s ordinary Door Panel properties onto an occurrence\'s own distinct predefined panel alongside LEFT and RIGHT type panels (#12375)', async () => {
    const distinctOccPanelIfc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('','2026-10-11T00:00:00',(),(),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('1hqIFTRjfV6AWq_bMtnZwI',$,$,$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#3=IFCUNITASSIGNMENT((#2));
#10=IFCDOOR('0Bd9sN2uK6fQ1oM5lR3zT0',$,'D1',$,$,$,$,$,2100.,1800.,$,$,$);
#20=IFCDOORTYPE('2Yv7qL0sH4bN9mK3jP1xR8',$,'DT',$,$,(#40,#21,#22),$,$,$,.DOOR.,.DOUBLE_DOOR_DOUBLE_SWING.,$,$);
#40=IFCPROPERTYSET('5Gi4xS7zP1kV6tR0qW8eY5',$,'Door Panel',$,(#41));
#41=IFCPROPERTYSINGLEVALUE('Reference',$,IFCIDENTIFIER('DP-TYPE'),$);
#21=IFCDOORPANELPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU1',$,'Door Panel',$,50.,.SWINGING.,0.5,.LEFT.,$);
#22=IFCDOORPANELPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU2',$,'Door Panel',$,50.,.SWINGING.,0.5,.RIGHT.,$);
#23=IFCRELDEFINESBYTYPE('2Df1uP4wM8hS3qO7nT5bV2',$,$,$,(#10),#20);
#30=IFCDOORPANELPROPERTIES('3Eg2vQ5xN9iT4rP8oU6cW3',$,'Door Panel',$,60.,.SWINGING.,0.4,.MIDDLE.,$);
#42=IFCRELDEFINESBYPROPERTIES('6Hj5yT8aQ2lW7uS1rX9fZ6',$,$,$,(#10),#30);
ENDSEC;
END-ISO-10303-21;
`;
    const bytes = new TextEncoder().encode(distinctOccPanelIfc);
    const store = await new IfcParser().parseColumnar(bytes.buffer.slice(0) as ArrayBuffer);
    const acc = createDataAccessor(store);
    const panels = acc.getPropertySets(10).filter((p) => p.name === 'Door Panel');
    expect(panels).toHaveLength(3);
    expect(panels.map((p) => p.properties.find((prop) => prop.name === 'Reference')?.value)).toEqual(['DP-TYPE', 'DP-TYPE', 'DP-TYPE']);
    expect(panels.map((p) => p.properties.find((prop) => prop.name === 'PanelPosition')?.value).sort()).toEqual(['LEFT', 'MIDDLE', 'RIGHT']);

    const xml = `<?xml version="1.0" encoding="utf-8"?>
<ids xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://standards.buildingsmart.org/IDS http://standards.buildingsmart.org/IDS/1.0/ids.xsd" xmlns="http://standards.buildingsmart.org/IDS">
  <info><title>Occurrence distinct panel inherits type ordinary Reference</title></info>
  <specifications>
    <specification name="panel-ref" ifcVersion="IFC4">
      <applicability maxOccurs="unbounded">
        <entity><name><simpleValue>IFCDOOR</simpleValue></name></entity>
      </applicability>
      <requirements>
        <property>
          <propertySet><simpleValue>Door Panel</simpleValue></propertySet>
          <baseName><simpleValue>Reference</simpleValue></baseName>
          <value><simpleValue>DP-TYPE</simpleValue></value>
        </property>
      </requirements>
    </specification>
  </specifications>
</ids>
`;
    const report = await validateIDS(parseIDS(xml), acc, {
      modelId: 'm1',
      schemaVersion: 'IFC4',
      entityCount: 5,
    });
    expect(report.specificationResults[0].status).toBe('pass');
  });

  it('keeps distinct type LEFT and occurrence MIDDLE Door Panel records separate even when the type has only one panel (#12375)', async () => {
    const singleInheritedPanelIfc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('','2026-10-11T00:00:00',(),(),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('1hqIFTRjfV6AWq_bMtnZwI',$,$,$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#3=IFCUNITASSIGNMENT((#2));
#10=IFCDOOR('0Bd9sN2uK6fQ1oM5lR3zT0',$,'D1',$,$,$,$,$,2100.,1800.,$,$,$);
#20=IFCDOORTYPE('2Yv7qL0sH4bN9mK3jP1xR8',$,'DT',$,$,(#21),$,$,$,.DOOR.,.DOUBLE_DOOR_DOUBLE_SWING.,$,$);
#21=IFCDOORPANELPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU1',$,'Door Panel',$,50.,.SWINGING.,0.5,.LEFT.,$);
#23=IFCRELDEFINESBYTYPE('2Df1uP4wM8hS3qO7nT5bV2',$,$,$,(#10),#20);
#30=IFCDOORPANELPROPERTIES('3Eg2vQ5xN9iT4rP8oU6cW3',$,'Door Panel',$,$,.SWINGING.,0.4,.MIDDLE.,$);
#42=IFCRELDEFINESBYPROPERTIES('6Hj5yT8aQ2lW7uS1rX9fZ6',$,$,$,(#10),#30);
ENDSEC;
END-ISO-10303-21;
`;
    const bytes = new TextEncoder().encode(singleInheritedPanelIfc);
    const store = await new IfcParser().parseColumnar(bytes.buffer.slice(0) as ArrayBuffer);
    const acc = createDataAccessor(store);

    const panels = acc.getPropertySets(10).filter((p) => p.name === 'Door Panel');
    expect(panels).toHaveLength(2);
    const left = panels.find((p) => p.properties.some((prop) => prop.name === 'PanelPosition' && prop.value === 'LEFT'));
    const middle = panels.find((p) => p.properties.some((prop) => prop.name === 'PanelPosition' && prop.value === 'MIDDLE'));
    expect(left?.properties.find((prop) => prop.name === 'PanelDepth')?.value).toBeCloseTo(0.05, 12);
    expect(middle?.properties.find((prop) => prop.name === 'PanelDepth')).toBeUndefined();

    const checkPosition = async (valueXml: string) => {
      const xml = `<?xml version="1.0" encoding="utf-8"?>
<ids xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://standards.buildingsmart.org/IDS http://standards.buildingsmart.org/IDS/1.0/ids.xsd" xmlns="http://standards.buildingsmart.org/IDS">
  <info><title>Single inherited panel plus distinct occurrence panel</title></info>
  <specifications>
    <specification name="panel-pos" ifcVersion="IFC4">
      <applicability maxOccurs="unbounded">
        <entity><name><simpleValue>IFCDOOR</simpleValue></name></entity>
      </applicability>
      <requirements>
        <property>
          <propertySet><simpleValue>Door Panel</simpleValue></propertySet>
          <baseName><simpleValue>PanelPosition</simpleValue></baseName>
          <value>${valueXml}</value>
        </property>
      </requirements>
    </specification>
  </specifications>
</ids>
`;
      const report = await validateIDS(parseIDS(xml), acc, {
        modelId: 'm1',
        schemaVersion: 'IFC4',
        entityCount: 5,
      });
      return report.specificationResults[0].status;
    };

    expect(await checkPosition('<simpleValue>LEFT</simpleValue>')).toBe('fail');
    expect(await checkPosition('<simpleValue>MIDDLE</simpleValue>')).toBe('fail');
    expect(await checkPosition('<xs:restriction base="xs:string"><xs:enumeration value="LEFT"/><xs:enumeration value="MIDDLE"/></xs:restriction>')).toBe('pass');
  });

  it('preserves independent same-named ordinary sets on an IFC2X3 IfcDoorStyle and deduplicates a shared predefined panel (#12375)', async () => {
    const ifc2x3SharedPanelIfc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('','2026-12-09T00:00:00',(),(),'','','');
FILE_SCHEMA(('IFC2X3'));
ENDSEC;
DATA;
#1=IFCPROJECT('1hqIFTRjfV6AWq_bMtnZwI',$,$,$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#3=IFCUNITASSIGNMENT((#2));
#10=IFCDOOR('0Bd9sN2uK6fQ1oM5lR3zT0',$,'D1',$,$,$,$,$,2100.,900.);
#11=IFCDOOR('0Bd9sN2uK6fQ1oM5lR3zT1',$,'D2',$,$,$,$,$,2100.,900.);
#20=IFCDOORSTYLE('2Yv7qL0sH4bN9mK3jP1xR8',$,'DS',$,$,(#40,#42,#21),$,$,.SINGLE_SWING_LEFT.,.ALUMINIUM.,.F.,.F.);
#40=IFCPROPERTYSET('5Gi4xS7zP1kV6tR0qW8eY5',$,'Door Panel',$,(#41));
#41=IFCPROPERTYSINGLEVALUE('Reference',$,IFCIDENTIFIER('A'),$);
#42=IFCPROPERTYSET('5Gi4xS7zP1kV6tR0qW8eY6',$,'Door Panel',$,(#43));
#43=IFCPROPERTYSINGLEVALUE('Reference',$,IFCIDENTIFIER('B'),$);
#21=IFCDOORPANELPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU1',$,'Door Panel',$,50.,.SWINGING.,0.5,.LEFT.,$);
#22=IFCRELDEFINESBYTYPE('2Df1uP4wM8hS3qO7nT5bV2',$,$,$,(#10,#11),#20);
#44=IFCRELDEFINESBYPROPERTIES('6Hj5yT8aQ2lW7uS1rX9fZ6',$,$,$,(#11),#21);
ENDSEC;
END-ISO-10303-21;
`;
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(ifc2x3SharedPanelIfc).buffer.slice(0) as ArrayBuffer);
    const acc = createDataAccessor(store);

    for (const id of [20, 10, 11]) {
      const panels = acc.getPropertySets(id).filter((p) => p.name === 'Door Panel');
      expect(panels).toHaveLength(2);
      expect(panels.map((p) => p.properties.find((prop) => prop.name === 'Reference')?.value).sort()).toEqual(['A', 'B']);
      expect(panels.map((p) => p.properties.find((prop) => prop.name === 'PanelPosition')?.value)).toEqual(['LEFT', 'LEFT']);
    }

    const checkRef = async (entity: string, valueXml: string) => {
      const xml = `<?xml version="1.0" encoding="utf-8"?>
<ids xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://standards.buildingsmart.org/IDS http://standards.buildingsmart.org/IDS/1.0/ids.xsd" xmlns="http://standards.buildingsmart.org/IDS">
  <info><title>IFC2X3 independent ordinary sets with shared panel</title></info>
  <specifications>
    <specification name="panel-ref" ifcVersion="IFC2X3">
      <applicability maxOccurs="unbounded">
        <entity><name><simpleValue>${entity}</simpleValue></name></entity>
      </applicability>
      <requirements>
        <property>
          <propertySet><simpleValue>Door Panel</simpleValue></propertySet>
          <baseName><simpleValue>Reference</simpleValue></baseName>
          <value>${valueXml}</value>
        </property>
      </requirements>
    </specification>
  </specifications>
</ids>
`;
      const report = await validateIDS(parseIDS(xml), acc, {
        modelId: 'm1',
        schemaVersion: 'IFC2X3',
        entityCount: 5,
      });
      return report.specificationResults[0].status;
    };

    const onlyA = '<simpleValue>A</simpleValue>';
    const aOrB = '<xs:restriction base="xs:string"><xs:enumeration value="A"/><xs:enumeration value="B"/></xs:restriction>';
    expect(await checkRef('IFCDOORSTYLE', onlyA)).toBe('fail');
    expect(await checkRef('IFCDOOR', onlyA)).toBe('fail');
    expect(await checkRef('IFCDOORSTYLE', aOrB)).toBe('pass');
    expect(await checkRef('IFCDOOR', aOrB)).toBe('pass');
  });

  it('propagates ordinary property edits across every fanned-out panel view without touching independent sets (#12375)', async () => {
    const doubleLeafWithOrdIfc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('','2026-12-09T00:00:00',(),(),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('1hqIFTRjfV6AWq_bMtnZwI',$,$,$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#3=IFCUNITASSIGNMENT((#2));
#10=IFCDOOR('0Bd9sN2uK6fQ1oM5lR3zT0',$,'D1',$,$,$,$,$,2100.,1800.,$,$,$);
#20=IFCDOORTYPE('2Yv7qL0sH4bN9mK3jP1xR8',$,'DT',$,$,(#40,#21,#22),$,$,$,.DOOR.,.DOUBLE_DOOR_DOUBLE_SWING.,$,$);
#40=IFCPROPERTYSET('5Gi4xS7zP1kV6tR0qW8eY5',$,'Door Panel',$,(#41));
#41=IFCPROPERTYSINGLEVALUE('Reference',$,IFCIDENTIFIER('DP-01'),$);
#21=IFCDOORPANELPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU1',$,'Door Panel',$,50.,.SWINGING.,0.5,.LEFT.,$);
#22=IFCDOORPANELPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU2',$,'Door Panel',$,50.,.SWINGING.,0.5,.RIGHT.,$);
#23=IFCRELDEFINESBYTYPE('2Df1uP4wM8hS3qO7nT5bV2',$,$,$,(#10),#20);
ENDSEC;
END-ISO-10303-21;
`;
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(doubleLeafWithOrdIfc).buffer.slice(0) as ArrayBuffer);
    const overrides = new Map<number, PropertyOverride[]>([
      [20, [{ psetName: 'Door Panel', propName: 'Reference', value: 'DP-02' }]],
      [10, [{ psetName: 'Door Panel', propName: 'Reference', value: 'DP-02' }]],
    ]);
    const acc = createDataAccessor(store, (id) => overrides.get(id));

    for (const id of [20, 10]) {
      const panels = acc.getPropertySets(id).filter((p) => p.name === 'Door Panel');
      expect(panels).toHaveLength(2);
      expect(panels.map((p) => p.properties.find((prop) => prop.name === 'Reference')?.value)).toEqual(['DP-02', 'DP-02']);
      expect(panels.map((p) => p.properties.find((prop) => prop.name === 'PanelPosition')?.value).sort()).toEqual(['LEFT', 'RIGHT']);
    }

    const validateRef = async (entity: string, expected: string) => {
      const xml = `<?xml version="1.0" encoding="utf-8"?>
<ids xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://standards.buildingsmart.org/IDS http://standards.buildingsmart.org/IDS/1.0/ids.xsd" xmlns="http://standards.buildingsmart.org/IDS">
  <info><title>Overlay propagates to all panel views</title></info>
  <specifications>
    <specification name="panel-ref" ifcVersion="IFC4">
      <applicability maxOccurs="unbounded">
        <entity><name><simpleValue>${entity}</simpleValue></name></entity>
      </applicability>
      <requirements>
        <property>
          <propertySet><simpleValue>Door Panel</simpleValue></propertySet>
          <baseName><simpleValue>Reference</simpleValue></baseName>
          <value><simpleValue>${expected}</simpleValue></value>
        </property>
      </requirements>
    </specification>
  </specifications>
</ids>
`;
      const report = await validateIDS(parseIDS(xml), acc, {
        modelId: 'm1',
        schemaVersion: 'IFC4',
        entityCount: 5,
      });
      return report.specificationResults[0].status;
    };

    expect(await validateRef('IFCDOORTYPE', 'DP-02')).toBe('pass');
    expect(await validateRef('IFCDOOR', 'DP-02')).toBe('pass');
    expect(await validateRef('IFCDOOR', 'DP-01')).toBe('fail');

    // Two independent same-named ordinary sets alongside LEFT and RIGHT predefined panels:
    // editing/creating on the first ordinary set reaches both of its panel views and leaves the second set untouched.
    const twoOrdPanelsIfc = doubleLeafWithOrdIfc.replace(
      '#20=IFCDOORTYPE(\'2Yv7qL0sH4bN9mK3jP1xR8\',$,\'DT\',$,$,(#40,#21,#22),$,$,$,.DOOR.,.DOUBLE_DOOR_DOUBLE_SWING.,$,$);',
      `#20=IFCDOORTYPE('2Yv7qL0sH4bN9mK3jP1xR8',$,'DT',$,$,(#40,#42,#21,#22),$,$,$,.DOOR.,.DOUBLE_DOOR_DOUBLE_SWING.,$,$);
#42=IFCPROPERTYSET('5Gi4xS7zP1kV6tR0qW8eY6',$,'Door Panel',$,(#43));
#43=IFCPROPERTYSINGLEVALUE('Reference',$,IFCIDENTIFIER('B'),$);`
    ).replace("IFCIDENTIFIER('DP-01')", "IFCIDENTIFIER('A')");
    const twoStore = await new IfcParser().parseColumnar(new TextEncoder().encode(twoOrdPanelsIfc).buffer.slice(0) as ArrayBuffer);
    const twoOverrides = new Map<number, PropertyOverride[]>([
      [
        10,
        [
          { psetName: 'Door Panel', propName: 'Reference', value: 'A2' },
          { psetName: 'Door Panel', propName: 'FireRating', value: 'EI30', dataType: 'IFCLABEL' },
        ],
      ],
    ]);
    const twoAcc = createDataAccessor(twoStore, (id) => twoOverrides.get(id));
    const panels = twoAcc.getPropertySets(10).filter((p) => p.name === 'Door Panel');
    expect(panels).toHaveLength(4);
    const firstOrdViews = panels.filter((p) => p.properties.some((prop) => prop.name === 'Reference' && prop.value === 'A2'));
    const secondOrdViews = panels.filter((p) => p.properties.some((prop) => prop.name === 'Reference' && prop.value === 'B'));
    expect(firstOrdViews).toHaveLength(2);
    expect(secondOrdViews).toHaveLength(2);
    expect(firstOrdViews.map((p) => p.properties.find((prop) => prop.name === 'PanelPosition')?.value).sort()).toEqual(['LEFT', 'RIGHT']);
    expect(firstOrdViews.map((p) => p.properties.find((prop) => prop.name === 'FireRating')?.value)).toEqual(['EI30', 'EI30']);
    expect(secondOrdViews.every((p) => !p.properties.some((prop) => prop.name === 'FireRating'))).toBe(true);
  });

  it('keeps existing type quantity and ordinary values ahead of same-named predefined attributes (#12375)', async () => {
    const typeQtoPlusPredefinedIfc = `ISO-10303-21;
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
#20=IFCDOORTYPE('2Yv7qL0sH4bN9mK3jP1xR8',$,'DT',$,$,(#30,#21),$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$);
#30=IFCELEMENTQUANTITY('5Gi4xS7zP1kV6tR0qW8eY5',$,'Door Panel',$,$,(#31));
#31=IFCQUANTITYLENGTH('PanelDepth',$,$,80.,$);
#21=IFCDOORPANELPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU1',$,'Door Panel',$,50.,.SWINGING.,0.5,.LEFT.,$);
#22=IFCRELDEFINESBYTYPE('2Df1uP4wM8hS3qO7nT5bV2',$,$,$,(#10),#20);
ENDSEC;
END-ISO-10303-21;
`;
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(typeQtoPlusPredefinedIfc).buffer.slice(0) as ArrayBuffer);
    const acc = createDataAccessor(store);

    for (const id of [20, 10]) {
      const panels = acc.getPropertySets(id).filter((p) => p.name === 'Door Panel');
      expect(panels).toHaveLength(1);
      expect(panels[0].properties.find((p) => p.name === 'PanelDepth')?.value).toBeCloseTo(0.08, 12);
      expect(panels[0].properties.find((p) => p.name === 'PanelPosition')?.value).toBe('LEFT');
    }

    const checkDepth = async (entity: string, value: string) => {
      const xml = `<?xml version="1.0" encoding="utf-8"?>
<ids xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://standards.buildingsmart.org/IDS http://standards.buildingsmart.org/IDS/1.0/ids.xsd" xmlns="http://standards.buildingsmart.org/IDS">
  <info><title>Quantity beats predefined attribute</title></info>
  <specifications>
    <specification name="panel-depth" ifcVersion="IFC4">
      <applicability maxOccurs="unbounded">
        <entity><name><simpleValue>${entity}</simpleValue></name></entity>
      </applicability>
      <requirements>
        <property>
          <propertySet><simpleValue>Door Panel</simpleValue></propertySet>
          <baseName><simpleValue>PanelDepth</simpleValue></baseName>
          <value><simpleValue>${value}</simpleValue></value>
        </property>
      </requirements>
    </specification>
  </specifications>
</ids>
`;
      const report = await validateIDS(parseIDS(xml), acc, {
        modelId: 'm1',
        schemaVersion: 'IFC4',
        entityCount: 5,
      });
      return report.specificationResults[0].status;
    };

    expect(await checkDepth('IFCDOORTYPE', '0.08')).toBe('pass');
    expect(await checkDepth('IFCDOOR', '0.08')).toBe('pass');
    expect(await checkDepth('IFCDOORTYPE', '0.05')).toBe('fail');
    expect(await checkDepth('IFCDOOR', '0.05')).toBe('fail');

    // 3-way precedence: ordinary IfcPropertySet (60 mm) > IfcElementQuantity (80 mm) > predefined (50 mm),
    // while distinct quantity/predefined attributes are still merged into the same view.
    const threeWayIfc = typeQtoPlusPredefinedIfc.replace(
      '#20=IFCDOORTYPE(\'2Yv7qL0sH4bN9mK3jP1xR8\',$,\'DT\',$,$,(#30,#21),$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$);',
      `#20=IFCDOORTYPE('2Yv7qL0sH4bN9mK3jP1xR8',$,'DT',$,$,(#40,#30,#21),$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$);
#40=IFCPROPERTYSET('5Gi4xS7zP1kV6tR0qW8eY9',$,'Door Panel',$,(#41,#42));
#41=IFCPROPERTYSINGLEVALUE('Reference',$,IFCIDENTIFIER('DP-1'),$);
#42=IFCPROPERTYSINGLEVALUE('PanelDepth',$,IFCPOSITIVELENGTHMEASURE(60.),$);`
    ).replace(
      '#30=IFCELEMENTQUANTITY(\'5Gi4xS7zP1kV6tR0qW8eY5\',$,\'Door Panel\',$,$,(#31));',
      `#30=IFCELEMENTQUANTITY('5Gi4xS7zP1kV6tR0qW8eY5',$,'Door Panel',$,$,(#31,#32));
#32=IFCQUANTITYLENGTH('ExtraLength',$,$,120.,$);`
    );
    const threeAcc = createDataAccessor(
      await new IfcParser().parseColumnar(new TextEncoder().encode(threeWayIfc).buffer.slice(0) as ArrayBuffer)
    );
    for (const id of [20, 10]) {
      const panels = threeAcc.getPropertySets(id).filter((p) => p.name === 'Door Panel');
      expect(panels).toHaveLength(1);
      expect(panels[0].properties.find((p) => p.name === 'Reference')?.value).toBe('DP-1');
      expect(panels[0].properties.find((p) => p.name === 'PanelDepth')?.value).toBeCloseTo(0.06, 12);
      expect(panels[0].properties.find((p) => p.name === 'ExtraLength')?.value).toBeCloseTo(0.12, 12);
      expect(panels[0].properties.find((p) => p.name === 'PanelPosition')?.value).toBe('LEFT');
    }
  });

  it('decodes each type-owned predefined record at most once per occurrence and type read (#12375)', async () => {
    const typePredefinedIfc = `ISO-10303-21;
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
#20=IFCDOORTYPE('2Yv7qL0sH4bN9mK3jP1xR8',$,'DT',$,$,(#21,#22,#40),$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$);
#21=IFCDOORLININGPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU1',$,'Door Lining',$,100.,50.,$,$,$,$,$,$,$,$,$,$,$);
#22=IFCDOORPANELPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU2',$,'Door Panel',$,50.,.SWINGING.,0.5,.LEFT.,$);
#40=IFCPROPERTYSET('5Gi4xS7zP1kV6tR0qW8eY5',$,'Pset_DoorCommon',$,(#41));
#41=IFCPROPERTYSINGLEVALUE('Reference',$,IFCIDENTIFIER('DP-1'),$);
#27=IFCRELDEFINESBYTYPE('2Df1uP4wM8hS3qO7nT5bV2',$,$,$,(#10),#20);
ENDSEC;
END-ISO-10303-21;
`;
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(typePredefinedIfc).buffer.slice(0) as ArrayBuffer);
    const acc = createDataAccessor(store);
    const extractSpy = vi.spyOn(EntityExtractor.prototype, 'extractEntity');
    try {
      const occSets = acc.getPropertySets(10);
      expect(occSets.find((s) => s.name === 'Door Lining')?.properties.find((p) => p.name === 'LiningDepth')?.value).toBeCloseTo(0.1, 12);
      expect(occSets.find((s) => s.name === 'Door Panel')?.properties.find((p) => p.name === 'PanelDepth')?.value).toBeCloseTo(0.05, 12);
      expect(occSets.find((s) => s.name === 'Door Panel')?.properties.find((p) => p.name === 'PanelPosition')?.value).toBe('LEFT');
      expect(occSets.find((s) => s.name === 'Pset_DoorCommon')?.properties.find((p) => p.name === 'Reference')?.value).toBe('DP-1');

      const occIds = extractSpy.mock.calls.map(([ref]) => ref.expressId);
      expect(occIds.filter((id) => id === 21)).toHaveLength(1);
      expect(occIds.filter((id) => id === 22)).toHaveLength(1);

      extractSpy.mockClear();
      const typeSets = acc.getPropertySets(20);
      expect(typeSets.find((s) => s.name === 'Door Lining')?.properties.find((p) => p.name === 'LiningDepth')?.value).toBeCloseTo(0.1, 12);
      expect(typeSets.find((s) => s.name === 'Door Panel')?.properties.find((p) => p.name === 'PanelDepth')?.value).toBeCloseTo(0.05, 12);

      const typeIds = extractSpy.mock.calls.map(([ref]) => ref.expressId);
      expect(typeIds.filter((id) => id === 21)).toHaveLength(1);
      expect(typeIds.filter((id) => id === 22)).toHaveLength(1);
    } finally {
      extractSpy.mockRestore();
    }
  });

  it('omits entity-reference attributes such as ShapeAspectStyle from IDS property sets (#12375)', async () => {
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
#20=IFCDOORTYPE('2Yv7qL0sH4bN9mK3jP1xR8',$,'DT',$,$,(#21,#22),$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$);
#${shapeId}=IFCSHAPEASPECT($,'Frame',$,$,$);
#21=IFCDOORLININGPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU1',$,'Door Lining',$,100.,$,$,$,$,$,$,$,$,$,#${shapeId},$,$);
#22=IFCDOORPANELPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU2',$,'Door Panel',$,50.,.SWINGING.,0.5,.LEFT.,#${shapeId});
#27=IFCRELDEFINESBYTYPE('2Df1uP4wM8hS3qO7nT5bV2',$,$,$,(#10),#20);
ENDSEC;
END-ISO-10303-21;
`;
    const accA = createDataAccessor(await new IfcParser().parseColumnar(new TextEncoder().encode(buildShapeAspectIfc(123)).buffer.slice(0) as ArrayBuffer));
    const accB = createDataAccessor(await new IfcParser().parseColumnar(new TextEncoder().encode(buildShapeAspectIfc(456)).buffer.slice(0) as ArrayBuffer));

    for (const id of [10, 20]) {
      expect(accA.getPropertySets(id)).toEqual(accB.getPropertySets(id));
      for (const pset of accA.getPropertySets(id)) {
        expect(pset.properties.map((p) => p.name)).not.toContain('ShapeAspectStyle');
      }
      expect(
        accA.getPropertySets(id).find((s) => s.name === 'Door Lining')?.properties.find((p) => p.name === 'LiningDepth')?.value,
      ).toBeCloseTo(0.1, 12);
    }
  });
});
