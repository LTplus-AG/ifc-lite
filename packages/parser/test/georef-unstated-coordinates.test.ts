/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14805: a coordinate the file leaves unset reads as 0, and the result says that the file does not state it. */

import { describe, expect, it } from 'vitest';
import { extractGeoreferencingOnDemand, IfcParser } from '../src/index.js';

const conversionOf = async (records: string) => {
  const text = `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;
#1=IFCPROJECT('0Project00000000000001',$,'P',$,$,$,$,(#2),$);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,$,$);
${records}\nENDSEC;\nEND-ISO-10303-21;`;
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer, { disableWorkerScan: true });
  return extractGeoreferencingOnDemand(store)?.mapConversion;
};
const native = (coordinates: string) => conversionOf(`#3=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,$);\n#4=IFCMAPCONVERSION(#2,#3,${coordinates},$,$,$);`);

describe('coordinates the file does not state', () => {
  it('are named beside the 0 they read as', async () => {
    expect(await native('2600000.,$,$')).toMatchObject({ eastings: 2600000, northings: 0, orthogonalHeight: 0, unstated: ['northings', 'orthogonalHeight'] });
  });
  it('are none when the file states 0', async () => {
    expect(await native('0.,0.,0.')).not.toHaveProperty('unstated');
  });
  it('are named for the property set of IFC2X3 too', async () => {
    const conversion = await conversionOf(`#5=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(5.),$);
#6=IFCPROPERTYSINGLEVALUE('Northings',$,IFCLENGTHMEASURE(6.),$);
#7=IFCPROPERTYSET('0Pset00000000000000007',$,'ePset_MapConversion',$,(#5,#6));
#8=IFCRELDEFINESBYPROPERTIES('0Rel000000000000000008',$,$,$,(#1),#7);`);
    expect(conversion).toMatchObject({ eastings: 5, northings: 6, orthogonalHeight: 0, unstated: ['orthogonalHeight'] });
  });
});
