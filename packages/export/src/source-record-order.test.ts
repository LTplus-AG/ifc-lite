/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14624: an export writes the source records in the order of the opened file,
 * not by record number. A reader lists an element's property sets in the order
 * of their relations in the file, and between two sets of one name that order
 * decides which one an edit by name reaches.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser, extractPropertiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { StepExporter } from './step-exporter.js';
import type { StepExportOptions } from './step-export-types.js';
import { buildSubset, parseStep, serializeSubset } from './step-subset.js';

const RECORDS = [
  "#1=IFCWALL('1AAAAAAAAAAAAAAAAAAAA1',$,'One',$,$,$,$,$,$);",
  "#2=IFCWALL('1AAAAAAAAAAAAAAAAAAAA2',$,'Two',$,$,$,$,$,$);",
  "#5=IFCPROJECT('1CCCCCCCCCCCCCCCCCCCCC',$,'P',$,$,$,$,$,$);",
  "#10=IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('B'),$);",
  "#11=IFCPROPERTYSET('1DDDDDDDDDDDDDDDDDD00B',$,'Same',$,(#10));",
  "#12=IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('C'),$);",
  "#13=IFCPROPERTYSET('1DDDDDDDDDDDDDDDDDD00C',$,'Same',$,(#12));",
  // The relation with the higher number comes first.
  "#40=IFCRELDEFINESBYPROPERTIES('1EEEEEEEEEEEEEEEEEEE40',$,$,$,(#1,#2),#11);",
  "#20=IFCRELDEFINESBYPROPERTIES('1EEEEEEEEEEEEEEEEEEE20',$,$,$,(#1,#2),#13);",
];
const FILE_ORDER = [1, 2, 5, 10, 11, 12, 13, 40, 20];

