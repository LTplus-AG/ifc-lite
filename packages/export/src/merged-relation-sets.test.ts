/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14665: a relation over several sets, merged into IFC2X3, becomes one relation per set. */
import { describe, expect, it } from 'vitest';
import { deterministicGlobalId, IfcParser } from '@ifc-lite/parser';
import { MergedExporter } from './merged-exporter.js';
import { StepExporter } from './step-exporter.js';

const LIST = '(#12,#22,#32)';

/** Two walls on one relation over a property set, another one and a quantity set. `n` keeps the GlobalIds of two models apart. */
async function model(schema: string, definitions: string, n = 1, related = '(#1,#2)', second = '', secondName = 'Pset_B') {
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
#22=IFCPROPERTYSET(${guid('022')},$,'${secondName}',$,(#20));
#30=IFCQUANTITYLENGTH('Length',$,$,5.,$);
#32=IFCELEMENTQUANTITY(${guid('032')},$,'Qto_C',$,$,(#30));
#40=IFCRELDEFINESBYPROPERTIES(${guid('040')},$,'defs',$,${related},${definitions});
#36=IFCPROPERTYSET(${guid('036')},$,'Pset_D',$,(#10));
#50=IFCRELDEFINESBYPROPERTIES('0BBBBBBBBBBBBBBBBBBB50',$,'after',$,(#1),#36);
${second && `#41=IFCRELDEFINESBYPROPERTIES(${guid('041')},$,'defs',$,${second});\n`}ENDSEC;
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
  return lines.filter(line => line.includes('=IFCRELDEFINESBYPROPERTIES(') && line.includes("'defs'")).map(line => {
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
        const single = new StepExporter(models[0].dataStore).export({ schema: 'IFC2X3' });
        expect(found.slice(0, 3)).toEqual(relations(single.content));
        expect(found.map(([guid]) => guid)).toEqual([
          one,
          deterministicGlobalId(`rel-split|${one}|1,2|22`),
          deterministicGlobalId(`rel-split|${one}|1,2|32`),
          two,
          deterministicGlobalId(`rel-split|${two}|51,52|72`),
          deterministicGlobalId(`rel-split|${two}|51,52|82`),
        ]);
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

  /** Every (element, set) pair the file states. */
  const pairs = (content: Uint8Array, relationCount: number) => {
    const found = relations(content);
    expect(found).toHaveLength(relationCount);
    return found.flatMap(([, elements, set]) => elements!.split(',').map(element => `${element} ${set}`)).sort();
  };

  for (const typed of [true, false]) {
    const list = (sets: string) => (typed ? `IFCPROPERTYSETDEFINITIONSET(${sets})` : sets);
    it(`keeps every set of relations that share one, in one model and across two (${typed ? 'typed' : 'bare'})`, async () => {
      // The second model repeats the first one's walls and sets, and relates them otherwise.
      const first = await model('IFC4', '#12', 1, '(#1)');
      const second = { ...(await model('IFC4', list('(#12,#22)'), 1, '(#1)', `(#2),${list('(#12,#32)')}`)), id: 'm2', name: 'm2' };
      const expected = ['Wall 1 Pset_A', 'Wall 1 Pset_B', 'Wall 2 Pset_A', 'Wall 2 Qto_C'];
      // One relation per set, the only number IFC2X3 allows: the first model's takes the second one's elements.
      expect(pairs(new MergedExporter([first, second]).export({ schema: 'IFC2X3' }).content, 3)).toEqual(expected);
      expect(pairs((await new MergedExporter([first, second]).exportAsync({ schema: 'IFC2X3' })).content, 3)).toEqual(expected);
      // The same when one model has them all.
      expect(pairs(new MergedExporter([second, first]).export({ schema: 'IFC2X3' }).content, 3)).toEqual(expected);
      expect(pairs(new MergedExporter([second]).export({ schema: 'IFC2X3' }).content, 3)).toEqual(expected);
    });
  }

  it('writes the relations of two copies of a model once', async () => {
    const copies = [await model('IFC4', LIST), { ...(await model('IFC4', LIST)), id: 'm2', name: 'm2' }];
    expect(relations(new MergedExporter(copies).export({ schema: 'IFC2X3' }).content)).toHaveLength(3);
  });

  it('uses a later relation when that keeps the order of sets with one name', async () => {
    const input = await model('IFC4', '#22', 1, '(#2)', '(#1),IFCPROPERTYSETDEFINITIONSET((#12,#22))', 'Pset_A');
    const single = new StepExporter(input.dataStore).export({ schema: 'IFC2X3' });
    const merged = new MergedExporter([input]).export({ schema: 'IFC2X3' });
    const found = relations(merged.content);
    expect(found).toEqual(relations(single.content));
    expect(found.map(([, owners, set]) => [owners, set])).toEqual([
      ['Wall 1', 'Pset_A'],
      ['Wall 2,Wall 1', 'Pset_A'],
    ]);
    expect(merged.stats.warnings.join('\n')).not.toContain('changed places');
  });

  it('names two sets of one name that change places', async () => {
    // The two walls read the same two sets in opposite orders.
    const input = await model('IFC4', '(#12,#22)', 1, '(#1)', '(#2),IFCPROPERTYSETDEFINITIONSET((#22,#12))', 'Pset_A');
    const { stats } = new MergedExporter([input]).export({ schema: 'IFC2X3' });
    expect(stats.warnings.filter(warning => warning.includes('changed places'))).toEqual([
      'IFC2X3 lets only one relation name a set, so the property sets named "Pset_A" changed places on #2. All of them were written, but an edit by that name can now reach a different one.',
    ]);
  });
});
