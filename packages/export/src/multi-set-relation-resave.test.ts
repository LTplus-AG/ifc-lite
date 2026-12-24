/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14588: a relation split on export adds one with a high record number right
 * beside the original. The sets of an element must keep their order when that
 * file is saved again or cut down to a subset: between two sets of one name the
 * order decides which one the next edit by name reaches.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser, extractPropertiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { StepExporter } from './step-exporter.js';
import { buildSubset, parseStep, serializeSubset } from './step-subset.js';

type Schema = 'IFC2X3' | 'IFC4';

/** A set `#id` holding one property `N` = `value` (`#id-1`). */
const set = (id: number, name: string, value: string): string =>
  `#${id - 1}=IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('${value}'),$);\n#${id}=IFCPROPERTYSET('1DDDDDDDDDDDDDDDDDD${value.padStart(3, '0')}',#9,'${name}',$,(#${id - 1}));\n`;

/** The relation `#20` names sets A and B, the later `#40` set C, which is called `Same` like B. */
const source = (schema: Schema, defs: string): string => {
  const wallEnd = schema === 'IFC4' ? ',$' : '';
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('t.ifc','2026-12-23T00:00:00',(''),(''),'t','t','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
#1=IFCWALL('1AAAAAAAAAAAAAAAAAAAA1',#9,'One',$,$,$,$,$${wallEnd});
#2=IFCWALL('1AAAAAAAAAAAAAAAAAAAA2',#9,'Two',$,$,$,$,$${wallEnd});
#6=IFCPERSON($,'p',$,$,$,$,$,$);
#7=IFCORGANIZATION($,'o',$,$,$);
#8=IFCPERSONANDORGANIZATION(#6,#7,$);
#9=IFCOWNERHISTORY(#8,#10,$,.ADDED.,$,$,$,0);
#10=IFCAPPLICATION(#7,'1','a','a');
${set(12, 'Pset_A', 'A')}${set(14, 'Same', 'B')}#20=IFCRELDEFINESBYPROPERTIES('1EEEEEEEEEEEEEEEEEEE20',#9,$,$,(#1,#2),${defs});
${set(31, 'Same', 'C')}#40=IFCRELDEFINESBYPROPERTIES('1EEEEEEEEEEEEEEEEEEE40',#9,$,$,(#1,#2),#31);
ENDSEC;
END-ISO-10303-21;
`;
};
const TYPED = 'IFCPROPERTYSETDEFINITIONSET((#12,#14))';
const BARE = '(#12,#14)';

async function open(text: string, deferPropertyAtomIndex = false) {
  const store: IfcDataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true, deferPropertyAtomIndex });
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor((id, live = view, owner = id) => extractPropertiesOnDemand(store, id, live, owner));
  return { store, view };
}
type Session = Awaited<ReturnType<typeof open>>;

/** The sets of an element IN ORDER, as `name=value`. */
const sets = ({ view }: Session, id: number): string[] =>
  view.getForEntity(id).map(pset => `${pset.name}=${pset.properties.map(p => String(p.value)).join('+')}`);

const save = ({ store, view }: Session, schema: Schema): string =>
  new TextDecoder().decode(new StepExporter(store, view).export({ schema, applyMutations: true }).content);

/** The sets of `id` in `text`, before and after an edit of `Same` by name. */
async function beforeAndAfterEdit(text: string, id: number) {
  const file = await open(text);
  const before = sets(file, id);
  file.view.setProperty(id, 'Same', 'N', 'next');
  return { before, after: sets(file, id) };
}

/** The ways a saved file is written once more without an edit. */
const AGAIN: Record<string, (text: string, schema: Schema) => Promise<string>> = {
  'an ordinary save': async (text, schema) => save(await open(text), schema),
  'two ordinary saves': async (text, schema) => save(await open(save(await open(text), schema)), schema),
  'the subset export': async text => {
    const parsed = parseStep(text);
    return serializeSubset(buildSubset(new Set([1, 2]), parsed), parsed);
  },
};

const ALL = ['Pset_A=A', 'Same=B', 'Same=C'];

describe.each(Object.entries(AGAIN))('#14588 the sets keep their order after a split and %s', (_name, again) => {
  it.each([
    ['IFC4 typed list converted to IFC2X3', 'IFC4', TYPED],
    ['IFC4 bare list converted to IFC2X3', 'IFC4', BARE],
    ['IFC2X3 relation edited in the session', 'IFC2X3', BARE],
  ] as const)('untouched elements, %s', async (_case, schema, defs) => {
    const s = await open(source(schema, defs));
    if (schema === 'IFC2X3') new StoreEditor(s.store, s.view).setPositionalAttribute(20, 2, 'renamed');
    const first = save(s, 'IFC2X3');
    const second = await again(first, 'IFC2X3');
    for (const id of [1, 2]) {
      const expected = await beforeAndAfterEdit(first, id);
      expect(expected.before, `first save, wall #${id}`).toEqual(ALL);
      expect(await beforeAndAfterEdit(second, id), `second save, wall #${id}`).toEqual(expected);
    }
  });

  it('the element edited before the first save, IFC4', async () => {
    const s = await open(source('IFC4', TYPED));
    s.view.setProperty(1, 'Pset_A', 'N', 'x');
    const first = save(s, 'IFC4');
    const second = await again(first, 'IFC4');
    for (const id of [1, 2]) expect(await beforeAndAfterEdit(second, id), `wall #${id}`).toEqual(await beforeAndAfterEdit(first, id));
  });
});

