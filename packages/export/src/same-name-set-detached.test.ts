/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15377 beside #14977: three property sets of one name, the first of them
 * detached by GlobalId. An edit by name then reaches the second one. A view
 * without a property reader gets its sets from the exporter's store, where the
 * detached one is still listed; it must not keep the edit out of the file.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser, extractPropertiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { StepExporter } from './step-exporter.js';

const guid = (n: number) => `0OSuGGYUFyIf0LtE2900${String(n).padStart(2, '0')}`;
const WALL = 8;
const SOURCE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition[DesignTransferView]'),'2;1');
FILE_NAME('base.ifc','2026-08-08T10:00:00',(''),(''),'ifc-lite','ifc-lite','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'P',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#8=IFCWALL('${guid(8)}',$,'W1',$,$,$,$,$,$);
#20=IFCPROPERTYSINGLEVALUE('Shared',$,IFCLABEL('first'),$);
#21=IFCPROPERTYSET('${guid(21)}',$,'Pset_Dup',$,(#20));
#22=IFCRELDEFINESBYPROPERTIES('${guid(22)}',$,$,$,(#8),#21);
#30=IFCPROPERTYSINGLEVALUE('Shared',$,IFCLABEL('second'),$);
#31=IFCPROPERTYSINGLEVALUE('Beside',$,IFCLABEL('beside'),$);
#32=IFCPROPERTYSET('${guid(32)}',$,'Pset_Dup',$,(#30,#31));
#33=IFCRELDEFINESBYPROPERTIES('${guid(33)}',$,$,$,(#8),#32);
#40=IFCPROPERTYSINGLEVALUE('Third',$,IFCLABEL('third'),$);
#41=IFCPROPERTYSET('${guid(41)}',$,'Pset_Dup',$,(#40));
#42=IFCRELDEFINESBYPROPERTIES('${guid(42)}',$,$,$,(#8),#41);
ENDSEC;
END-ISO-10303-21;`;

const parse = (text: string): Promise<IfcDataStore> =>
  new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer, { disableWorkerScan: true });

describe('an edit beside a detached property set of the same name (#15377)', () => {
  it.each(['reader', 'none', 'empty table'] as const)('writes the new value with a view that has: %s', async reader => {
    const store = await parse(SOURCE);
    const view = new MutablePropertyView(reader === 'empty table' ? store.properties : null, 'm');
    if (reader === 'reader') {
      view.setOnDemandExtractor((id, current = view, owner = id) => extractPropertiesOnDemand(store, id, current, owner));
    }
    view.deletePropertySet(WALL, 'Pset_Dup', { globalId: guid(21) });
    view.setProperty(WALL, 'Pset_Dup', 'Shared', 'new');

    const saved = new TextDecoder().decode(new StepExporter(store, view).export({ schema: 'IFC4' }).content);
    const sets = extractPropertiesOnDemand(await parse(saved), WALL)
      .map(set => [set.name, Object.fromEntries(set.properties.map(property => [property.name, property.value]))]);
    expect(sets).toHaveLength(2);
    expect(sets).toEqual(expect.arrayContaining([
      ['Pset_Dup', { Shared: 'new', Beside: 'beside' }],
      ['Pset_Dup', { Third: 'third' }],
    ]));
  });
});
