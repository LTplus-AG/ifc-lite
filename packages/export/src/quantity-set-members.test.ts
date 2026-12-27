/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15056: an edit of one quantity leaves the other members of its set as the
 * records of the file, and touches no other set of the same name.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser, extractPropertiesOnDemand, extractQuantitiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { readStepSlots } from './step-argument-parser.js';
import { StepExporter } from './step-exporter.js';
import { placeAnchoredQuantityRelations } from './step-quantity-set-sources.js';

type Schema = 'IFC2X3' | 'IFC4' | 'IFC4X3';
const guid = (id: number): string => `1${'A'.repeat(18)}${String(id).padStart(3, '0')}`;

/** Set `Q` (#15): `L` #14, an area in mm² #13 and a complex quantity #19 that holds #12. `second` is another set of wall #1. */
const records = (schema: Schema) => {
  const formula = (text: string) => schema === 'IFC2X3' ? '' : `,${text}`;
  return {
    area: `#13=IFCQUANTITYAREA('Untouched','keep',#18,3.${formula("'A*B'")});`,
    group: "#19=IFCPHYSICALCOMPLEXQUANTITY('Group','grouped',(#12),'part',$,$);",
    set: `#15=IFCELEMENTQUANTITY('${guid(15)}',$,'Q','first','method',(#14,#13,#19));`,
    rest: `#12=IFCQUANTITYLENGTH('Inner',$,$,2.${formula('$')});
#14=IFCQUANTITYLENGTH('L',$,$,5.${formula('$')});
#18=IFCSIUNIT(*,.AREAUNIT.,.MILLI.,.SQUARE_METRE.);
`,
    // In no set of the file.
    loose: [`#23=IFCQUANTITYLENGTH('New','new',$,4.${formula('$')});`, `#24=IFCQUANTITYLENGTH('L','new l',$,8.${formula('$')});`],
    second: (name: string) => `#16=IFCQUANTITYLENGTH('L','second l',$,1.${formula("'x'")});
#17=IFCELEMENTQUANTITY('${guid(17)}',$,'${name}','second','other',(#16));
#22=IFCRELDEFINESBYPROPERTIES('${guid(22)}',$,$,$,(#1),#17);
`,
  };
};

