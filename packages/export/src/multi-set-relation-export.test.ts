/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14583: one `IfcRelDefinesByProperties` can name several sets, typed
 * (`IFCPROPERTYSETDEFINITIONSET((#a,#b))`) or as a bare list. After any edit the
 * saved file holds, for every element of the relation, exactly the sets the
 * session shows, and names no record it does not write.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser, extractPropertiesOnDemand, extractQuantitiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { QuantityType } from '@ifc-lite/data';
import { MutablePropertyView, StoreEditor, recordCompoundMutation, undoRecordedMutationOperations } from '@ifc-lite/mutations';
import { StepExporter } from './step-exporter.js';
import type { StepExportOptions } from './step-export-types.js';

const WALLS = [1, 2, 3];
const SPELLINGS = {
  typed: (ids: string) => `IFCPROPERTYSETDEFINITIONSET((${ids}))`,
  bare: (ids: string) => `(${ids})`,
} as const;
type Spelling = keyof typeof SPELLINGS;

const source = (spelling: Spelling, { related = '#1,#2', extra = '', sets = '#12,#22,#32' } = {}): string => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');
FILE_NAME('t.ifc','2026-12-22T00:00:00',(''),(''),'t','t','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCWALL('1AAAAAAAAAAAAAAAAAAAA1',$,'One',$,$,$,$,$,$);
#2=IFCWALL('1AAAAAAAAAAAAAAAAAAAA2',$,'Two',$,$,$,$,$,$);
#3=IFCWALL('1AAAAAAAAAAAAAAAAAAAA3',$,'Three',$,$,$,$,$,$);
#4=IFCPROJECT('1CCCCCCCCCCCCCCCCCCCCC',$,'P',$,$,$,$,$,#5);
#5=IFCUNITASSIGNMENT((#6));
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#10=IFCPROPERTYSINGLEVALUE('Fire',$,IFCLABEL('EI60'),$);
#11=IFCPROPERTYSINGLEVALUE('Keep',$,IFCLABEL('kept'),$);
#12=IFCPROPERTYSET('1DDDDDDDDDDDDDDDDDDD12',$,'Pset_A',$,(#10,#11));
#20=IFCPROPERTYSINGLEVALUE('Other',$,IFCLABEL('o'),$);
#22=IFCPROPERTYSET('1DDDDDDDDDDDDDDDDDDD22',$,'Pset_B',$,(#20));
#30=IFCQUANTITYLENGTH('Length',$,$,5.,$);
#31=IFCQUANTITYLENGTH('Height',$,$,3.,$);
#32=IFCELEMENTQUANTITY('1DDDDDDDDDDDDDDDDDDD32',$,'Qto_C',$,$,(#30,#31));
#40=IFCRELDEFINESBYPROPERTIES('1EEEEEEEEEEEEEEEEEEE40',$,'defs',$,(${related}),${SPELLINGS[spelling](sets)});
${extra}ENDSEC;
END-ISO-10303-21;
`;

async function open(text: string) {
  const store: IfcDataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor((id, live = view, owner = id) => extractPropertiesOnDemand(store, id, live, owner));
  view.setQuantityExtractor((id, live) => extractQuantitiesOnDemand(store, id, live));
  return { store, view };
}
type Session = Awaited<ReturnType<typeof open>>;

/** Every set of an element with its values, in a fixed order; two of one name both show. */
const sets = ({ view }: Session, id: number): string[] => [
  ...view.getForEntity(id).map(set => `${set.name}{${set.properties.map(p => `${p.name}=${String(p.value)}`).join()}}`),
  ...view.getQuantitiesForEntity(id).map(set => `${set.name}{${set.quantities.map(q => `${q.name}=${q.value}`).join()}}`),
].sort();

const BASE = ['Pset_A{Fire=EI60,Keep=kept}', 'Pset_B{Other=o}', 'Qto_C{Length=5,Height=3}'];

function save({ store, view }: Session, options: Partial<StepExportOptions> = {}): string {
  return new TextDecoder().decode(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true, ...options }).content);
}

function records(text: string): Map<number, string> {
  return new Map([...text.matchAll(/^#(\d+)=(.*);$/gm)].map(m => [Number(m[1]), m[2]]));
}

function expectWhole(text: string): void {
  const recs = records(text);
  const named = [...recs.values()].flatMap(body => [...body.replace(/'(?:[^']|'')*'/g, '').matchAll(/#(\d+)/g)].map(m => Number(m[1])));
  expect(named.filter(id => !recs.has(id)), 'references to records that are not in the file').toEqual([]);
  const guids = [...recs.values()].flatMap(body => /^IFC\w+\('([\w$]{22})'/.exec(body)?.[1] ?? []);
  expect(new Set(guids).size, 'GlobalIds are unique').toBe(guids.length);
}

/** Save, reopen, and hold the file to the session for every wall that still exists. */
async function expectSaved(session: Session, options: Partial<StepExportOptions> = {}, walls = WALLS): Promise<string> {
  const text = save(session, options);
  expectWhole(text);
  const file = await open(text);
  for (const id of walls) expect(sets(file, id), `wall #${id}`).toEqual(sets(session, id));
  return text;
}

