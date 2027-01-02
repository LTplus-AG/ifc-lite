/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { PropertyValueType } from '@ifc-lite/data';
import { IfcParser } from './ifc-parser.js';

it.each(['IFC2X3', 'IFC4', 'IFC4X3'])('keeps exact integer literals in %s single values', async (schema) => {
  // IfcCountMeasure changed from NUMBER to INTEGER in IFC4X3.
  const count = schema === 'IFC4X3' ? '7' : '-3.5';
  const source = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('samples.ifc','2026-12-26T12:00:00',('Test'),('Test'),'Test','Test','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
#11=IFCPROJECT('0000000000000000000011',$,'Readings',$,$,$,$,(#12),#15);
#12=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#13,$);
#13=IFCAXIS2PLACEMENT3D(#14,$,$);
#14=IFCCARTESIANPOINT((0.,0.,0.));
#15=IFCUNITASSIGNMENT((#16));
#16=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#1=IFCWALL('0000000000000000000001',$,'Wall',$,$,$,$,$${schema === 'IFC2X3' ? '' : ',.STANDARD.'});
#2=IFCRELDEFINESBYPROPERTIES('0000000000000000000002',$,$,$,(#1),#3);
#3=IFCPROPERTYSET('0000000000000000000003',$,'Telemetry',$,(#4,#5,#6,#7,#8,#21,#22,#23,#24,#25${schema === 'IFC2X3' ? '' : ',#26,#27'}));
#4=IFCPROPERTYSINGLEVALUE('First',$,IFCNUMERICMEASURE(1735689600000000000),$);
#5=IFCPROPERTYSINGLEVALUE('Second',$,IFCNUMERICMEASURE(1735689600000000001),$);
#6=IFCPROPERTYSINGLEVALUE('Safe',$,IFCNUMERICMEASURE(42),$);
#7=IFCPROPERTYSINGLEVALUE('Fraction',$,IFCNUMERICMEASURE(12.5),$);
#8=IFCPROPERTYSINGLEVALUE('Decimal',$,IFCNUMERICMEASURE(1735689600000000001.),$);
#21=IFCPROPERTYSINGLEVALUE('Negative',$,IFCINTEGER(-9007199254740993),$);
#22=IFCPROPERTYSINGLEVALUE('LargeCount',$,IFCCOUNTMEASURE(9007199254740993),$);
#23=IFCPROPERTYSINGLEVALUE('Count',$,IFCCOUNTMEASURE(${count}),$);
#24=IFCPROPERTYSINGLEVALUE('Label',$,IFCLABEL('009007199254740993'),$);
#25=IFCPROPERTYSINGLEVALUE('Real',$,IFCREAL(9007199254740993.),$);
${schema === 'IFC2X3' ? '' : `#26=IFCPROPERTYSINGLEVALUE('Positive',$,IFCPOSITIVEINTEGER(9007199254740993),$);
#27=IFCPROPERTYSINGLEVALUE('Timestamp',$,IFCTIMESTAMP(9007199254740995),$);`}
ENDSEC;
END-ISO-10303-21;`;
  const bytes = new TextEncoder().encode(source).buffer;
  const store = await new IfcParser().parseColumnar(bytes, { disableWorkerScan: true });
  const [set] = store.getProperties(1);
  const values = Object.fromEntries(set.properties.map(p => [p.name, p.value]));
  expect(values).toEqual({
    First: '1735689600000000000',
    Second: '1735689600000000001',
    ...(schema === 'IFC2X3' ? {} : { Positive: '9007199254740993', Timestamp: '9007199254740995' }),
    Safe: 42,
    Fraction: 12.5,
    Decimal: Number('1735689600000000001.'),
    Negative: '-9007199254740993',
    LargeCount: '9007199254740993',
    Count: Number(count),
    Label: '009007199254740993',
    Real: Number('9007199254740993.'),
  });
  expect(set.properties.find(p => p.name === 'Count')).toMatchObject({
    type: schema === 'IFC4X3' ? PropertyValueType.Integer : PropertyValueType.Real,
    dataType: 'IFCCOUNTMEASURE',
  });
  const legacy = (await new IfcParser().parse(bytes)).propertySets.get(3)?.properties;
  if (schema !== 'IFC2X3') {
    expect(legacy?.get('Positive')?.value).toBe('IFCPOSITIVEINTEGER,9007199254740993');
    expect(legacy?.get('Timestamp')?.value).toBe('IFCTIMESTAMP,9007199254740995');
  }
  expect(legacy?.get('Second')?.value).toBe('IFCNUMERICMEASURE,1735689600000000001');
  expect(legacy?.get('Negative')?.value).toBe('IFCINTEGER,-9007199254740993');
  expect(legacy?.get('LargeCount')?.value).toBe('IFCCOUNTMEASURE,9007199254740993');
  expect(legacy?.get('Label')?.value).toBe('IFCLABEL,009007199254740993');
});
