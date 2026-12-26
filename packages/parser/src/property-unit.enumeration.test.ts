/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { extractPropertiesOnDemand, IfcParser } from './index.js';

const FILE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('q','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,#3);
#3=IFCUNITASSIGNMENT((#4));
#4=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#5=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#6=IFCPROPERTYENUMERATION('W',(IFCLENGTHMEASURE(1.),IFCLENGTHMEASURE(2.)),#5);
#7=IFCPROPERTYENUMERATION('N',(IFCLENGTHMEASURE(1.)),$);
#10=IFCPROPERTYENUMERATEDVALUE('Own',$,(IFCLENGTHMEASURE(2.)),#6);
#11=IFCPROPERTYENUMERATEDVALUE('None',$,(IFCLENGTHMEASURE(1.)),#7);
#12=IFCPROPERTYENUMERATEDVALUE('Free',$,(IFCLENGTHMEASURE(1.)),$);
#13=IFCPROPERTYENUMERATEDVALUE('Lost',$,(IFCLENGTHMEASURE(1.)),#99);
#14=IFCPROPERTYENUMERATEDVALUE('Label',$,(IFCLABEL('NEW')),#99);
#20=IFCWALL('0000000000000000000020',$,'w',$,$,$,$,$,$);
#21=IFCPROPERTYSET('0000000000000000000021',$,'S',$,(#10,#11,#12,#13,#14));
#22=IFCRELDEFINESBYPROPERTIES('0000000000000000000022',$,$,$,(#20),#21);
ENDSEC;
END-ISO-10303-21;`;

describe('the unit of an enumerated value (#14990)', () => {
  it('is the one of its enumeration; a lost enumeration is a unit that cannot be read, except for labels', async () => {
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(FILE).buffer as ArrayBuffer);
    const units = extractPropertiesOnDemand(store, 20)[0].properties.map(({ name, unit, unitSiScale }) => [name, unit, unitSiScale]);
    expect(units).toEqual([
      ['Own', 'm', 1], ['None', undefined, undefined], ['Free', undefined, undefined], ['Lost', '#99', undefined], ['Label', undefined, undefined],
    ]);
  });
});