describe.each(['typed', 'bare'] as const)('#14583 a relation naming several sets (%s)', spelling => {
  it('an edited property replaces its set on that element only', async () => {
    const s = await open(source(spelling));
    s.view.setProperty(1, 'Pset_A', 'Fire', 'EI90');
    await expectSaved(s);
    expect(sets(s, 1)).toEqual(['Pset_A{Fire=EI90,Keep=kept}', 'Pset_B{Other=o}', 'Qto_C{Length=5,Height=3}']);
    expect(sets(s, 2)).toEqual(BASE);
  });

  it('a deleted property is gone from the file', async () => {
    const s = await open(source(spelling));
    s.view.deleteProperty(1, 'Pset_A', 'Fire');
    await expectSaved(s);
    expect(sets(s, 1)[0]).toBe('Pset_A{Keep=kept}');
  });

  it.each(['Pset_A', 'Pset_B'])('a deleted set (%s) is gone from that element only', async name => {
    const s = await open(source(spelling));
    s.view.deletePropertySet(1, name);
    await expectSaved(s);
    expect(sets(s, 1)).toHaveLength(2);
    expect(sets(s, 2)).toEqual(BASE);
  });

  it('a set detached by its GlobalId leaves that element only', async () => {
    const s = await open(source(spelling));
    s.view.deletePropertySet(1, 'Pset_B', { globalId: '1DDDDDDDDDDDDDDDDDDD22' });
    await expectSaved(s);
    expect(sets(s, 1)).toEqual([BASE[0], BASE[2]]);
  });

  it('an edited and a deleted quantity reach the file', async () => {
    const s = await open(source(spelling));
    s.view.setQuantity(1, 'Qto_C', 'Length', 7, QuantityType.Length);
    s.view.deleteQuantitySet(2, 'Qto_C');
    await expectSaved(s);
    expect(sets(s, 1)[2]).toBe('Qto_C{Length=7,Height=3}');
    expect(sets(s, 2)).toEqual(BASE.slice(0, 2));
  });

  it('the untouched element stays on the relation with all its sets, the edited one leaves', async () => {
    const s = await open(source(spelling));
    s.view.setProperty(1, 'Pset_A', 'Fire', 'EI90');
    const text = await expectSaved(s);
    const relations = [...records(text).values()].filter(body => body.startsWith('IFCRELDEFINESBYPROPERTIES') && /#(12|22|32)\b/.test(body));
    // The relation keeps its GlobalId and every set; its Name goes with the new one.
    expect(relations.map(body => body.replace(/\('[^']*'/, "('G'"))).toEqual([
      `IFCRELDEFINESBYPROPERTIES('G',$,'defs',$,(#2),${SPELLINGS.typed('#12,#22,#32')})`,
      `IFCRELDEFINESBYPROPERTIES('G',$,'defs',$,(#1),${SPELLINGS.typed('#22,#32')})`,
    ]);
    expect(relations[0]).toContain('1EEEEEEEEEEEEEEEEEEE40');
  });

  it('different sets edited on different elements', async () => {
    const s = await open(source(spelling, { related: '#1,#2,#3' }));
    s.view.setProperty(1, 'Pset_A', 'Fire', 'EI90');
    s.view.setProperty(2, 'Pset_B', 'Other', 'x');
    s.view.deletePropertySet(3, 'Pset_A');
    await expectSaved(s);
  });

  it('every set edited on every element leaves nothing of the old ones', async () => {
    const s = await open(source(spelling, { sets: '#12,#22' }));
    for (const id of [1, 2]) {
      s.view.setProperty(id, 'Pset_A', 'Fire', `EI${id}`);
      s.view.setProperty(id, 'Pset_B', 'Other', `o${id}`);
    }
    const recs = records(await expectSaved(s));
    for (const id of [12, 22, 40]) expect(recs.has(id), `#${id}`).toBe(false);
  });

  it('a lone element keeps the relation for the sets it did not edit', async () => {
    const s = await open(source(spelling, { related: '#1' }));
    s.view.setProperty(1, 'Pset_A', 'Fire', 'EI90');
    const recs = records(await expectSaved(s));
    expect(recs.has(12)).toBe(false);
    expect(recs.get(40)).toBe(`IFCRELDEFINESBYPROPERTIES('1EEEEEEEEEEEEEEEEEEE40',$,'defs',$,(#1),${SPELLINGS.typed('#22,#32')})`);
  });

  it('a second relation to the same set: the other owner keeps it', async () => {
    const s = await open(source(spelling, { extra: "#41=IFCRELDEFINESBYPROPERTIES('1EEEEEEEEEEEEEEEEEEE41',$,$,$,(#3),#12);\n" }));
    s.view.setProperty(3, 'Pset_A', 'Fire', 'EI90');
    await expectSaved(s);
    expect(sets(s, 1)).toEqual(BASE);
  });

  it('one element deleted, the other edited', async () => {
    const s = await open(source(spelling, { related: '#1,#2,#3' }));
    s.view.deleteEntity(2);
    s.view.setProperty(1, 'Pset_A', 'Fire', 'EI90');
    await expectSaved(s, {}, [1, 3]);
    expect(sets(s, 3)).toEqual(BASE);
  });

  it('the edited element deleted afterwards', async () => {
    const s = await open(source(spelling));
    s.view.setProperty(1, 'Pset_A', 'Fire', 'EI90');
    s.view.deleteEntity(1);
    await expectSaved(s, {}, [2]);
    expect(sets(s, 2)).toEqual(BASE);
  });

  it('a set record deleted from the model leaves the relation', async () => {
    const s = await open(source(spelling));
    s.view.deleteEntity(12);
    const text = save(s);
    expectWhole(text);
    const file = await open(text);
    for (const id of [1, 2]) expect(sets(file, id)).toEqual(BASE.slice(1));
  });

  it('a hidden element leaves the visible one with all its sets', async () => {
    const s = await open(source(spelling));
    s.view.setProperty(1, 'Pset_A', 'Fire', 'EI90');
    await expectSaved(s, { visibleOnly: true, hiddenEntityIds: new Set([1]) }, [2]);
    await expectSaved(s, { visibleOnly: true, hiddenEntityIds: new Set([2]) }, [1]);
  });

  it('a relation retargeted or created in the session', async () => {
    const s = await open(source(spelling, { extra: "#41=IFCRELDEFINESBYPROPERTIES('1EEEEEEEEEEEEEEEEEEE41',$,$,$,(#3),#22);\n" }));
    const editor = new StoreEditor(s.store, s.view);
    editor.setPositionalAttribute(41, 5, ['#12', '#22']);
    s.view.setProperty(3, 'Pset_B', 'Other', 'x');
    s.view.setProperty(1, 'Pset_A', 'Fire', 'EI90');
    await expectSaved(s);
    expect(sets(s, 3)).toEqual([BASE[0], 'Pset_B{Other=x}']);
  });

  it('undo restores the file as it was', async () => {
    const s = await open(source(spelling));
    const before = records(save(s));
    recordCompoundMutation(s.view, draft => { draft.setProperty(1, 'Pset_A', 'Fire', 'EI90'); draft.deletePropertySet(2, 'Pset_B'); });
    await expectSaved(s);
    expect(sets(s, 1)).not.toEqual(BASE);
    undoRecordedMutationOperations(s.view, 1, () => { throw new Error('The edit must undo as one step'); });
    expect(records(save(s))).toEqual(before);
    expect(sets(s, 1)).toEqual(BASE);
  });

  it('a delta still writes only the replacement', async () => {
    const s = await open(source(spelling));
    s.view.setProperty(1, 'Pset_A', 'Fire', 'EI90');
    const relations = [...records(save(s, { deltaOnly: true })).values()].filter(body => body.startsWith('IFCRELDEFINESBYPROPERTIES'));
    expect(relations).toHaveLength(1);
    expect(relations[0]).toMatch(/,\(#1\),#\d+\)$/);
  });
});

it('#14583 two sets of one name keep their order when one is detached from the other element', async () => {
  const twins = source('typed').replace("'Pset_B'", "'Pset_A'").replace("'Other'", "'Fire'");
  const s = await open(twins);
  s.view.deletePropertySet(1, 'Pset_A', { globalId: '1DDDDDDDDDDDDDDDDDDD12' });
  const file = await open(await expectSaved(s));
  expect(file.view.getForEntity(2).map(set => set.globalId)).toEqual(['1DDDDDDDDDDDDDDDDDDD12', '1DDDDDDDDDDDDDDDDDDD22']);
});

it('#14583 a comment before the single set does not hide the relation', async () => {
  const s = await open(source('typed').replace('IFCPROPERTYSETDEFINITIONSET((#12,#22,#32))', '/* set */ #12 /* end */'));
  s.view.setProperty(1, 'Pset_A', 'Fire', 'EI90');
  await expectSaved(s);
  expect(sets(s, 2)).toEqual([BASE[0]]);
});

describe('#14588 the spelling of a relation naming several sets', () => {
  const relation = (text: string, id: number) => records(text).get(id);
  const propertyRelations = (text: string) => [...records(text).values()].filter(body => body.startsWith('IFCRELDEFINESBYPROPERTIES'));
  const spare = "#41=IFCRELDEFINESBYPROPERTIES('1EEEEEEEEEEEEEEEEEEE41',$,$,$,(#3),(#12,#22));\n";

  it.each(['IFC4', 'IFC4X3'] as const)('a relation created in the session is typed in %s', async schema => {
    const s = await open(source('bare', { extra: spare }));
    const { expressId } = new StoreEditor(s.store, s.view).addEntity('IfcRelDefinesByProperties',
      ['1EEEEEEEEEEEEEEEEEEE42', null, null, null, ['#3'], ['#12', '#32']]);
    const text = save(s, { schema });
    expectWhole(text);
    expect(new Set(sets(await open(text), 3))).toEqual(new Set(BASE));
    expect(relation(text, expressId)).toBe("IFCRELDEFINESBYPROPERTIES('1EEEEEEEEEEEEEEEEEEE42',$,$,$,(#3),IFCPROPERTYSETDEFINITIONSET((#12,#32)))");
    if (schema === 'IFC4') expect(relation(text, 41), 'a relation nobody edited stays as the file has it').toBe(records(spare).get(41));
  });

  it.each(['typed', 'bare'] as const)('a relation that gains an element is typed (%s)', async spelling => {
    const s = await open(source(spelling));
    new StoreEditor(s.store, s.view).setPositionalAttribute(40, 4, ['#1', '#2', '#3']);
    const text = save(s);
    expectWhole(text);
    const file = await open(text);
    for (const id of WALLS) expect(sets(file, id)).toEqual(BASE);
    expect(relation(text, 40)).toBe(`IFCRELDEFINESBYPROPERTIES('1EEEEEEEEEEEEEEEEEEE40',$,'defs',$,(#1,#2,#3),${SPELLINGS.typed('#12,#22,#32')})`);
  });

  it.each(['typed', 'bare'] as const)('IFC2X3 gets one relation per set (%s)', async spelling => {
    const s = await open(source(spelling, { extra: spare }));
    const untouched = save(s, { schema: 'IFC2X3' });
    const { expressId } = new StoreEditor(s.store, s.view).addEntity('IfcRelDefinesByProperties',
      ['1EEEEEEEEEEEEEEEEEEE42', null, null, null, ['#3'], ['#12', '#32']]);
    s.view.setProperty(1, 'Pset_A', 'Fire', 'EI90');
    const edited = save(s, { schema: 'IFC2X3' });
    for (const text of [untouched, edited]) {
      expectWhole(text);
      for (const body of propertyRelations(text)) expect(body).toMatch(/,\((?:#\d+,?)+\),#\d+\)$/);
    }
    const file = await open(untouched), after = await open(edited);
    for (const id of [1, 2]) expect(sets(file, id)).toEqual(BASE);
    expect(sets(file, 3)).toEqual(BASE.slice(0, 2));
    expect(sets(after, 1)).toEqual(['Pset_A{Fire=EI90,Keep=kept}', BASE[1], BASE[2]]);
    expect(sets(after, 2)).toEqual(BASE);
    expect(new Set(sets(after, 3))).toEqual(new Set(BASE));
    expect(relation(edited, expressId)).toContain('1EEEEEEEEEEEEEEEEEEE42');
  });

  it('a delta to IFC2X3 splits the relation the session created and leaves the others out', async () => {
    const s = await open(source('typed'));
    new StoreEditor(s.store, s.view).addEntity('IfcRelDefinesByProperties', ['1EEEEEEEEEEEEEEEEEEE42', null, null, null, ['#3'], ['#12', '#22']]);
    const bodies = propertyRelations(save(s, { schema: 'IFC2X3', deltaOnly: true }));
    expect(bodies.map(body => body.slice(body.lastIndexOf('(#3)'))).sort()).toEqual(['(#3),#12)', '(#3),#22)']);
  });

  describe.each(['typed', 'bare'] as const)('a list that comes down to one set, opened %s', spelling => {
    describe.each(['#12', '#12,#12'])('(%s)', members => {
      it.each(['untouched', 'edited'] as const)('IFC2X3 writes a plain reference (%s)', async edit => {
        const s = await open(source(spelling, { sets: members }));
        if (edit === 'edited') s.view.setProperty(1, 'Pset_A', 'Fire', 'EI90');
        const text = save(s, { schema: 'IFC2X3' });
        expectWhole(text);
        expect(relation(text, 40)).toMatch(edit === 'edited' ? /,\(#2\),#12\)$/ : /,\(#1,#2\),#12\)$/);
        const file = await open(text);
        expect(sets(file, 1)).toEqual([edit === 'edited' ? 'Pset_A{Fire=EI90,Keep=kept}' : BASE[0]]);
        expect(sets(file, 2)).toEqual([BASE[0]]);
      });
    });

    it.each(['IFC4', 'IFC4X3'] as const)('an edited relation names each set once in %s', async schema => {
      for (const [members, written] of [['#12,#12', '#12'], ['#12,#22,#12', SPELLINGS.typed('#12,#22')]]) {
        const s = await open(source(spelling, { sets: members }));
        new StoreEditor(s.store, s.view).setPositionalAttribute(40, 2, 'renamed');
        expect(relation(save(s, { schema }), 40)).toBe(`IFCRELDEFINESBYPROPERTIES('1EEEEEEEEEEEEEEEEEEE40',$,'renamed',$,(#1,#2),${written})`);
      }
    });
  });

  it('a relation created with a repeated set names it once', async () => {
    const s = await open(source('typed'));
    const { expressId } = new StoreEditor(s.store, s.view).addEntity('IfcRelDefinesByProperties',
      ['1EEEEEEEEEEEEEEEEEEE42', null, null, null, ['#3'], ['#12', '#22', '#12']]);
    expect(relation(save(s), expressId)).toContain(`(#3),${SPELLINGS.typed('#12,#22')})`);
    // #40 keeps #12, so this one takes #22, for the elements of both (#14635).
    expect(relation(save(s, { schema: 'IFC2X3' }), expressId)).toMatch(/\(#1,#2,#3\),#22\)$/);
  });

  it('a list with a member that is no reference is not relabelled', async () => {
    const s = await open(source('bare', { sets: "#12,'x'" }));
    new StoreEditor(s.store, s.view).setPositionalAttribute(40, 2, 'renamed');
    expect(relation(save(s), 40)).toMatch(/,\(#12,'x'\)\)$/);
  });
});
