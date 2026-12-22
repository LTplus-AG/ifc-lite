/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14583: an edit that takes an element off one set of an
 * `IfcRelDefinesByProperties` naming several must not reorder the sets of any
 * OTHER element. Between two sets of one name the order decides which one the
 * next edit by name reaches, so a reordered neighbour is edited wrongly later.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser, extractPropertiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { StepExporter } from './step-exporter.js';
import type { StepExportOptions } from './step-export-types.js';
import { buildSubset, parseStep, serializeSubset } from './step-subset.js';

const SPELLINGS = {
  typed: (ids: string) => `IFCPROPERTYSETDEFINITIONSET((${ids}))`,
  bare: (ids: string) => `(${ids})`,
} as const;

/** A set `#id` holding one property `N` = `value` (`#id-1`). */
const set = (id: number, name: string, value: string): string =>
  `#${id - 1}=IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('${value}'),$);\n#${id}=IFCPROPERTYSET('1DDDDDDDDDDDDDDDDDD${value.padStart(3, '0')}',$,'${name}',$,(#${id - 1}));\n`;
const guidOf = (value: string): string => `1DDDDDDDDDDDDDDDDDD${value.padStart(3, '0')}`;

/** The relation `#20` names sets A and B, the later `#40` set C, which is called `Same` like B. */
const source = (defs: string, related = '#1,#2', later = '#31', extra = ''): string => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');
FILE_NAME('t.ifc','2026-12-23T00:00:00',(''),(''),'t','t','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCWALL('1AAAAAAAAAAAAAAAAAAAA1',$,'One',$,$,$,$,$,$);
#2=IFCWALL('1AAAAAAAAAAAAAAAAAAAA2',$,'Two',$,$,$,$,$,$);
#3=IFCWALL('1AAAAAAAAAAAAAAAAAAAA3',$,'Three',$,$,$,$,$,$);
#4=IFCWALL('1AAAAAAAAAAAAAAAAAAAA4',$,'Four',$,$,$,$,$,$);
#5=IFCPROJECT('1CCCCCCCCCCCCCCCCCCCCC',$,'P',$,$,$,$,$,$);
#6=IFCPERSON($,'p',$,$,$,$,$,$);
#7=IFCORGANIZATION($,'o',$,$,$);
#8=IFCPERSONANDORGANIZATION(#6,#7,$);
#9=IFCOWNERHISTORY(#8,#50,$,.ADDED.,$,$,$,0);
#50=IFCAPPLICATION(#7,'1','a','a');
${set(11, 'Pset_A', 'A')}${set(13, 'Same', 'B')}#20=IFCRELDEFINESBYPROPERTIES('1EEEEEEEEEEEEEEEEEEE20',#9,'defs',$,(${related}),${defs});
${set(31, 'Same', 'C')}${set(33, 'Pset_D', 'D')}#40=IFCRELDEFINESBYPROPERTIES('1EEEEEEEEEEEEEEEEEEE40',$,$,$,(${related}),${later});
${extra}ENDSEC;
END-ISO-10303-21;
`;

async function open(text: string) {
  const store: IfcDataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor((id, live = view, owner = id) => extractPropertiesOnDemand(store, id, live, owner));
  return { store, view };
}
type Session = Awaited<ReturnType<typeof open>>;

/** The sets of an element IN ORDER, as `name=value`. */
const sets = ({ view }: Session, id: number): string[] =>
  view.getForEntity(id).map(pset => `${pset.name}=${pset.properties.map(p => String(p.value)).join('+')}`);

const save = ({ store, view }: Session, options: Partial<StepExportOptions> = {}): string =>
  new TextDecoder().decode(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true, ...options }).content);

interface Relation { id: number; guid: string; owner: string; related: number[]; sets: number[] }
const relations = (text: string): Relation[] =>
  [...text.matchAll(/^#(\d+)=IFCRELDEFINESBYPROPERTIES\('([^']*)',([^,]*),[^,]*,[^,]*,\(([^)]*)\),(.*)\);$/gm)].map(m => ({
    id: Number(m[1]), guid: m[2], owner: m[3],
    related: [...m[4].matchAll(/#(\d+)/g)].map(ref => Number(ref[1])),
    sets: [...m[5].matchAll(/#(\d+)/g)].map(ref => Number(ref[1])),
  }));

const ALL = ['Pset_A=A', 'Same=B', 'Same=C'];
const EDITS: Record<string, (view: MutablePropertyView, id: number) => void> = {
  'a property of the first set edited': (view, id) => { view.setProperty(id, 'Pset_A', 'N', 'x'); },
  'a property of the same-named sets edited': (view, id) => { view.setProperty(id, 'Same', 'N', 'x'); },
  'a property deleted': (view, id) => { view.deleteProperty(id, 'Pset_A', 'N'); },
  'the first set deleted by name': (view, id) => { view.deletePropertySet(id, 'Pset_A'); },
  'the first set detached': (view, id) => { view.deletePropertySet(id, 'Pset_A', { globalId: guidOf('A') }); },
  'the second set detached': (view, id) => { view.deletePropertySet(id, 'Same', { globalId: guidOf('B') }); },
  'the set of the later relation detached': (view, id) => { view.deletePropertySet(id, 'Same', { globalId: guidOf('C') }); },
};

/** `id` reads `expected` in the session and the file, and the next edit by name reaches the same set in both. */
async function expectUntouched(session: Session, file: Session, id: number, expected = ALL): Promise<void> {
  expect(sets(session, id), `session, wall #${id}`).toEqual(expected);
  expect(sets(file, id), `file, wall #${id}`).toEqual(expected);
  for (const { view } of [session, file]) view.setProperty(id, 'Same', 'N', 'next');
  expect(sets(file, id), `next edit, wall #${id}`).toEqual(sets(session, id));
}