const model = (schema: Schema, options: { second?: string; walls?: string; loose?: boolean } = {}): string => {
  const { area, group, set, rest, second, loose } = records(schema);
  const tag = schema === 'IFC2X3' ? '' : ',$';
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');
FILE_NAME('t.ifc','2026-12-24T00:00:00',(''),(''),'t','t','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
#1=IFCWALL('${guid(1)}',$,'W1',$,$,$,$,$${tag});
#2=IFCWALL('${guid(2)}',$,'W2',$,$,$,$,$${tag});
#6=IFCPROJECT('${guid(6)}',$,'P',$,$,$,$,$,$);
${area}
${group}
${set}
${rest}#20=IFCRELDEFINESBYPROPERTIES('${guid(20)}',$,$,$,(${options.walls ?? '#1'}),#15);
${options.second ? second(options.second) : ''}${options.loose ? loose.map(line => `${line}\n`).join('') : ''}ENDSEC;
END-ISO-10303-21;
`;
};

async function open(text: string, live = true) {
  const store: IfcDataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor((id, reader = view, owner = id) => extractPropertiesOnDemand(store, id, reader, owner));
  view.setQuantityExtractor((id, reader) => extractQuantitiesOnDemand(store, id, live ? reader : undefined));
  return { store, view };
}
type Session = Awaited<ReturnType<typeof open>>;

const save = ({ store, view }: Session, schema: Schema): string =>
  new TextDecoder().decode(new StepExporter(store, view).export({ schema, applyMutations: true }).content);

/** The quantity sets of the file: GlobalId, name with texts, and the records they name. */
const setsOf = (text: string) => [...text.matchAll(/=IFCELEMENTQUANTITY\('([^']*)',\$,('[^']*'),([^,]*),([^,]*),\(([^)]*)\)\);/g)]
  .map(([, globalId, name, description, method, members]) => ({
    globalId,
    says: [name, description, method].join(),
    members: members.split(',').map(ref => text.split('\n').find(line => line.startsWith(`${ref}=`)) ?? `${ref} is missing`),
  }));

/** A record without its id. */
const body = (line: string) => line.slice(line.indexOf('=') + 1);

const readers: [string, boolean][] = [['the session', true], ['the file alone', false]];

describe.each(['IFC2X3', 'IFC4', 'IFC4X3'] as const)('#15056 an edited quantity set in %s', schema => {
  const { area, group, set: sourceSet, second, loose } = records(schema);
  const length = `IFCQUANTITYLENGTH('L',$,$,7.${schema === 'IFC2X3' ? '' : ',$'});`;
  const edit = (s: Session, set: string) => s.view.setQuantity(1, set, 'L', 7, QuantityType.Length);

  describe.each([['as it is', 'Q'], ['after a rename', 'R']])('%s', (_, name) => {
    const start = async (live = true) => {
      const s = await open(model(schema), live);
      if (name !== 'Q') s.view.setAttribute(15, 'Name', name);
      return s;
    };

    it.each(readers)('keeps the records nobody edited, complex ones too (view of %s)', async (_view, live) => {
      const s = await start(live);
      edit(s, name);
      const text = save(s, schema);
      const sets = setsOf(text);
      expect(sets).toHaveLength(1);
      expect(sets[0]).toMatchObject({ globalId: guid(15), says: `'${name}','first','method'` });
      expect(sets[0].members.slice(1)).toEqual([area, group]);
      expect(body(sets[0].members[0])).toBe(length);
      expect(text).toContain("#12=IFCQUANTITYLENGTH('Inner'");
      expect(text).toContain('#18=IFCSIUNIT(*,.AREAUNIT.,.MILLI.,.SQUARE_METRE.);');
      expect(text).not.toMatch(/^#14=/m);
    });

    it('keeps the unit of the edited quantity', async () => {
      const s = await start();
      s.view.setQuantity(1, name, 'Untouched', 9, QuantityType.Area);
      const [set] = setsOf(save(s, schema));
      expect(body(set.members[1])).toMatch(/^IFCQUANTITYAREA\('Untouched',[^,]*,#18,9\./);
    });

    it('loses only the deleted quantity', async () => {
      const s = await start();
      s.view.deleteQuantity(1, name, 'L');
      expect(setsOf(save(s, schema)).map(set => set.members)).toEqual([[area, group]]);
      s.view.deleteQuantity(1, name, 'Untouched');
      expect(setsOf(save(s, schema)).map(set => set.members)).toEqual([[group]]);
    });
  });

  // A view of the file alone goes on using the old name, and there the unit of the edit stands under that one.
  it('writes the unit an edit names, also under the old name of a renamed set', async () => {
    const s = await open(model(schema), false);
    s.view.setAttribute(15, 'Name', 'R');
    s.view.setQuantity(1, 'Q', 'Untouched', 9, QuantityType.Area, 'cm²');
    const text = save(s, schema);
    const [set] = setsOf(text);
    expect(set.says).toBe("'R','first','method'");
    const unit = /^IFCQUANTITYAREA\('Untouched',[^,]*,(#\d+),9\./.exec(body(set.members[1]))?.[1];
    expect(text).toContain(`${unit}=IFCSIUNIT(*,.AREAUNIT.,.CENTI.,.SQUARE_METRE.);`);
  });

  it('gives the edited wall a set of its own, and the other wall keeps the shared one', async () => {
    const s = await open(model(schema, { walls: '#1,#2' }));
    edit(s, 'Q');
    const text = save(s, schema);
    expect(text).toContain(sourceSet);
    expect(text).toMatch(/^#14=IFCQUANTITYLENGTH\('L',\$,\$,5\./m);
    const own = setsOf(text).filter(set => set.globalId !== guid(15));
    expect(own).toHaveLength(1);
    expect(own[0].says).toBe("'Q','first','method'");
    expect(own[0].members.slice(1)).toEqual([area, group]);
  });

  it('writes 0. when an explicit edit sets a missing ($) quantity value to 0', async () => {
    const s = await open(model(schema).replace("'L',$,$,5.", "'L',$,$,$"));
    s.view.setQuantity(1, 'Q', 'L', 0, QuantityType.Length);
    const text = save(s, schema);
    const [set] = setsOf(text);
    expect(body(set.members[0])).toBe(`IFCQUANTITYLENGTH('L',$,$,0.${schema === 'IFC2X3' ? '' : ',$'});`);
    expect(set.members.slice(1)).toEqual([area, group]);
  });

  it.each(readers)('does not reuse an untouched quantity whose unit record was deleted (view of %s)', async (_view, live) => {
    const s = await open(model(schema), live);
    edit(s, 'Q');
    s.view.deleteEntity(18);
    const text = save(s, schema);
    expect(text).not.toContain('#18');
    const [set] = setsOf(text);
    expect(body(set.members[0])).toBe(length);
    expect(body(set.members[1])).toMatch(new RegExp(`^IFCQUANTITYAREA\\('Untouched',\\$,(?:\\$|#\\d+),3\\.${schema === 'IFC2X3' ? '' : ',\\$'}\\);$`));
    expect(set.members[2]).toEqual(group);
  });

  it('a set created anew under the name of a deleted one takes no member from it', async () => {
    const s = await open(model(schema));
    s.view.deleteQuantitySet(1, 'Q');
    s.view.createQuantitySet(1, 'Q', [{ name: 'L', value: 7, quantityType: QuantityType.Length }]);
    expect(setsOf(save(s, schema)).map(set => set.members.map(body))).toEqual([[length]]);
  });

  // `Q` twice in the file, or `Q` renamed onto the `R` the file has.
  describe.each([['in the file', 'Q'], ['after a rename', 'R']])('two sets of one name, %s', (_, name) => {
    it.each(readers)('writes the edit into the one the session shows it in, and leaves the other as it is (view of %s)', async (_view, live) => {
      const s = await open(model(schema, { second: name }), live);
      if (name !== 'Q') s.view.setAttribute(15, 'Name', name);
      edit(s, name);
      const shown = s.view.getQuantitiesForEntity(1).find(set => set.quantities.some(q => q.value === 7))?.globalId;
      // To a view of the file alone, `R` is the set that has this name in the file.
      expect(shown).toBe(guid(live || name === 'Q' ? 15 : 17));
      const text = save(s, schema);
      const sets = setsOf(text);
      expect(sets.map(set => set.globalId).sort()).toEqual([guid(15), guid(17)]);
      const [first, other] = [15, 17].map(id => sets.find(set => set.globalId === guid(id))!);
      expect([first.says, other.says]).toEqual([`'${name}','first','method'`, `'${name}','second','other'`]);
      if (shown === guid(15)) {
        for (const line of second(name).trim().split('\n')) expect(text).toContain(line);
        expect(first.members.map(body)).toEqual([length, body(area), body(group)]);
        // Reopening keeps the edited set ahead of its untouched sibling, so the next edit reaches it again.
        const reopened = await open(text, live);
        const listed = reopened.view.getQuantitiesForEntity(1).filter(set => set.name === name);
        expect(listed.map(set => set.globalId)).toEqual([guid(15), guid(17)]);
        reopened.view.setQuantity(1, name, 'L', 9, QuantityType.Length);
        expect(reopened.view.getQuantitiesForEntity(1).find(set => set.quantities.some(q => q.value === 9))?.globalId).toBe(guid(15));
      } else {
        expect(text).toContain(sourceSet.replace("'Q'", `'${name}'`));
        expect(first.members.slice(1)).toEqual([area, group]);
        expect(other.members).toHaveLength(1);
        expect(other.members[0]).toMatch(/=IFCQUANTITYLENGTH\('L',[^,]*,\$,7\./);
      }
    });
  });

  it.each(readers)('a set renamed away before its old name is deleted stays (view of %s)', async (_view, live) => {
    const s = await open(model(schema, { second: 'Q' }), live);
    s.view.setAttribute(15, 'Name', 'R');
    s.view.deleteQuantitySet(1, 'Q');
    const text = save(s, schema);
    expect(setsOf(text)).toEqual([expect.objectContaining({ globalId: guid(15), says: "'R','first','method'" })]);
    expect(setsOf(text)[0].members.slice(1)).toEqual([area, group]);
    expect(text).toMatch(/^#14=IFCQUANTITYLENGTH\('L',\$,\$,5\./m);
  });

  // The file has a set `R` already, and a view of the file alone deletes there.
  it.each(readers)('a quantity deleted under a name two sets have leaves one of them only (view of %s)', async (_view, live) => {
    const s = await open(model(schema, { second: 'R' }), live);
    s.view.setAttribute(15, 'Name', 'R');
    s.view.deleteQuantity(1, 'R', 'L');
    const left = setsOf(save(s, schema)).sort((a, b) => a.globalId.localeCompare(b.globalId));
    expect(left.flatMap(set => set.members).filter(line => line.includes("('L',"))).toHaveLength(1);
    expect(left[0]).toMatchObject({ globalId: guid(15), says: "'R','first','method'" });
    expect(left[0].members.slice(-2)).toEqual([area, group]);
  });

  it('a set deleted under a name only another set has in the view stays', async () => {
    const s = await open(model(schema, { second: 'R' }), false);
    s.view.setAttribute(15, 'Name', 'R');
    s.view.deleteQuantitySet(1, 'R');
    expect(s.view.getQuantitiesForEntity(1).map(set => set.globalId)).toEqual([guid(15)]);
    const left = setsOf(save(s, schema));
    expect(left.map(set => [set.globalId, set.members.length])).toEqual([[guid(15), 3]]);
  });

  describe.each(readers)('members the session put into the set or took out (view of %s)', (_view, live) => {
    const start = async (members: string[]) => {
      const s = await open(model(schema, { loose: true }), live);
      s.view.setPositionalAttribute(15, 5, members);
      return s;
    };

    it('stay in and out after an edit of another one', async () => {
      const s = await start(['#14', '#19', '#23']);
      s.view.setQuantity(1, 'Q', 'L', 7, QuantityType.Length);
      const [set] = setsOf(save(s, schema));
      expect([body(set.members[0]), ...set.members.slice(1)]).toEqual([length, group, loose[0]]);
    });

    it('keep their own value where the one taken out had the same name', async () => {
      const s = await start(['#13', '#19', '#24']);
      s.view.setQuantity(1, 'Q', 'Untouched', 9, QuantityType.Area);
      const [set] = setsOf(save(s, schema));
      expect(set.members[0]).toMatch(/=IFCQUANTITYAREA\('Untouched',[^,]*,#18,9\./);
      expect(set.members.slice(1)).toEqual([group, loose[1]]);
    });
  });

  it.each(readers)('a unit named for one of two sets of one name leaves the other as it is (view of %s)', async (_view, live) => {
    const s = await open(model(schema, { second: 'Q' }), live);
    s.view.setQuantity(1, 'Q', 'L', 7, QuantityType.Length, 'cm');
    const text = save(s, schema);
    for (const line of second('Q').trim().split('\n')) expect(text).toContain(line);
  });

  // Neither set has the new name in the file, so a view of the file alone names no owner.
  describe.each(readers)('two sets renamed to one name (view of %s)', (_view, live) => {
    const start = async () => {
      const s = await open(model(schema, { second: 'Q2' }), live);
      for (const id of [15, 17]) s.view.setAttribute(id, 'Name', 'R');
      return s;
    };
    const secondStays = (text: string) => {
      for (const line of second('R').trim().split('\n')) expect(text).toContain(line);
      return setsOf(text).find(set => set.globalId === guid(15))!;
    };

    it('a deleted quantity leaves the first one only', async () => {
      const s = await start();
      s.view.deleteQuantity(1, 'R', 'L');
      // Such a view does not know the name; a replayed deletion has the row all the same.
      if (!live) s.view.importMutations(JSON.stringify({ mutations: [{ id: 'd', type: 'DELETE_QUANTITY', timestamp: 0, modelId: 'm', entityId: 1, psetName: 'R', propName: 'L' }] }));
      expect(secondStays(save(s, schema)).members).toEqual([area, group]);
    });

    it.each([undefined, 'cm'])('an edit goes into the first one (unit %s)', async unit => {
      const s = await start();
      s.view.setQuantity(1, 'R', 'L', 7, QuantityType.Length, unit);
      const { members } = secondStays(save(s, schema));
      expect(members).toHaveLength(3);
      expect(members[0]).toMatch(/=IFCQUANTITYLENGTH\('L',[^,]*,[^,]*,7\./);
      expect(members.slice(1)).toEqual([area, group]);
    });

    it('an edit of a quantity only the second one has goes there', async () => {
      const s = await open(model(schema, { second: 'Q2' }), live);
      s.view.setAttribute(16, 'Name', 'Only');
      for (const id of [15, 17]) s.view.setAttribute(id, 'Name', 'R');
      s.view.setQuantity(1, 'R', 'Only', 7, QuantityType.Length);
      const text = save(s, schema);
      expect(text).toContain(records(schema).set.replace("'Q'", "'R'"));
      expect(setsOf(text).find(set => set.globalId === guid(17))!.members.map(line => line.replace(/^#\d+=/, ''))).toEqual([expect.stringMatching(/^IFCQUANTITYLENGTH\('Only',[^,]*,\$,7\./)]);
    });
  });

  if (schema !== 'IFC2X3') {
    describe.each([
      ['typed', (ids: string) => `IFCPROPERTYSETDEFINITIONSET((${ids}))`],
      ['bare', (ids: string) => `(${ids})`],
    ] as const)('same-name sets on one multi-set relation (%s)', (_form, wrap) => {
      it.each([['one wall', '#1'], ['two walls', '#1,#2']] as const)('keeps order when editing the first of two sets (%s)', async (_label, walls) => {
        const base = model(schema, { walls })
          .replace(`#20=IFCRELDEFINESBYPROPERTIES('${guid(20)}',$,$,$,(${walls}),#15);`,
            `#16=IFCQUANTITYLENGTH('L','second l',$,1.,'x');\n#17=IFCELEMENTQUANTITY('${guid(17)}',$,'Q','second','other',(#16));\n#20=IFCRELDEFINESBYPROPERTIES('${guid(20)}',$,$,$,(${walls}),${wrap('#15,#17')});`);
        const s = await open(base);
        edit(s, 'Q');
        const text = save(s, schema);
        const reopened = await open(text);
        const w1 = reopened.view.getQuantitiesForEntity(1).filter(set => set.name === 'Q');
        expect(w1.map(set => set.quantities.find(q => q.name === 'L')?.value)).toEqual([7, 1]);
        reopened.view.setQuantity(1, 'Q', 'L', 11, QuantityType.Length);
        expect(reopened.view.getQuantitiesForEntity(1).filter(set => set.name === 'Q').map(set => set.quantities.find(q => q.name === 'L')?.value)).toEqual([11, 1]);
        if (walls.includes('#2')) {
          const w2 = reopened.view.getQuantitiesForEntity(2).filter(set => set.name === 'Q');
          expect(w2.map(set => set.quantities.find(q => q.name === 'L')?.value)).toEqual([5, 1]);
        }
      });

      it.each([['one wall', '#1'], ['two walls', '#1,#2']] as const)('keeps an empty trailing quantity set after a middle edit (%s)', async (_label, walls) => {
        const input = model(schema, { walls })
          .replace(`#20=IFCRELDEFINESBYPROPERTIES('${guid(20)}',$,$,$,(${walls}),#15);`,
            `#16=IFCQUANTITYLENGTH('Mid','mid l',$,1.,'x');
#17=IFCELEMENTQUANTITY('${guid(17)}',$,'Q','middle','mid',(#16));
#26=IFCELEMENTQUANTITY('${guid(26)}',$,'Q','third','tail',());
#20=IFCRELDEFINESBYPROPERTIES('${guid(20)}',$,$,$,(${walls}),${wrap('#15,#17,#26')});`);
        const s = await open(input);
        s.view.setQuantity(1, 'Q', 'Mid', 7, QuantityType.Length);
        const text = save(s, schema);
        const records = new Map(text.split('\n').flatMap(line => {
          const id = /^#\d+(?==)/.exec(line)?.[0];
          const record = id && readStepSlots(line);
          return id && record ? [[id, record] as const] : [];
        }));
        const refs = (slot: string): readonly string[] => slot.match(/#\d+/g) ?? [];
        const setsFor = (host: string) => [...records.values()].flatMap(({ type, slots }) =>
          type === 'IFCRELDEFINESBYPROPERTIES' && refs(slots[4]).includes(host)
            ? refs(slots[5]).map(id => records.get(id)?.slots) : []);
        const edited = setsFor('#1');
        expect(edited.map(slots => slots?.[3])).toEqual(["'first'", "'middle'", "'third'"]);
        expect(edited[2]?.[5]).toBe('()');
        if (walls.includes('#2')) {
          expect(setsFor('#2').map(slots => slots?.[3])).toEqual(["'first'", "'middle'", "'third'"]);
        }
      });

      it.each([['one wall', '#1'], ['two walls', '#1,#2']] as const)('keeps order when editing the middle of three sets (%s)', async (_label, walls) => {
        const base = model(schema, { walls })
          .replace(`#20=IFCRELDEFINESBYPROPERTIES('${guid(20)}',$,$,$,(${walls}),#15);`,
            `#16=IFCQUANTITYLENGTH('Mid','mid l',$,1.,'x');\n#17=IFCELEMENTQUANTITY('${guid(17)}',$,'Q','middle','mid',(#16));\n#25=IFCQUANTITYLENGTH('Tail','tail l',$,9.,'y');\n#26=IFCELEMENTQUANTITY('${guid(26)}',$,'Q','third','tail',(#25));\n#20=IFCRELDEFINESBYPROPERTIES('${guid(20)}',$,$,$,(${walls}),${wrap('#15,#17,#26')});`);
        const s = await open(base);
        s.view.setQuantity(1, 'Q', 'Mid', 7, QuantityType.Length);
        const text = save(s, schema);
        const reopened = await open(text);
        const w1 = reopened.view.getQuantitiesForEntity(1).filter(set => set.name === 'Q');
        expect(w1.map(set => set.quantities[0]?.value)).toEqual([5, 7, 9]);
        if (walls.includes('#2')) {
          const w2 = reopened.view.getQuantitiesForEntity(2).filter(set => set.name === 'Q');
          expect(w2.map(set => set.quantities[0]?.value)).toEqual([5, 1, 9]);
        }
      });
    });
  }
});

it('placeAnchoredQuantityRelations handles >130,000 entities without overflowing the call stack', () => {
  const sourceCount = 150_000;
  const entities: string[] = new Array(sourceCount + 2);
  for (let i = 0; i < sourceCount; i++) entities[i] = `#${i + 1}=IFCWALL('g${i}');`;
  entities[sourceCount] = '#200001=IFCELEMENTQUANTITY();';
  entities[sourceCount + 1] = '#200002=IFCRELDEFINESBYPROPERTIES();';
  const pass = {
    entities,
    anchoredQuantityRels: {
      positions: new Map([[10, { before: 10, after: 11 }]]),
      pending: [{ anchorRelId: 10, index: sourceCount + 1, before: true }],
    },
  };
  const ranges = placeAnchoredQuantityRelations(pass, sourceCount, sourceCount + 2);
  expect(pass.entities).toHaveLength(sourceCount + 2);
  expect(pass.entities[10]).toBe('#200002=IFCRELDEFINESBYPROPERTIES();');
  expect(pass.entities[11]).toBe("#11=IFCWALL('g10');");
  expect(pass.entities[sourceCount + 1]).toBe('#200001=IFCELEMENTQUANTITY();');
  expect(ranges).toEqual([[10, 11], [sourceCount + 1, sourceCount + 2]]);
});
