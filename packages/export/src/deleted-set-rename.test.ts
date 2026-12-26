/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15076: a deletion of a set is about the sets that have the name when it
 * happens. A later rename neither brings one back nor drags another one in.
 */

import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { IfcParser, extractPropertiesOnDemand, extractQuantitiesOnDemand, extractTypeEntityOwnQuantities, type IfcDataStore } from '@ifc-lite/parser';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { MutablePropertyView, restoreOverlay, snapshotOverlay, type Mutation } from '@ifc-lite/mutations';
import { StepExporter } from './step-exporter.js';

type Schema = 'IFC2X3' | 'IFC4' | 'IFC4X3';
const guid = (id: number): string => `1${'A'.repeat(18)}${String(id).padStart(3, '0')}`;

/** Wall #1 has `P` #11 {N, Keep}, `P2` #31 {N, M}, `Q` #15 {L, W} and `Q2` #34 {L, X}. */
const model = (schema: Schema): string => {
  const tag = schema === 'IFC2X3' ? '' : ',$';
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');
FILE_NAME('t.ifc','2026-12-24T00:00:00',(''),(''),'t','t','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
#1=IFCWALL('${guid(1)}',$,'W1',$,$,$,$,$${tag});
#6=IFCPROJECT('${guid(6)}',$,'P',$,$,$,$,$,$);
#9=IFCPROPERTYSINGLEVALUE('Keep',$,IFCLABEL('kept'),$);
#10=IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('a'),$);
#11=IFCPROPERTYSET('${guid(11)}',$,'P',$,(#10,#9));
#12=IFCRELDEFINESBYPROPERTIES('${guid(12)}',$,$,$,(#1),#11);
#13=IFCQUANTITYLENGTH('W',$,$,3.${tag});
#14=IFCQUANTITYLENGTH('L',$,$,5.${tag});
#15=IFCELEMENTQUANTITY('${guid(15)}',$,'Q',$,$,(#14,#13));
#16=IFCRELDEFINESBYPROPERTIES('${guid(16)}',$,$,$,(#1),#15);
#28=IFCPROPERTYSINGLEVALUE('M',$,IFCLABEL('m'),$);
#30=IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('b'),$);
#31=IFCPROPERTYSET('${guid(31)}',$,'P2',$,(#30,#28));
#32=IFCRELDEFINESBYPROPERTIES('${guid(32)}',$,$,$,(#1),#31);
#33=IFCQUANTITYLENGTH('X',$,$,9.${tag});
#36=IFCQUANTITYLENGTH('L',$,$,8.${tag});
#34=IFCELEMENTQUANTITY('${guid(34)}',$,'Q2',$,$,(#36,#33));
#35=IFCRELDEFINESBYPROPERTIES('${guid(35)}',$,$,$,(#1),#34);
#40=IFCWALL('${guid(40)}',$,'W2',$,$,$,$,$${tag});
#41=IFCRELDEFINESBYPROPERTIES('${guid(41)}',$,$,$,(#40),#11);
#42=IFCRELDEFINESBYPROPERTIES('${guid(42)}',$,$,$,(#40),#15);
#50=IFCWALLTYPE('${guid(50)}',$,'T',$,$,(#51,#52,#53,#54),$,$,$,.STANDARD.);
#51=IFCPROPERTYSET('${guid(51)}',$,'P',$,(#10));
#52=IFCPROPERTYSET('${guid(52)}',$,'P2',$,(#30));
#53=IFCELEMENTQUANTITY('${guid(53)}',$,'Q',$,$,(#14));
#54=IFCELEMENTQUANTITY('${guid(54)}',$,'Q2',$,$,(#36));
ENDSEC;
END-ISO-10303-21;
`;
};

async function open(text: string) {
  const store: IfcDataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor((id, live = view, owner = id) => extractPropertiesOnDemand(store, id, live, owner));
  view.setQuantityExtractor((id, live) => id === 50 ? extractTypeEntityOwnQuantities(store, id, live) : extractQuantitiesOnDemand(store, id, live));
  return { store, view };
}
type Session = Awaited<ReturnType<typeof open>>;

const save = ({ store, view }: Session, schema: Schema): string =>
  new TextDecoder().decode(new StepExporter(store, view).export({ schema, applyMutations: true }).content);

const kinds = {
  property: {
    old: 'P', other: 'P2', record: 11, otherRecord: 31, first: 'P{Keep=kept,N=a}', members: '{M=m,N=b}',
    read: ({ view }: Session) => view.getForEntity(1).map(set => `${set.name}{${set.properties.map(p => `${p.name}=${String(p.value)}`).sort().join()}}`).sort(),
    remove: ({ view }: Session) => view.deletePropertySet(1, 'P'),
    create: ({ view }: Session) => view.createPropertySet(1, 'P', [{ name: 'N', value: 'new', type: PropertyValueType.String }]),
    set: ({ view }: Session, set: string) => view.setProperty(1, set, 'N', 'z', PropertyValueType.String),
    created: 'P{N=new}', edited: '{M=m,N=z}',
  },
  quantity: {
    old: 'Q', other: 'Q2', record: 15, otherRecord: 34, first: 'Q{L=5,W=3}', members: '{L=8,X=9}',
    read: ({ view }: Session) => view.getQuantitiesForEntity(1).map(set => `${set.name}{${set.quantities.map(q => `${q.name}=${q.value}`).sort().join()}}`).sort(),
    remove: ({ view }: Session) => view.deleteQuantitySet(1, 'Q'),
    create: ({ view }: Session) => view.createQuantitySet(1, 'Q', [{ name: 'L', value: 1, quantityType: QuantityType.Length }]),
    set: ({ view }: Session, set: string) => view.setQuantity(1, set, 'L', 7, QuantityType.Length),
    created: 'Q{L=1}', edited: '{L=7,X=9}',
  },
} as const;

describe.each(['IFC2X3', 'IFC4', 'IFC4X3'] as const)('#15076 a deleted set and a rename in %s', schema => {
  describe.each(['property', 'quantity'] as const)('%s set', kind => {
    const { old, other, record, otherRecord, first, members, read, remove, create, set, created, edited } = kinds[kind];

    /** The session, the saved file, and another session that replays the edits agree. */
    const expectSets = async (s: Session, sets: string[]) => {
      const sorted = [...sets].sort();
      expect(read(s)).toEqual(sorted);
      expect(read(await open(save(s, schema)))).toEqual(sorted);
      const replayed = await open(model(schema));
      replayed.view.importMutations(s.view.exportMutations());
      expect(read(replayed)).toEqual(sorted);
      expect(read(await open(save(replayed, schema)))).toEqual(sorted);
    };
    const names = [
      ['by name', (s: Session, id: number, name: string) => s.view.setAttribute(id, 'Name', name)],
      ['by position', (s: Session, id: number, name: string) => s.view.setPositionalAttribute(id, 2, name)],
    ] as const;

    it.each(names)('the deleted set stays deleted when its record is renamed %s', async (_, rename) => {
      const s = await open(model(schema));
      remove(s);
      rename(s, record, 'R');
      await expectSets(s, [`${other}${members}`]);
      rename(s, record, 'S');
      await expectSets(s, [`${other}${members}`]);
    });

    it.each(names)('another set renamed %s to the deleted name stays, with all its members', async (_, rename) => {
      const s = await open(model(schema));
      remove(s);
      rename(s, otherRecord, old);
      await expectSets(s, [`${old}${members}`]);
      set(s, old);
      await expectSets(s, [`${old}${edited}`]);
    });

    it('a set created anew under the deleted name stays when the deleted record is renamed', async () => {
      const s = await open(model(schema));
      remove(s);
      create(s);
      s.view.setAttribute(record, 'Name', 'R');
      await expectSets(s, [created, `${other}${members}`]);
    });

    it('keeps both deleted records hidden when their names and GlobalIds are identical', async () => {
      const source = model(schema).replace(`('${guid(otherRecord)}',$,'${other}'`, `('${guid(record)}',$,'${old}'`);
      const s = await open(source);
      remove(s);
      s.view.setAttribute(record, 'Name', 'R');
      expect(read(s)).toEqual([]);
      expect(read(await open(save(s, schema)))).toEqual([]);

      const replay = await open(source);
      replay.view.importMutations(s.view.exportMutations());
      expect(read(replay)).toEqual([]);

      const restored = await open(source);
      const sourceContentHash = `sha256:${createHash('sha256').update(source).digest('hex')}`;
      restoreOverlay(restored.view, snapshotOverlay(s.view, { sourceContentHash }), { sourceContentHash, replace: true });
      expect(read(restored)).toEqual([]);
    });

    it('a rename of anything else leaves the deletion as it is', async () => {
      const s = await open(model(schema));
      remove(s);
      s.view.setAttribute(1, 'Name', old);
      s.view.setAttribute(otherRecord, 'Name', 'R');
      expect(kind === 'property' ? s.view.isPropertySetDeleted(1, old) : s.view.isQuantitySetDeleted(1, old)).toBe(true);
      await expectSets(s, [`R${members}`]);
    });

    it('another element with the same set keeps it under the new name', async () => {
      const s = await open(model(schema));
      remove(s);
      s.view.setAttribute(record, 'Name', 'R');
      const text = save(s, schema);
      const file = await open(text);
      const second = kind === 'property' ? file.view.getForEntity(40) : file.view.getQuantitiesForEntity(40);
      expect(second.map(set => set.name)).toContain('R');
      await expectSets(s, [`${other}${members}`]);
    });

    it.each([['the deleted set', record, 'R'], ['another set', otherRecord, old]] as const)('on a type object, a rename of %s', async (_, wallSet, name) => {
      const s = await open(model(schema));
      const [ownFirst, ownSecond] = kind === 'property' ? [51, 52] : [53, 54];
      if (kind === 'property') s.view.deletePropertySet(50, 'P');
      else s.view.deleteQuantitySet(50, 'Q');
      s.view.setAttribute(wallSet === record ? ownFirst : ownSecond, 'Name', name);
      const text = save(s, schema);
      const owned = /^#50=IFCWALLTYPE\([^(]*\(([^)]*)\)/m.exec(text)![1].split(',').map(ref => text.split('\n').find(line => line.startsWith(`${ref}=`))!);
      const ofKind = owned.filter(line => line.includes(kind === 'property' ? '=IFCPROPERTYSET(' : '=IFCELEMENTQUANTITY('));
      expect(ofKind.map(line => /,'([^']*)',\$,/.exec(line)?.[1])).toEqual([wallSet === record ? other : old]);
      expect(ofKind[0]).toContain(kind === 'property' ? '(#30)' : '(#36)');
    });

    it.each([['the deleted set', record, 'R'], ['another set', otherRecord, old]] as const)('undo and redo of a rename of %s and of the deletion', async (_, id, name) => {
      const s = await open(model(schema));
      const both = [first, `${other}${members}`], one = [`${other}${members}`];
      const after = id === record ? one : [`${old}${members}`];
      const deletion = remove(s);
      const rename = s.view.setAttribute(id, 'Name', name);
      const step = (row: Mutation, side: 'undo' | 'redo') => s.view.replayRecord(row, side, () => {
        if (row === deletion) s.view.restoreSetOverlay(side === 'undo' ? row.setOverlay!.before : row.setOverlay!.after);
        else if (side === 'undo') s.view.removeAttributeMutation(id, 'Name');
        else s.view.setAttribute(id, 'Name', name, undefined, true);
      });
      await expectSets(s, after);
      for (let i = 0; i < 2; i++) {
        step(rename, 'undo');
        await expectSets(s, one);
        step(deletion, 'undo');
        await expectSets(s, both);
        step(deletion, 'redo');
        await expectSets(s, one);
        step(rename, 'redo');
        await expectSets(s, after);
      }
    });
  });

  /** #34 and #31 have the name of the deleted set, and nothing a reader shows: only a complex quantity, and no property. */
  const withoutValues = model(schema)
    .replace(/^(#34=.*'),\$,'Q2'(.*)\(#36,#33\)/m, "$1,$,'Q'$2(#37)").replace(/^(#31=.*'),\$,'P2'(.*)\(#30,#28\)/m, "$1,$,'P'$2()")
    .replace('ENDSEC;\nEND-', "#37=IFCPHYSICALCOMPLEXQUANTITY('G',$,(#36),'layer',$,$);\nENDSEC;\nEND-");

  it.each(['property', 'quantity'] as const)('a %s set without a value to show is deleted with the others of its name', async kind => {
    const { record, otherRecord, remove, read } = kinds[kind];
    const s = await open(withoutValues);
    const deletion = remove(s);
    s.view.setAttribute(record, 'Name', 'R');
    const relations = () => save(s, schema).split('\n').filter(line => line.includes('=IFCRELDEFINESBYPROPERTIES('));
    const named = () => relations().filter(line => line.includes(`,(#1),#${record})`) || line.includes(`,(#1),#${otherRecord})`));
    expect(named()).toEqual([]);
    expect(relations().some(line => line.includes(`,(#40),#${record})`))).toBe(true);
    s.view.replayRecord(deletion, 'undo', () => s.view.restoreSetOverlay(deletion.setOverlay!.before));
    expect(named().some(line => line.includes(`,#${record})`))).toBe(true);
    expect(read(s)).toHaveLength(1);
  });

  it('a replayed deletion of a quantity set of a type holds when the reader gives the sets of relations only, as in the viewer', async () => {
    const [edited, s] = [await open(model(schema)), await open(model(schema))];
    edited.view.deleteQuantitySet(50, 'Q');
    s.view.setQuantityExtractor((id, live) => extractQuantitiesOnDemand(s.store, id, live));
    s.view.importMutations(edited.view.exportMutations());
    s.view.setAttribute(53, 'Name', 'R');
    expect(/^#50=IFCWALLTYPE\([^(]*\(([^)]*)\)/m.exec(save(s, schema))![1]).toBe('#51,#52,#54');
  });

});

describe('ownership after a later slot or member edit (#15365)', () => {
  async function session(source: string) {
    const s = await open(source);
    s.view.setAttributeSource(s.store);
    return s;
  }
  const placed = model('IFC4').replace('ENDSEC;\nEND-', [
    '#70=IFCCARTESIANPOINT((0.,0.,0.));', '#71=IFCAXIS2PLACEMENT3D(#70,$,$);',
    '#72=IFCLOCALPLACEMENT($,#71);', 'ENDSEC;', 'END-',
  ].join('\n'));
  it.each(['IFCWALL', 'IFCBUILDINGSTOREY'])('placement of %s preserves the renamed and newly authored sets', async type => {
    const s = await session(placed.replace('#1=IFCWALL(', '#1=' + type + '('));
    s.view.deletePropertySet(1, 'P');
    s.view.setAttribute(31, 'Name', 'P');
    s.view.setAttribute(15, 'Name', 'R');
    s.view.setQuantity(1, 'Q', 'L', 1, QuantityType.Length);
    s.view.setPositionalAttribute(1, 5, '#72');
    for (const state of [s, await session(save(s, 'IFC4'))]) {
      expect(kinds.property.read(state)).toEqual(['P{M=m,N=b}']);
      expect(kinds.quantity.read(state)).toContain('Q{L=1}');
    }
  });

  it.each([false, true])('renames a member of a relisted wall type set (edit first %s)', async edited => {
    const s = await session(placed);
    s.view.deletePropertySet(50, 'P');
    s.view.setPositionalAttribute(50, 5, ['#51', '#52', '#53', '#54']);
    if (edited) s.view.setProperty(50, 'P', 'N', 'e', PropertyValueType.String);
    s.view.renameProperty([50], { psetName: 'P', propName: 'N' }, { psetName: 'P', propName: 'Z' });
    for (const state of [s, await session(save(s, 'IFC4'))]) {
      const set = state.view.getForEntity(50).find(p => p.name === 'P');
      expect(set?.properties.map(p => [p.name, p.value])).toEqual([['Z', edited ? 'e' : 'a']]);
    }
  });

  it('a repeated type list does not detach a newly authored namesake', async () => {
    const s = await session(placed);
    s.view.setAttribute(53, 'Name', 'R');
    s.view.setQuantity(50, 'Q', 'L', 1, QuantityType.Length);
    s.view.setPositionalAttribute(50, 5, ['#51', '#52', '#53', '#54']);
    for (const state of [s, await session(save(s, 'IFC4'))]) {
      expect(state.view.getQuantitiesForEntity(50).find(set => set.name === 'Q')?.quantities[0]?.value).toBe(1);
    }
  });

  it('a typed property definition list is restored through its relationship', async () => {
    const s = await session(placed.replace('(#1),#11);', '(#1),IFCPROPERTYSETDEFINITIONSET((#11)));'));
    s.view.deletePropertySet(1, 'P');
    s.view.setPositionalAttribute(12, 4, ['#1']);
    for (const state of [s, await session(save(s, 'IFC4'))]) {
      expect(kinds.property.read(state)).toContain(kinds.property.first);
    }
  });
});

describe('ownership when a set changes names between attachments (#15365, #15076)', () => {
  const source = model('IFC4');
  async function session(text = source) {
    const s = await open(text);
    s.view.setAttributeSource(s.store);
    return s;
  }

  // Seed 15091, run 3. Deleting the second set and editing twice before
  // deletion matters for replay. The last creation has no source GlobalId.
  it.each(['quantity', 'property'])('creates a fresh type %s set under a deleted record’s new name', async kind => {
    const s = await session();
    const v = s.view;
    if (kind === 'quantity') {
      v.deleteQuantitySet(50, 'Q2');
      v.setQuantity(50, 'Q', 'L', 11, QuantityType.Length);
      v.setQuantity(50, 'Q', 'L', 12, QuantityType.Length);
      v.deleteQuantitySet(50, 'Q');
      v.setAttribute(53, 'Name', 'Q3');
      v.createQuantitySet(50, 'Q3', [{ name: 'L', value: 15, quantityType: QuantityType.Length }]);
    } else {
      v.deletePropertySet(50, 'P2');
      v.setProperty(50, 'P', 'N', '11', PropertyValueType.Label);
      v.setProperty(50, 'P', 'N', '12', PropertyValueType.Label);
      v.deletePropertySet(50, 'P');
      v.setAttribute(51, 'Name', 'P3');
      v.createPropertySet(50, 'P3', [{ name: 'N', value: '15', type: PropertyValueType.Label }]);
    }
    const imported = await session();
    imported.view.importMutations(v.exportMutations());
    const read = ({ view }: Session) => kind === 'quantity'
      ? view.getQuantitiesForEntity(50).map(set => [set.name, ...set.quantities.map(q => [q.name, q.value])])
      : view.getForEntity(50).map(set => [set.name, ...set.properties.map(p => [p.name, p.value])]);
    const expected = kind === 'quantity' ? [['Q3', ['L', 15]]] : [['P3', ['N', '15']]];
    for (const state of [s, imported]) {
      expect(read(state)).toEqual(expected);
      const file = await session(save(state, 'IFC4'));
      expect(read(file)).toEqual(expected);
      const sets = kind === 'quantity' ? file.view.getQuantitiesForEntity(50) : file.view.getForEntity(50);
      expect(sets[0].globalId).toBeTruthy();
      expect(sets[0].globalId).not.toBe(guid(kind === 'quantity' ? 53 : 51));
    }
  });

  it('still refuses an edited live type quantity with a missing source identity', async () => {
    const s = await session();
    s.view.setQuantity(50, 'Q', 'L', 11, QuantityType.Length);
    const read = s.view.getQuantitiesForEntity.bind(s.view);
    // Simulate a damaged projection. A live Q still owns this name.
    s.view.getQuantitiesForEntity = (...args) => read(...args).map(set =>
      set.name === 'Q' ? { ...set, globalId: '' } : set);
    expect(() => save(s, 'IFC4')).toThrow(/cannot be associated with its native definition/);
  });

  it('redo restores the listed set even when a listener reads during replay', async () => {
    const s = await session();
    const v = s.view;
    v.deletePropertySet(1, 'P');
    const row = v.setPositionalAttribute(12, 4, ['#1']);
    const unsubscribe = v.subscribeOverlayChanges(() => { v.getForEntity(1); });
    try {
      v.replayRecord(row, 'undo', () => v.removePositionalMutation(12, 4));
      expect(kinds.property.read(s)).not.toContain(kinds.property.first);
      v.replayRecord(row, 'redo', () => v.setPositionalAttribute(12, 4, ['#1'], true));
      expect(kinds.property.read(s)).toContain(kinds.property.first);
      expect(kinds.property.read(await session(save(s, 'IFC4')))).toEqual(kinds.property.read(s));
    } finally {
      unsubscribe();
    }
  });

  it('recognizes a type list without a bound attribute source', async () => {
    const s = await open(source);
    s.view.deletePropertySet(50, 'P');
    s.view.setPositionalAttribute(50, 5, ['#51', '#52', '#53', '#54']);
    expect(s.view.getForEntity(50).map(set => set.name)).toContain('P');
    expect((await open(save(s, 'IFC4'))).view.getForEntity(50).map(set => set.name)).toContain('P');
  });
});