it('#14588 a repeated record number keeps the place of its last record', async () => {
  // Read with #20 last: B, then C. The subset must not move C to where #20 first stood.
  const later = "#20=IFCRELDEFINESBYPROPERTIES('1EEEEEEEEEEEEEEEEEEE20',#9,$,$,(#1,#2),#31);\n";
  const text = source('IFC4', '#31')
    .replace(/#40=.*\n/, `#15=IFCRELDEFINESBYPROPERTIES('1EEEEEEEEEEEEEEEEEEE15',#9,$,$,(#1,#2),#14);\n${later}`);
  const expected = await beforeAndAfterEdit(text, 1);
  expect(expected.before).toEqual(['Same=B', 'Same=C']);
  for (const [name, again] of Object.entries(AGAIN)) {
    expect(await beforeAndAfterEdit(await again(text, 'IFC4'), 1), name).toEqual(expected);
  }
});

/** The numbers from 10 up with their types, in the order the records are written. */
const written = (text: string): string[] =>
  [...text.matchAll(/^#(\d+)=IFC(\w+)/gm)].filter(([, id]) => Number(id) >= 10).map(([, id, type]) => `${id} ${type}`);

describe('#14588 only records that are written as property relations take part in the order', () => {
  const rel = (id: number) => `#${id}=IFCRELDEFINESBYPROPERTIES('1EEEEEEEEEEEEEEEEEEE${id}',$,$,$,(#1),#3);\n`;
  const wall = (id: number) => `#${id}=IFCWALL('1AAAAAAAAAAAAAAAAAAA${id}',$,$,$,$,$,$,$,$);\n`;
  const file = (records: string) => source('IFC4', '#14').replace(/DATA;\n[^]*?ENDSEC;/, `DATA;
${wall(1)}#2=IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('A'),$);
#3=IFCPROPERTYSET('1DDDDDDDDDDDDDDDDDDD03',$,'Pset_A',$,(#2));
${records}ENDSEC;`);
  const cut = (text: string) => {
    const parsed = parseStep(text);
    return written(serializeSubset(buildSubset(new Set([1, 10, 20, 30]), parsed), parsed));
  };

  it('leaves a repeated number alone whose last record is a wall', async () => {
    const text = file(rel(10) + rel(30) + wall(20) + wall(10));
    const { store, view } = await open(text);
    // The parser still lists #10 as a relation, which is what misled the save.
    expect(store.entityIndex.byType.get('IFCRELDEFINESBYPROPERTIES')).toContain(10);
    const expected = ['10 WALL', '20 WALL', '30 RELDEFINESBYPROPERTIES'];
    expect(written(save({ store, view }, 'IFC4')), 'save').toEqual(expected);
    expect(cut(text), 'subset').toEqual(expected);
  });

  it('leaves such a number alone among relations that do change places', async () => {
    const text = file(rel(10) + rel(40) + rel(30) + wall(20) + wall(10));
    const expected = ['10 WALL', '20 WALL', '40 RELDEFINESBYPROPERTIES', '30 RELDEFINESBYPROPERTIES'];
    expect(written(save(await open(text), 'IFC4')), 'save').toEqual(expected);
    const parsed = parseStep(text);
    expect(written(serializeSubset({ keep: new Set(parsed.instances.keys()), rewritten: new Map() }, parsed)), 'subset').toEqual(expected);
  });

  it.each([
    // The parser keeps property values in an index of their own here, so #10 comes up in both.
    ['the last number of all', 10, ['10 RELDEFINESBYPROPERTIES', '30 RELDEFINESBYPROPERTIES', '20 RELDEFINESBYPROPERTIES', '10 PROPERTYSINGLEVALUE']],
    // #30 ends one index and starts the other, which drops the relation of that number.
    ['the relation written right before it', 30, ['10 RELDEFINESBYPROPERTIES', '20 RELDEFINESBYPROPERTIES', '30 PROPERTYSINGLEVALUE']],
  ] as const)('saves a file that repeats a relation number for a property value, %s', async (_case, id, expected) => {
    const value = `#${id}=IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('x'),$);\n`;
    // Without the property value #2, so that #30 can be the first of its index.
    const text = file(rel(10) + rel(30) + rel(20) + value).replace(/#2=.*\n/, '').replace('(#2)', `(#${id})`);
    expect(written(save(await open(text, true), 'IFC4'))).toEqual(expected);
  });

  it('goes by the type a record was given in the session', async () => {
    // File order 40, 30, 20. #30 is no property relation any more, so only 40 and 20 change places.
    const s = await open(file(rel(40) + rel(30) + rel(20)));
    s.view.setEntityType(30, 'IfcRelAssociates');
    expect(written(save(s, 'IFC4'))).toEqual(['40 RELDEFINESBYPROPERTIES', '30 RELASSOCIATES', '20 RELDEFINESBYPROPERTIES']);
  });
});
