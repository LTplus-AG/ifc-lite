/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { parse } from './__test__/storey-fixtures.oracle.js';
import { layerSetLengthScale } from './layer-set-unit.js';

const PROJECT = (base: number, prefix: string) => `#${base + 1}=IFCPROJECT('0Usage000000000000${base + 1000}',$,'P',$,$,$,$,$,#${base + 2});
#${base + 2}=IFCUNITASSIGNMENT((#${base + 3}));
#${base + 3}=IFCSIUNIT(*,.LENGTHUNIT.,${prefix},.METRE.);
#${base + 4}=IFCBUILDINGSTOREY('0Storey00000000000${base + 1000}',$,'S',$,$,$,$,$,.ELEMENT.,0.);
#${base + 5}=IFCRELAGGREGATES('0Aggre000000000000${base + 1000}',$,$,$,#${base + 1},(#${base + 4}));
#${base + 6}=IFCWALL('0Walls000000000000${base + 1000}',$,'W',$,$,$,$,$,$);
#${base + 7}=IFCRELCONTAINEDINSPATIALSTRUCTURE('0Conta000000000000${base + 1000}',$,$,$,(#${base + 6}),#${base + 4});
#${base + 8}=IFCMATERIALLAYERSETUSAGE($,.AXIS2.,.POSITIVE.,0.,$);
#${base + 9}=IFCRELASSOCIATESMATERIAL('0Assoc000000000000${base + 1000}',$,$,$,(#${base + 6}),#${base + 8});`;

it('a usage that names no layer set has the unit of its own element only (#14634)', async () => {
  const store = await parse(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
${PROJECT(0, '$')}
${PROJECT(100, '.MILLI.')}
ENDSEC;
END-ISO-10303-21;
`);
  expect(layerSetLengthScale(store, null, 8, 1)).toBe(1);
  expect(layerSetLengthScale(store, null, 108, 1)).toBe(0.001);
});