const file = (records: readonly string[]): string => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');
FILE_NAME('t.ifc','2026-12-23T00:00:00',(''),(''),'t','t','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
${records.join('\n')}
ENDSEC;
END-ISO-10303-21;
`;

async function open(text: string, deferPropertyAtomIndex = false) {
  const store: IfcDataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, {
    disableWorkerScan: true, deferPropertyAtomIndex,
  });
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor((id, live = view, owner = id) => extractPropertiesOnDemand(store, id, live, owner));
  return { store, view };
}
type Session = Awaited<ReturnType<typeof open>>;

const run = ({ store, view }: Session, options: Partial<StepExportOptions> = {}) => {
  const { content, stats } = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true, ...options });
  return { text: new TextDecoder().decode(content), warnings: stats.warnings };
};
const save = (session: Session, options?: Partial<StepExportOptions>): string => run(session, options).text;

const subset = (text: string, ...products: number[]): string => {
  const parsed = parseStep(text);
  return serializeSubset(buildSubset(new Set(products), parsed), parsed);
};

/** The sets of an element IN ORDER, as `name=value`. */
const sets = ({ view }: Session, id: number): string[] =>
  view.getForEntity(id).map(pset => `${pset.name}=${pset.properties.map(p => String(p.value)).join('+')}`);

/** The record numbers in the order they are written. */
const ids = (text: string): number[] => [...text.matchAll(/^#(\d+)=/gm)].map(m => Number(m[1]));

describe('#14624 StepExporter', () => {
  it('keeps the order of same-named sets through a save without an edit', async () => {
    const opened = await open(file(RECORDS));
    expect(sets(opened, 1)).toEqual(['Same=B', 'Same=C']);
    const text = save(opened);
    expect(ids(text)).toEqual(FILE_ORDER);
    expect(sets(await open(text), 1)).toEqual(['Same=B', 'Same=C']);
  });

  it('leaves the next edit by name on the set it reached before the save', async () => {
    const opened = await open(file(RECORDS));
    const saved = await open(save(opened));
    for (const { view } of [opened, saved]) view.setProperty(1, 'Same', 'N', 'next');
    expect(sets(saved, 1)).toEqual(sets(opened, 1));
    expect(sets(saved, 1)).toContain('Same=next');
  });

  it('keeps the order in a schema conversion', async () => {
    const text = save(await open(file(RECORDS)), { schema: 'IFC4X3' });
    expect(ids(text).filter(id => id === 20 || id === 40)).toEqual([40, 20]);
    expect(sets(await open(text), 1)).toEqual(['Same=B', 'Same=C']);
  });

  it('keeps the relation an earlier save split off where that save wrote it', async () => {
    // #20 names both #11 and #15; taking #11 off wall #1 gives that wall a new, high-numbered relation for #15.
    const first = await open(file([
      ...RECORDS.slice(0, 5),
      "#14=IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('D'),$);",
      "#15=IFCPROPERTYSET('1DDDDDDDDDDDDDDDDDD00D',$,'Other',$,(#14));",
      "#20=IFCRELDEFINESBYPROPERTIES('1EEEEEEEEEEEEEEEEEEE20',$,$,$,(#1,#2),IFCPROPERTYSETDEFINITIONSET((#11,#15)));",
      ...RECORDS.slice(5, 7),
      "#40=IFCRELDEFINESBYPROPERTIES('1EEEEEEEEEEEEEEEEEEE40',$,$,$,(#1,#2),#13);",
    ]));
    first.view.deletePropertySet(1, 'Same', { globalId: '1DDDDDDDDDDDDDDDDDD00B' });
    const once = save(first);
    const order = ids(once);
    const added = order.find(id => id > 40);
    expect(added, 'the split adds a relation').toBeDefined();
    expect(order.indexOf(added!)).toBe(order.indexOf(20) + 1);
    const reopened = await open(once);
    expect(sets(reopened, 1)).toEqual(['Other=D', 'Same=C']);

    const twice = save(reopened);
    expect(ids(twice)).toEqual(order);
    expect(sets(await open(twice), 1)).toEqual(['Other=D', 'Same=C']);
    expect(sets(await open(subset(once, 1, 2)), 1)).toEqual(['Other=D', 'Same=C']);
  });

  it('writes the session\'s own records after the source, and leaves out the deleted ones', async () => {
    const opened = await open(file(RECORDS));
    const editor = new StoreEditor(opened.store, opened.view);
    const created = editor.addEntity('IfcWall', ['1AAAAAAAAAAAAAAAAAAAA3', null, 'Three', null, null, null, null, null, null]).expressId;
    editor.removeEntity(2);
    expect(ids(save(opened))).toEqual([...FILE_ORDER.filter(id => id !== 2), created]);
  });

  it('writes property records held in the deferred index at their place in the file', async () => {
    const opened = await open(file(RECORDS), true);
    expect(opened.store.deferredEntityIndex?.has(10)).toBe(true);
    expect(ids(save(opened))).toEqual(FILE_ORDER);
  });

  it('writes a repeated record number once, where its last record is', async () => {
    const repeated = (value: string) => `#12=IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('${value}'),$);`;
    // The first #12 stands before #1, the last one after #20.
    const opened = await open(file([repeated('old'), ...RECORDS.filter(line => !line.startsWith('#12=')), repeated('C')]));
    const { text, warnings } = run(opened);
    expect(ids(text)).toEqual([1, 2, 5, 10, 11, 13, 40, 20, 12]);
    expect(text).toContain(repeated('C'));
    expect(warnings.filter(w => w.startsWith('Entity #12 appears more than once'))).toHaveLength(1);
  });

  describe('a record number shared by a wall and a property value in the deferred index', () => {
    const wall = (id: number, name = 'W') => `#${id}=IFCWALL('1AAAAAAAAAAAAAAAAAAA${id}',$,'${name}',$,$,$,$,$,$);`;
    const value = (id: number, text = 'x') => `#${id}=IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('${text}'),$);`;
    const project = RECORDS[2];
    const lines = (text: string) => text.match(/^#\d+=.*$/gm)?.filter(line => line !== project);
    const dropped = (warnings: string[]) => warnings.filter(w => w.includes('appears more than once')).map(w => /#(\d+)/.exec(w)![1]);

    it.each<[string, string[], string[], string[]]>([
      ['the value last', [wall(10), wall(11), value(10)], [wall(11), value(10)], ['10']],
      ['the wall last', [value(10), wall(10), wall(11)], [wall(10), wall(11)], ['10']],
      ['other values before and after it', [value(12), wall(10), wall(11), value(10), value(13)], [value(12), wall(11), value(10), value(13)], ['10']],
      ['three records of the number', [value(10, 'a'), wall(10), wall(11), value(10, 'b')], [wall(11), value(10, 'b')], ['10', '10']],
      ['a wall between two values', [value(10, 'a'), wall(11), value(10, 'b'), wall(10)], [wall(11), wall(10)], ['10', '10']],
    ])('is written once, %s', async (_case, records, expected, warned) => {
      const valueWins = expected.some(line => line.startsWith('#10=IFCPROPERTYSINGLEVALUE('));
      for (const deferred of [true, false]) {
        const opened = await open(file([project, ...records]), deferred);
        const inDeferred = deferred && valueWins;
        expect(opened.store.entityIndex.byId.has(10)).toBe(!inDeferred);
        expect(opened.store.deferredEntityIndex?.has(10) ?? false).toBe(inDeferred);
        const { text, warnings } = run(opened);
        expect(lines(text)).toEqual(expected);
        expect(dropped(warnings)).toEqual(warned);
      }
    });

    it('is written once after the record between them was deleted', async () => {
      const opened = await open(file([project, wall(10), wall(11), value(10)]), true);
      new StoreEditor(opened.store, opened.view).removeEntity(11);
      const { text, warnings } = run(opened);
      expect(lines(text)).toEqual([value(10)]);
      expect(dropped(warnings)).toEqual(['10']);
    });

    it('is neither written nor reported once it is deleted', async () => {
      const opened = await open(file([project, wall(10), wall(11), value(10)]), true);
      new StoreEditor(opened.store, opened.view).removeEntity(10);
      const { text, warnings } = run(opened);
      expect(lines(text)).toEqual([wall(11)]);
      expect(dropped(warnings)).toEqual([]);
    });
  });
});

describe('#14624 serializeSubset', () => {
  it('keeps the order of the file and of same-named sets', async () => {
    const text = subset(file(RECORDS), 1);
    expect(ids(text)).toEqual(FILE_ORDER.filter(id => id !== 2));
    expect(sets(await open(text), 1)).toEqual(['Same=B', 'Same=C']);
  });

  it('writes a repeated record number once, where its last record is', () => {
    const old = "#12=IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('old'),$);";
    const text = subset(file([old, ...RECORDS]), 1);
    expect(ids(text)).toEqual(FILE_ORDER.filter(id => id !== 2));
    expect(text).not.toContain("'old'");
  });
});
