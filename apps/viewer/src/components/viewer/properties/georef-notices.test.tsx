/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractGeoreferencingOnDemand } from '@ifc-lite/parser';
import { parseIfcBytes } from '@/test/georef-check-fixture.js';
import { isReadOnlyCoordinateOperation } from './georef-notices';

/** Read the georeference of an IFC2X3 file holding `data` the way the viewer does. */
async function georefOf(data: string) {
  const ifc = `ISO-10303-21;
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
`;
  return extractGeoreferencingOnDemand(await parseIfcBytes(new TextEncoder().encode(ifc)));
}

test('an ePset_RigidOperation georeference is read-only, like an IfcRigidOperation (#12262)', async () => {
  // An edit would write an ePSet_MapConversion beside it: a second operation.
  const georef = await georefOf(`#10=IFCPROPERTYSINGLEVALUE('FirstCoordinate',$,IFCLENGTHMEASURE(2600000.),$);
#11=IFCPROPERTYSINGLEVALUE('SecondCoordinate',$,IFCLENGTHMEASURE(1200000.),$);
#16=IFCPROPERTYSET('2If4Y3Lpv6dgTDkC5x_dnr',$,'ePset_RigidOperation',$,(#10,#11));`);
  assert.equal(georef?.source, 'ePSetMapConversion');
  assert.equal(isReadOnlyCoordinateOperation(georef), true);
});

test('an ePSet_MapConversion georeference stays editable', async () => {
  const georef = await georefOf(`#10=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(2600000.),$);
#16=IFCPROPERTYSET('2If4Y3Lpv6dgTDkC5x_dnr',$,'ePSet_MapConversion',$,(#10));`);
  assert.equal(georef?.source, 'ePSetMapConversion');
  assert.equal(isReadOnlyCoordinateOperation(georef), false);
});
