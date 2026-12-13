/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { PropertyValueType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, extractPropertiesOnDemand } from '@ifc-lite/parser';
import { StepExporter } from './step-exporter.js';

const fixture = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('wall.ifc','2026',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCWALL('0aaaaaaaaaaaaaaaaaaaaa',$,'Wall',$,$,$,$,$,.NOTDEFINED.);
#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#4=IFCPROPERTYSINGLEVALUE('Width','Nominal',IFCLENGTHMEASURE(35.),#3);
#5=IFCPROPERTYENUMERATION('States',(IFCLABEL('NEW'),IFCLABEL('EXISTING')),$);
#6=IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('NEW')),#5);
#7=IFCPROPERTYSET('0bbbbbbbbbbbbbbbbbbbbb',$,'A','Original description',(#4,#6));
#8=IFCRELDEFINESBYPROPERTIES('0ccccccccccccccccccccc',$,$,$,(#1),#7);
ENDSEC;
END-ISO-10303-21;`;

const path = (psetName: string, propName?: string) => ({ psetName, propName });

async function setup(extra = '') {
  const bytes = new TextEncoder().encode(fixture.replace('ENDSEC;\nEND-ISO', extra + '\nENDSEC;\nEND-ISO'));
  const store = await new IfcParser().parseColumnar(bytes.buffer);
  const view = new MutablePropertyView(null, 'wall');
  view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id));
  const write = () => new TextDecoder().decode(new StepExporter(store, view)
    .export({ schema: 'IFC4', applyMutations: true }).content);
  return { view, write };
}

describe('renamed STEP property records', () => {
  it('keeps the exact source Unit when an edited measure changes name', async () => {
    const { view, write } = await setup();
    view.setProperty(1, 'A', 'Width', 40, PropertyValueType.Real);
    view.renameProperty([1], path('A', 'Width'), path('A', 'Size'));
    // Two millimetre units make a fresh symbol lookup distinguishable from retaining #3.
    expect.soft(write()).toMatch(/IFCPROPERTYSINGLEVALUE\('Size',\$,IFCLENGTHMEASURE\(40\.?0*\),#3\)/);
    expect(view.getForEntity(1)[0].properties.find(p => p.name === 'Size'))
      .toMatchObject({ value: 40, unitSiScale: 0.001 });
  });

  it('preserves an edited enumeration across both a move and a set rename', async () => {
    const { view, write } = await setup();
    view.setProperty(1, 'A', 'Status', 'EXISTING');
    view.renameProperty([1], path('A', 'Status'), path('B', 'Phase'));
    view.renameProperty([1], path('B'), path('C'));
    expect(write()).toContain("IFCPROPERTYENUMERATEDVALUE('Phase',$,(IFCLABEL('EXISTING')),#5)");
  });

  it('refuses an unwritable member even when its whole set changes name', async () => {
    const { view, write } = await setup();
    view.setPositionalAttribute(6, 2, { typed: { type: 'IFC;BAD', value: 1 } });
    view.setProperty(1, 'A', 'Status', 'EXISTING');
    view.renameProperty([1], path('A'), path('B'));
    expect(write).toThrow('Cannot write "IFC;BAD" as a STEP type name');
  });

  it('does not transfer a masked set identity or description to its replacement', async () => {
    const { view, write } = await setup();
    view.deletePropertySet(1, 'A');
    view.createPropertySet(1, 'A', [{ name: 'Code', value: 'replacement' }]);
    view.renameProperty([1], path('A'), path('B'));
    const step = write();
    expect(step).toMatch(/IFCPROPERTYSET\('[^']+',\$,'B',\$,/);
    expect(step).not.toContain('0bbbbbbbbbbbbbbbbbbbbb');
    expect(step).not.toContain('Original description');
  });

  it('omits an orphaned old atom while preserving the renamed record verbatim', async () => {
    const { view, write } = await setup();
    view.renameProperty([1], path('A', 'Width'), path('A', 'Size'));
    const step = write();
    expect(step).toContain("IFCPROPERTYSINGLEVALUE('Size','Nominal',IFCLENGTHMEASURE(35.),#3)");
    expect(step).not.toMatch(/^#4=/m);
  });

  it('retains the original atom for another set still referencing it', async () => {
    const { view, write } = await setup(`#9=IFCPROPERTYSET('0ddddddddddddddddddddd',$,'Other',$,(#4));
#10=IFCRELDEFINESBYPROPERTIES('0eeeeeeeeeeeeeeeeeeeee',$,$,$,(#1),#9);`);
    view.renameProperty([1], path('A', 'Width'), path('A', 'Size'));
    expect(write()).toContain("#4=IFCPROPERTYSINGLEVALUE('Width'");
  });
});