describe.each(['typed', 'bare'] as const)('#14583 the sets of an untouched element (%s)', spelling => {
  const defs = SPELLINGS[spelling]('#11,#13');

  it.each(Object.entries(EDITS))('keep their order: %s', async (_name, edit) => {
    const s = await open(source(defs));
    edit(s.view, 1);
    const file = await open(save(s));
    const first = sets(file, 1);
    expect([...first].sort()).toEqual([...sets(s, 1)].sort());
    await expectUntouched(s, file, 2);
    // The file has a set two relations name: editing the other wall leaves the first one alone.
    // Compared as a set: a save writes records by number, so a relation with a high one moves back.
    const again = await open(save(file));
    expect(sets(again, 1).sort()).toEqual([...first].sort());
    expect([...sets(again, 2)].sort()).toEqual([...sets(file, 2)].sort());
  });

  it('keep their order in the subset export, which sorts records by number', async () => {
    const s = await open(source(defs));
    s.view.setProperty(1, 'Pset_A', 'N', 'x');
    const text = save(s);
    const added = relations(text).find(rel => rel.related.includes(1) && rel.sets.includes(13));
    expect(added!.id, 'the new relation has a higher number than the later one').toBeGreaterThan(40);
    const parsed = parseStep(text);
    const file = await open(serializeSubset(buildSubset(new Set([1, 2]), parsed), parsed));
    await expectUntouched(s, file, 2);
  });

  it('keep their order in a schema conversion', async () => {
    const s = await open(source(defs));
    s.view.setProperty(1, 'Pset_A', 'N', 'x');
    await expectUntouched(s, await open(save(s, { schema: 'IFC4X3' })), 2);
  });

  it('keep their order on several neighbours, before and after the edited one', async () => {
    const s = await open(source(defs, '#1,#2,#3,#4'));
    s.view.setProperty(2, 'Pset_A', 'N', 'x');
    const file = await open(save(s));
    for (const id of [1, 3, 4]) await expectUntouched(s, file, id);
  });

  it('keep their order when two relations are split', async () => {
    const s = await open(source(defs, '#1,#2,#3', SPELLINGS[spelling]('#31,#33')));
    s.view.setProperty(1, 'Pset_A', 'N', 'x');
    s.view.deletePropertySet(1, 'Pset_D');
    s.view.deletePropertySet(3, 'Same', { globalId: guidOf('B') });
    const text = save(s);
    const file = await open(text);
    await expectUntouched(s, file, 2, [...ALL, 'Pset_D=D']);
    expect(sets(file, 1).sort()).toEqual(['Pset_A=x', 'Same=B', 'Same=C']);
    expect(sets(file, 3)).toEqual(['Pset_A=A', 'Same=C', 'Pset_D=D']);
    expect(relations(text).find(rel => rel.id === 40)).toMatchObject({ related: [2, 3], sets: [31, 33] });
  });

  it('keep their order when the relation was retargeted in the session', async () => {
    const s = await open(source('#11'));
    new StoreEditor(s.store, s.view).setPositionalAttribute(20, 5, ['#11', '#13']);
    const before = sets(s, 2);
    s.view.setProperty(1, 'Pset_A', 'N', 'x');
    await expectUntouched(s, await open(save(s)), 2, before);
  });

  it('keep their order when the relation was created in the session', async () => {
    const s = await open(source('#33'));
    new StoreEditor(s.store, s.view).addEntity('IfcRelDefinesByProperties', ['1EEEEEEEEEEEEEEEEEEE60', null, null, null, ['#1', '#2'], ['#11', '#13']]);
    s.view.setProperty(1, 'Pset_A', 'N', 'x');
    const text = save(s);
    const created = relations(text).find(rel => rel.guid === '1EEEEEEEEEEEEEEEEEEE60');
    expect(created).toMatchObject({ related: [2], sets: [11, 13] });
    expect(relations(text).filter(rel => rel.related.includes(1) && rel.sets.includes(13))).toHaveLength(1);
    const file = await open(text);
    expect(sets(file, 2)).toEqual(['Pset_D=D', 'Same=C', 'Pset_A=A', 'Same=B']);
  });

  it('several edited elements each keep exactly their own untouched sets', async () => {
    const s = await open(source(defs, '#1,#2,#3,#4'));
    s.view.setProperty(1, 'Pset_A', 'N', 'x');
    s.view.setProperty(3, 'Pset_A', 'N', 'y');
    s.view.deletePropertySet(4, 'Same', { globalId: guidOf('B') });
    const text = save(s);
    // The same change on two elements needs one relation, not two.
    expect(relations(text).filter(rel => rel.sets.includes(11) || rel.sets.includes(13)).map(({ related, sets: ids }) => [related, ids]))
      .toEqual([[[2], [11, 13]], [[1, 3], [13]], [[4], [11]]]);
    const file = await open(text);
    for (const id of [1, 3, 4]) expect(sets(file, id).sort(), `wall #${id}`).toEqual(sets(s, id).sort());
    expect(sets(file, 4)).toEqual(['Pset_A=A', 'Same=C']);
    await expectUntouched(s, file, 2);
  });

  it('with every element edited, the relation keeps its record and serves the first one', async () => {
    const s = await open(source(defs));
    s.view.setProperty(1, 'Pset_A', 'N', 'x');
    s.view.deletePropertySet(2, 'Same', { globalId: guidOf('B') });
    const text = save(s);
    const own = relations(text).filter(rel => rel.sets.includes(11) || rel.sets.includes(13));
    expect(own.map(({ related, sets: ids }) => [related, ids])).toEqual([[[1], [13]], [[2], [11]]]);
    expect(own[0]).toMatchObject({ id: 20, guid: '1EEEEEEEEEEEEEEEEEEE20' });
    const file = await open(text);
    for (const id of [1, 2]) expect(sets(file, id).sort(), `wall #${id}`).toEqual(sets(s, id).sort());
  });

  it('a new relation has its own GlobalId, the same on every export, and the OwnerHistory of the original', async () => {
    const edited = async (text: string, id: number): Promise<string> => {
      const s = await open(text);
      s.view.setProperty(id, 'Pset_A', 'N', 'x');
      return save(s);
    };
    const added = (text: string) => relations(text).filter(rel => rel.sets.includes(13) && rel.id !== 20);
    const first = await edited(source(defs, '#1,#2,#3'), 1);
    expect(added(first)).toHaveLength(1);
    expect(added(first)[0].owner).toBe('#9');
    expect(added(await edited(source(defs, '#1,#2,#3'), 1))).toEqual(added(first));
    // Split again after reopening: every GlobalId of the file is still used once.
    const second = await edited(first, 2);
    expect(added(second)).toHaveLength(2);
    const guids = relations(second).map(rel => rel.guid);
    expect(new Set(guids).size).toBe(guids.length);
  });

  it('a delta leaves the relation out, as before', async () => {
    const s = await open(source(defs));
    s.view.setProperty(1, 'Pset_A', 'N', 'x');
    expect(relations(save(s, { deltaOnly: true }))).toHaveLength(1);
  });
});

it('#14583 no set is named by two relations in an IFC2X3 export', async () => {
  // IFC2X3 has no relation naming several sets, so each set gets one relation of its own (#14588).
  const s = await open(source(SPELLINGS.typed('#11,#13')));
  s.view.setProperty(1, 'Pset_A', 'N', 'x');
  const named = relations(save(s, { schema: 'IFC2X3' })).flatMap(rel => rel.sets);
  expect(new Set(named).size).toBe(named.length);
  expect(named).toEqual(expect.arrayContaining([11, 13, 31]));
});
