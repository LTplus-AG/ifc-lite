/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IfcParser } from '@ifc-lite/parser';
import { positionCompletion } from './complete-position';

const parseIfcBytes = (bytes: Uint8Array) => new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
const ifc = (data: string) => new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t','',(''),(''),'','','');
FILE_SCHEMA(('IFC2X3'));
ENDSEC;
DATA;
#1=IFCPROJECT('1mj5Hja8yfJfRTJSXP39EZ',$,'P',$,$,$,$,$,$);
#20=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('EPSG:2056'),$);
#21=IFCPROPERTYSET('27AKTMp8j58fBEhvkJkcNJ',$,'ePset_ProjectedCRS',$,(#20));
${data}
ENDSEC;
END-ISO-10303-21;
`);

test('a conversion edit takes no position from an ePset_RigidOperation, as from an IfcRigidOperation (#12262)', async () => {
  const store = await parseIfcBytes(ifc(`#10=IFCPROPERTYSINGLEVALUE('FirstCoordinate',$,IFCLENGTHMEASURE(2600000.),$);
#11=IFCPROPERTYSINGLEVALUE('SecondCoordinate',$,IFCLENGTHMEASURE(1200000.),$);
#16=IFCPROPERTYSET('2If4Y3Lpv6dgTDkC5x_dnr',$,'ePset_RigidOperation',$,(#10,#11));`));
  assert.deepEqual(positionCompletion(store, { mapConversion: { scale: 1 } }).map(({ value }) => value), [0, 0, 0]);
});

test('a conversion edit still takes the position an ePSet_MapConversion holds', async () => {
  const store = await parseIfcBytes(ifc(`#10=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(2600000.),$);
#11=IFCPROPERTYSINGLEVALUE('Northings',$,IFCLENGTHMEASURE(1200000.),$);
#16=IFCPROPERTYSET('2If4Y3Lpv6dgTDkC5x_dnr',$,'ePSet_MapConversion',$,(#10,#11));`));
  assert.deepEqual(positionCompletion(store, { mapConversion: { scale: 1 } }).map(({ value }) => value), [2600000, 1200000, 0]);
});
