/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14665: a relation over several sets, merged into IFC2X3, becomes one relation per set. */
import { describe, expect, it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { MergedExporter } from './merged-exporter.js';

const LIST = '(#12,#22,#32)';

/** Two walls on one relation over a property set, another one and a quantity set. `n` keeps the GlobalIds of two models apart. */
async function model(schema: string, definitions: string, n = 1) {
  const guid = (tail: string) => `'${n}AAAAAAAAAAAAAAAAAA${tail}'`;
  const text = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m.ifc','2024-05-01T10:00:00',(''),(''),'','','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
#1=IFCWALL(${guid('001')},$,'Wall 1',$,$,$,$,$,$);
#2=IFCWALL(${guid('002')},$,'Wall 2',$,$,$,$,$,$);
#10=IFCPROPERTYSINGLEVALUE('Fire',$,IFCLABEL('EI60'),$);
#12=IFCPROPERTYSET(${guid('012')},$,'Pset_A',$,(#10));
#20=IFCPROPERTYSINGLEVALUE('Other',$,IFCLABEL('o'),$);
#22=IFCPROPERTYSET(${guid('022')},$,'Pset_B',$,(#20));
#30=IFCQUANTITYLENGTH('Length',$,$,5.,$);
#32=IFCELEMENTQUANTITY(${guid('032')},$,'Qto_C',$,$,(#30));
#40=IFCRELDEFINESBYPROPERTIES(${guid('040')},$,'defs',$,(#1,#2),${definitions});
ENDSEC;
END-ISO-10303-21;
`;
  const dataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer);
  return { id: `m${n}`, name: `m${n}`, dataStore };
}

/** Each written relation as `[GlobalId, elements, name of its set]`, sets and elements by name. */
function relations(content: Uint8Array) {
  const lines = new TextDecoder().decode(content).split('\n');
  const names = new Map(lines.flatMap(line => {
    const m = /^(#\d+)=IFC(?:WALL|PROPERTYSET|ELEMENTQUANTITY)\w*\('[^']*',[^,]*,'([^']*)'/.exec(line);
    return m ? [[m[1], m[2]] as const] : [];
  }));
  const ids = lines.flatMap(line => /^#\d+(?==)/.exec(line) ?? []);
  expect(new Set(ids).size).toBe(ids.length);
  return lines.filter(line => line.includes('=IFCRELDEFINESBYPROPERTIES(')).map(line => {
    const m = /\('([^']*)',.*'defs',\$,\(([^)]*)\),(.*)\);$/.exec(line)!;
    return [m[1], m[2].split(',').map(ref => names.get(ref)).join(), names.get(m[3])];
  });
}

describe('MergedExporter: a relation over several sets in IFC2X3 (#14665)', () => {
  for (const schema of ['IFC4', 'IFC4X3_ADD2']) {
    for (const [spelling, definitions] of [['typed', `IFCPROPERTYSETDEFINITIONSET(${LIST})`], ['bare', LIST]]) {
      it(`gives each set its own relation (${schema}, ${spelling} list)`, async () => {
        const models = [await model(schema, definitions), await model(schema, definitions, 2)];
        const sync = new MergedExporter(models).export({ schema: 'IFC2X3' });
        const found = relations(sync.content);
        const [one, two] = ['1AAAAAAAAAAAAAAAAAA040', '2AAAAAAAAAAAAAAAAAA040'];
        expect(found.map(([, elements, set]) => [elements, set])).toEqual(
          [1, 2].flatMap(() => ['Pset_A', 'Pset_B', 'Qto_C'].map(set => ['Wall 1,Wall 2', set])));
        // The first set stays on the relation of the file; the others are new, each with a GlobalId of its own.
        expect([found[0][0], found[3][0]]).toEqual([one, two]);
        expect(new Set(found.map(([guid]) => guid)).size).toBe(6);
        expect(sync.stats.warnings.join('\n')).not.toContain('RelatingPropertyDefinition');
        const again = await new MergedExporter(models).exportAsync({ schema: 'IFC2X3' });
        expect(relations(again.content)).toEqual(found);
      });
    }
  }

  it('writes a list of one set as that set', async () => {
    for (const definitions of ['IFCPROPERTYSETDEFINITIONSET((#22))', '(#22)', 'IFCPROPERTYSETDEFINITIONSET((#22,#22))']) {
      const { content } = new MergedExporter([await model('IFC4', definitions)]).export({ schema: 'IFC2X3' });
      expect(relations(content)).toEqual([['1AAAAAAAAAAAAAAAAAA040', 'Wall 1,Wall 2', 'Pset_B']]);
    }
  });

  it('keeps the relations of two models apart that share only their first set', async () => {
    const base = await model('IFC4', '(#12,#22)');
    const other = { ...(await model('IFC4', '(#12,#32)')), id: 'm2', name: 'm2' };
    const { content } = new MergedExporter([base, other]).export({ schema: 'IFC2X3' });
    const sets = new Set(relations(content).map(([, , set]) => set));
    expect(sets).toEqual(new Set(['Pset_A', 'Pset_B', 'Qto_C']));
  });
});
