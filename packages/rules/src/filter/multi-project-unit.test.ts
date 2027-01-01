/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14634: a rule with a bound in SI read every element in the units of the file's first project, so a wall of 300 mm in
 * a second project counted as 300 m wide.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { evaluateFilterRules } from './filter-evaluate.js';
import type { FilterRule } from './filter-rules.js';

/** Wall A, width 3, is in project #1 with the length unit `fileUnit`. Wall B is in project #2 with the assignment `units`. */
async function parse(width: number, units = '#40', fileUnit = '#31'): Promise<IfcDataStore> {
  const bytes = new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');FILE_NAME('t','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1= IFCPROJECT('0Proj000000000000000001',$,'P',$,$,$,$,$,#30);
#2= IFCPROJECT('0Proj000000000000000002',$,'Q',$,$,$,$,$,${units});
#30= IFCUNITASSIGNMENT((${fileUnit}));
#31= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#40= IFCUNITASSIGNMENT((#41));
#41= IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#42= IFCUNITASSIGNMENT((#43));
#43= IFCSIUNIT(*,.TIMEUNIT.,$,.SECOND.);
#44= IFCUNITASSIGNMENT((#31));
#50= IFCBUILDING('0Build00000000000000050',$,'A',$,$,$,$,$,$,$,$,$);
#51= IFCBUILDING('0Build00000000000000051',$,'B',$,$,$,$,$,$,$,$,$);
#52= IFCRELAGGREGATES('0Rel0000000000000000052',$,$,$,#1,(#50));
#53= IFCRELAGGREGATES('0Rel0000000000000000053',$,$,$,#2,(#51));
#101= IFCWALL('0WallA0000000000000001A',$,'Wall A',$,$,$,$,$,$);
#102= IFCWALL('0WallB0000000000000002A',$,'Wall B',$,$,$,$,$,$);
#103= IFCRELCONTAINEDINSPATIALSTRUCTURE('0Rel0000000000000000103',$,$,$,(#101),#50);
#104= IFCRELCONTAINEDINSPATIALSTRUCTURE('0Rel0000000000000000104',$,$,$,(#102),#51);
#110= IFCQUANTITYLENGTH('Width',$,$,3.,$);
#111= IFCELEMENTQUANTITY('0Qto0000000000000000111',$,'Qto_WallBaseQuantities',$,$,(#110));
#112= IFCRELDEFINESBYPROPERTIES('0Rel0000000000000000112',$,$,$,(#101),#111);
#120= IFCQUANTITYLENGTH('Width',$,$,${width}.,$);
#121= IFCELEMENTQUANTITY('0Qto0000000000000000121',$,'Qto_WallBaseQuantities',$,$,(#120));
#122= IFCRELDEFINESBYPROPERTIES('0Rel0000000000000000122',$,$,$,(#102),#121);
#123= IFCPROPERTYSINGLEVALUE('Height',$,IFCLENGTHMEASURE(${width}.),$);
#124= IFCPROPERTYSET('0Pset000000000000000124',$,'Pset_Dims',$,(#123));
#125= IFCRELDEFINESBYPROPERTIES('0Rel0000000000000000125',$,$,$,(#102),#124);
ENDSEC;
END-ISO-10303-21;
`);
  return new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
}
const width = { kind: 'quantity', setName: 'Qto_WallBaseQuantities', quantityName: 'Width', op: 'gte', value: 2, valueUnit: 'si' } as const;
const height = { kind: 'property', setName: 'Pset_Dims', propertyName: 'Height', op: 'gte', value: '2', valueUnit: 'si' } as const;
const names = (store: IfcDataStore, rule: FilterRule) => evaluateFilterRules('m', store, [rule], 'AND').map((e) => e.name).sort();

describe('a rule in SI over a file with a metre and a millimetre project (#14634)', () => {
  it('reads each wall in the units of its own project', async () => {
    const narrow = await parse(300);
    assert.deepEqual(names(narrow, width), ['Wall A']);
    assert.deepEqual(names(narrow, height), []);
    const wide = await parse(3000);
    assert.deepEqual(names(wide, width), ['Wall A', 'Wall B']);
    assert.deepEqual(names(wide, height), ['Wall B']);
  });

  it('does so with the millimetre project first', async () => {
    const store = await parse(3, '#44', '#41');
    assert.deepEqual(names(store, width), ['Wall B']);
    assert.deepEqual(names(store, height), ['Wall B']);
  });

  it('reads a wall in the units of the file when its project states none', async () => {
    assert.deepEqual(names(await parse(3, '$'), width), ['Wall A', 'Wall B']);
    assert.deepEqual(names(await parse(1, '$'), width), ['Wall A']);
  });

  it('reads 300 of a project without a length unit as 300 mm in a millimetre file, whatever else it states', async () => {
    for (const units of ['$', '#42']) {
      const thin = await parse(300, units, '#41');
      assert.deepEqual([names(thin, width), names(thin, height)], [[], []], units);
      const thick = await parse(3000, units, '#41');
      assert.deepEqual([names(thick, width), names(thick, height)], [['Wall B'], ['Wall B']], units);
    }
  });

  it('refuses to compare a wall whose project has units that cannot be read', async () => {
    const store = await parse(3000, '#999');
    assert.throws(() => names(store, width), /Qto_WallBaseQuantities\.Width cannot be compared: its unit in the model cannot be read/);
    assert.throws(() => names(store, height), /Pset_Dims\.Height cannot be compared/);
  });
});
