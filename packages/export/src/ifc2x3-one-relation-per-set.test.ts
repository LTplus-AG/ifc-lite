/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14635: IFC2X3 lets one `IfcRelDefinesByProperties` at most name a set
 * (`IfcPropertySetDefinition.PropertyDefinitionOf` is `SET [0:1]`). A session
 * saved as IFC2X3 names each set in exactly one relation, which lists every
 * element that carries it, and no element gains or loses a set.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser, extractPropertiesOnDemand, extractQuantitiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { StepExporter } from './step-exporter.js';
import type { StepExportOptions } from './step-export-types.js';

type Schema = 'IFC2X3' | 'IFC4' | 'IFC4X3';
const guid = (id: number): string => `1${'A'.repeat(18)}${String(id).padStart(3, '0')}`;
const refs = (...ids: number[]): string => ids.map(id => `#${id}`).join(',');
/** A relation `#id` of `related` to one set, or to several in the typed form. */
const rel = (id: number, related: number[], sets: number[], owner = '$'): string =>
  `#${id}=IFCRELDEFINESBYPROPERTIES('${guid(id)}',${owner},$,$,(${refs(...related)}),${sets.length === 1 ? refs(...sets) : `IFCPROPERTYSETDEFINITIONSET((${refs(...sets)}))`});`;

/** Walls #1 to #5; the sets #11 `A`, #13 `B` and the quantities #15 `Q`. */
const model = (schema: Schema, ...relations: string[]): string => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');
FILE_NAME('t.ifc','2026-12-23T00:00:00',(''),(''),'t','t','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
${[1, 2, 3, 4, 5].map(id => `#${id}=IFCWALL('${guid(id)}',$,'W${id}',$,$,$,$,$${schema === 'IFC2X3' ? '' : ',$'});`).join('\n')}
#6=IFCPROJECT('${guid(6)}',$,'P',$,$,$,$,$,$);
#10=IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('a'),$);
#11=IFCPROPERTYSET('${guid(11)}',$,'A',$,(#10));
#12=IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('b'),$);
#13=IFCPROPERTYSET('${guid(13)}',$,'B',$,(#12));
#14=IFCQUANTITYLENGTH('L',$,$,5.${schema === 'IFC2X3' ? '' : ',$'});
#15=IFCELEMENTQUANTITY('${guid(15)}',$,'Q',$,$,(#14));
${relations.join('\n')}
#90=IFCPERSON($,'p',$,$,$,$,$,$);
#91=IFCORGANIZATION($,'o',$,$,$);
#92=IFCPERSONANDORGANIZATION(#90,#91,$);
#93=IFCAPPLICATION(#91,'1','a','a');
#94=IFCOWNERHISTORY(#92,#93,$,.ADDED.,$,$,$,0);
#95=IFCOWNERHISTORY(#92,#93,$,.ADDED.,$,$,$,1);
ENDSEC;
END-ISO-10303-21;
`;

async function open(text: string) {
  const store: IfcDataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor((id, live = view, owner = id) => extractPropertiesOnDemand(store, id, live, owner));
  view.setQuantityExtractor((id, live) => extractQuantitiesOnDemand(store, id, live));
  return { store, view, editor: new StoreEditor(store, view) };
}
type Session = Awaited<ReturnType<typeof open>>;

const save = ({ store, view }: Session, options: Partial<StepExportOptions> = {}): string =>
  new TextDecoder().decode(new StepExporter(store, view).export({ schema: 'IFC2X3', applyMutations: true, ...options }).content);

/** Every set of an element, with its value. */
const setsOf = ({ view }: Session, id: number): string[] => [
  ...view.getForEntity(id).map(set => `${set.name}=${set.properties.map(p => String(p.value)).join('+')}`),
  ...view.getQuantitiesForEntity(id).map(set => `${set.name}=${set.quantities.map(q => String(q.value)).join('+')}`),
].sort();

/** The values of an element's property sets, set by set, in the order a reader meets them. */
const values = ({ view }: Session, id: number): string[] => view.getForEntity(id).map(set => set.properties.map(p => String(p.value)).join());

interface Relation { id: number; guid: string; related: number[]; set: string }
const relations = (text: string): Relation[] =>
  [...text.matchAll(/^#(\d+)=IFCRELDEFINESBYPROPERTIES\('([^']*)',[^,]*,[^,]*,[^,]*,\(([^)]*)\),(.*)\);$/gm)].map(m => ({
    id: Number(m[1]), guid: m[2], related: m[3].split(',').map(ref => Number(ref.slice(1))), set: m[4],
  }));
const kept = (id: number, related: number[], set: number): Relation => ({ id, guid: guid(id), related, set: `#${set}` });

/** The file is whole, names each set once and each element once per set, and gives every element `expected`. */
async function expectValid(text: string, expected: Record<number, string[]>): Promise<Relation[]> {
  const rels = relations(text);
  expect(new Set(rels.map(r => r.set)).size, 'each set is named by one relation').toBe(rels.length);
  for (const { related, set } of rels) {
    expect(set).toMatch(/^#\d+$/);
    expect(new Set(related).size, `an element is listed once for ${set}`).toBe(related.length);
  }
  expect(new Set(rels.map(r => r.guid)).size, 'GlobalIds are unique').toBe(rels.length);
  const written = new Set([...text.matchAll(/^#(\d+)=/gm)].map(m => Number(m[1])));
  const named = [...text.replace(/'(?:[^']|'')*'/g, '').matchAll(/[(,]#(\d+)/g)].map(m => Number(m[1]));
  expect(named.filter(id => !written.has(id)), 'references to records that are not in the file').toEqual([]);
  const file = await open(text);
  for (const [id, sets] of Object.entries(expected)) expect(setsOf(file, Number(id)), `wall #${id}`).toEqual(sets);
  return rels;
}

/** A copy of a wall as `duplicateInStore` writes it: a wall and one relation of its own per set. */
function addCopy({ editor }: Session, n: number, sets: number[]): { wall: number; rels: number[] } {
  const wall = editor.addEntity('IfcWall', [guid(n), null, 'Copy', null, null, null, null, null, null]).expressId;
  return {
    wall,
    rels: sets.map((set, i) => editor.addEntity('IfcRelDefinesByProperties', [guid(n + 1 + i), null, null, null, [`#${wall}`], `#${set}`]).expressId),
  };
}

const [A, B, Q] = ['A=a', 'B=b', 'Q=5'];

describe.each(['IFC4', 'IFC4X3'] as const)('#14635 an %s session saved as IFC2X3', schema => {
  it('a copy joins the relation of its source, and the source schema keeps both', async () => {
    const s = await open(model(schema, rel(20, [1, 2], [11]), rel(21, [1], [15])));
    const { wall, rels } = addCopy(s, 500, [11, 15]);
    const second = addCopy(s, 600, [11]);
    const written = await expectValid(save(s), { 1: [A, Q], 2: [A], [wall]: [A, Q], [second.wall]: [A], 3: [] });
    expect(written).toEqual([kept(20, [1, 2, wall, second.wall], 11), kept(21, [1, wall], 15)]);

    const own = save(s, { schema });
    expect(own).toContain(rel(20, [1, 2], [11]));
    expect(relations(own).map(r => r.id)).toEqual([20, 21, ...rels, ...second.rels]);
  });

  it('an opened file with two relations to one set: the first in the file keeps it, whatever its number', async () => {
    const lines = [rel(20, [1, 2], [11]), rel(21, [3], [11])];
    for (const [order, expected] of [[lines, kept(20, [1, 2, 3], 11)], [[...lines].reverse(), kept(21, [3, 1, 2], 11)]] as const) {
      const s = await open(model(schema, ...order));
      const text = new TextDecoder().decode(new StepExporter(s.store).export({ schema: 'IFC2X3' }).content);
      expect(await expectValid(text, { 1: [A], 2: [A], 3: [A], 4: [] })).toEqual([expected]);
    }
  });

  it('relations out of number order: the sets of an element keep their order, and an edit by name its set', async () => {
    // Both sets are called `A`. The file has #40 (a), #30 (b), #20 (a): by number #20 would take `a` and move it behind `b`.
    const text = model(schema, rel(40, [1, 3], [11]), rel(30, [1], [13]), rel(20, [2], [11])).replace("'B',$,(#12)", "'A',$,(#12)");
    const source = await open(text);
    expect(values(source, 1)).toEqual(['a', 'b']);
    const saved = save(source);
    expect(await expectValid(saved, { 1: [A, 'A=b'], 2: [A], 3: [A] })).toEqual([kept(40, [1, 3, 2], 11), kept(30, [1], 13)]);
    const file = await open(saved);
    expect(values(file, 1)).toEqual(['a', 'b']);
    file.view.setProperty(1, 'A', 'N', 'x');
    expect(values(file, 1)).toEqual(['x', 'b']);
  });

  it('settles created relations and checks swaps in overlay order (#15532)', async () => {
    const s = await open(model(schema).replace("'B',$,(#12)", "'A',$,(#12)"));
    // Wall #2 alone reads b before a. By number both walls would read a before b.
    for (const [id, wall, set] of [[103, 1, 11], [101, 1, 13], [102, 2, 13], [100, 2, 11]] as const) {
      s.view.restoreNewEntity({ expressId: id, type: 'IfcRelDefinesByProperties',
        attributes: [guid(id), null, null, null, [`#${wall}`], `#${set}`] });
    }
    const { content, stats } = new StepExporter(s.store, s.view).export({ schema: 'IFC2X3', applyMutations: true });
    expect(relations(new TextDecoder().decode(content))).toEqual([kept(103, [1, 2], 11), kept(101, [1, 2], 13)]);
    expect(stats.warnings.filter(w => w.includes('changed places'))).toEqual([expect.stringContaining('changed places on #2.')]);
  });

  it('reports the edited GlobalId and OwnerHistory of a joined relation (#15532)', async () => {
    const s = await open(model(schema, rel(20, [1], [11]), rel(21, [2], [11])));
    s.view.setAttribute(21, 'GlobalId', guid(121));
    s.editor.setPositionalAttribute(21, 1, '#95');
    const { content, stats } = new StepExporter(s.store, s.view).export({ schema: 'IFC2X3', applyMutations: true });
    expect(relations(new TextDecoder().decode(content))).toEqual([kept(20, [1, 2], 11)]);
    expect(stats.warnings.filter(w => w.includes('was joined'))).toEqual([
      `IFC2X3 lets only one relation name a set, so #21 was joined with another relation. Its edited GlobalId "${guid(121)}" and OwnerHistory "#95" were not written.`,
    ]);
    // The viewer needs both edits when it translates the joined-relation warning (#14777).
    const dropped = stats.warningDetails?.filter(({ code }) => String(code) === 'relationEditDropped');
    expect(dropped).toMatchObject([{
      message: stats.warnings.find(w => w.includes('was joined')),
      params: { id: 21, edits: `GlobalId "${guid(121)}", OwnerHistory "#95"` },
    }]);
  });

  it('two sets with different names can change places', async () => {
    // Wall #2 names #13 first, so #20 takes it for wall #1 too, ahead of its set #11.
    const s = await open(model(schema, rel(20, [2], [13]), rel(30, [1], [11]), rel(40, [1], [13])));
    const { content, stats } = new StepExporter(s.store, s.view).export({ schema: 'IFC2X3', applyMutations: true });
    const saved = new TextDecoder().decode(content);
    expect(await expectValid(saved, { 1: [A, B], 2: [B] })).toEqual([kept(20, [2, 1], 13), kept(30, [1], 11)]);
    expect([values(s, 1), values(await open(saved), 1)]).toEqual([['a', 'b'], ['b', 'a']]);
    expect(stats.warnings.filter(w => w.includes('changed places'))).toEqual([]);
  });

  describe('#14834 two sets with one name', () => {
    const sameName = (...lines: string[]) => model(schema, ...lines).replace("'B',$,(#12)", "'A',$,(#12)");
    /** Save as IFC2X3 and hold the walls to the order the session reads. */
    const saveInOrder = async (text: string, walls: number[]) => {
      const s = await open(text);
      const { content, stats } = new StepExporter(s.store, s.view).export({ schema: 'IFC2X3', applyMutations: true });
      const saved = new TextDecoder().decode(content);
      const file = await open(saved);
      const swapped = walls.filter(id => values(file, id).join() !== values(s, id).join());
      const written = await expectValid(saved, Object.fromEntries(walls.map(id => [id, setsOf(s, id)])));
      return { file, written, swapped, warnings: stats.warnings.filter(w => w.includes('changed places')) };
    };

    it('a later relation takes the set over when that keeps the order', async () => {
      const { file, written, swapped, warnings } = await saveInOrder(sameName(rel(20, [2], [13]), rel(30, [1], [11]), rel(40, [1], [13])), [1, 2]);
      expect(written).toEqual([kept(30, [1], 11), kept(40, [2, 1], 13)]);
      expect([swapped, warnings]).toEqual([[], []]);
      file.view.setProperty(1, 'A', 'N', 'x');
      expect(values(file, 1)).toEqual(['x', 'b']);
    });

    it('a relation that names both, with other sets', async () => {
      const { written, swapped, warnings } = await saveInOrder(sameName(rel(20, [2], [13]), rel(30, [1, 3], [15, 11, 13]), rel(40, [4], [11])), [1, 2, 3, 4]);
      expect([swapped, warnings]).toEqual([[], []]);
      expect(written.map(r => r.set).sort()).toEqual(['#11', '#13', '#15']);
    });

    it('walls that carry them in opposite orders: one wall changes, and the message names it', async () => {
      const { written, swapped, warnings } = await saveInOrder(sameName(rel(20, [1], [11]), rel(21, [1], [13]), rel(22, [2], [13]), rel(23, [2], [11])), [1, 2]);
      expect(written).toEqual([kept(20, [1, 2], 11), kept(21, [1, 2], 13)]);
      expect(swapped).toEqual([2]);
      expect(warnings).toEqual(['IFC2X3 lets only one relation name a set, so the property sets named "A" changed places on #2. All of them were written, but an edit by that name can now reach a different one.']);
    });

    it('sets that have no solution do not stop the others', async () => {
      const more = [16, 17].map(id => `#${id}=IFCELEMENTQUANTITY('${guid(id)}',$,'R',$,$,(#14));`);
      const text = sameName(...more, rel(20, [1], [11]), rel(21, [1], [13]), rel(22, [2], [13]), rel(23, [2], [11]), rel(24, [4], [17]), rel(25, [3], [16]), rel(26, [3], [17]));
      const { written, warnings } = await saveInOrder(text, [1, 2, 3, 4]);
      expect(written).toEqual([kept(20, [1, 2], 11), kept(21, [1, 2], 13), kept(25, [3], 16), kept(26, [4, 3], 17)]);
      expect(warnings).toEqual([expect.stringContaining('the property sets named "A" changed places on #2.')]);
    });
  });

  it('says nothing about sets with one name that keep their order', async () => {
    const s = await open(model(schema, rel(20, [1], [11]), rel(30, [1], [13]), rel(40, [2], [13])).replace("'B',$,(#12)", "'A',$,(#12)"));
    addCopy(s, 500, [11, 13]);
    const { stats } = new StepExporter(s.store, s.view).export({ schema: 'IFC2X3', applyMutations: true });
    expect(stats.warnings.filter(w => w.includes('changed places'))).toEqual([]);
  });

  it('an edited Name or Description of a relation that goes is named in the message', async () => {
    const s = await open(model(schema, rel(20, [1], [11]), rel(21, [2], [11]), rel(22, [3], [11])).replace(`('${guid(22)}',$,$,$,`, `('${guid(22)}',$,'n','d',`));
    addCopy(s, 500, [11]);
    const warnings = () => new StepExporter(s.store, s.view).export({ schema: 'IFC2X3', applyMutations: true }).stats.warnings.filter(w => w.includes('was joined'));
    // Relation #22 has both in the file, and nobody edited them.
    expect(warnings()).toEqual([]);
    // #20 stays, so its Name is written.
    s.view.setAttribute(20, 'Name', 'kept');
    s.view.setAttribute(21, 'Name', 'mine');
    s.editor.setPositionalAttribute(22, 2, 'x');
    s.editor.setPositionalAttribute(22, 3, 'y');
    expect(warnings()).toEqual([
      'IFC2X3 lets only one relation name a set, so #21 was joined with another relation. Its edited Name "mine" was not written.',
      'IFC2X3 lets only one relation name a set, so #22 was joined with another relation. Its edited Name "x" and Description "y" were not written.',
    ]);
    // IFC2X3 requires an OwnerHistory, so the export fills in the one of the file.
    expect(save(s)).toContain(`#20=IFCRELDEFINESBYPROPERTIES('${guid(20)}',#94,'kept',$,`);
    // An edit that clears the value loses nothing, and neither does one taken back.
    s.view.removeAttributeMutation(21, 'Name');
    s.editor.setPositionalAttribute(22, 2, null);
    s.editor.setPositionalAttribute(22, 3, null);
    expect(warnings()).toEqual([]);
  });

  it('a reference in a comment gives no element a set', async () => {
    const commented = rel(21, [2], [11]).replace('(#2)', '(#2 /* formerly #3 */)');
    const s = await open(model(schema, rel(20, [1], [11]), commented));
    expect(await expectValid(save(s), { 1: [A], 2: [A], 3: [] })).toEqual([kept(20, [1, 2], 11)]);
    // The one left on the commented relation after an edit.
    const t = await open(model(schema, rel(20, [1], [11]), commented.replace('(#2 ', '(#2, #4 ')));
    t.view.setProperty(2, 'A', 'N', 'x');
    const written = await expectValid(save(t), { 1: [A], 2: ['A=x'], 3: [], 4: [A] });
    expect(written.find(r => r.set === '#11')).toEqual(kept(20, [1, 4], 11));
  });

  it.each([['a blank', ' '], ['a line break', '\n'], ['a comment', '/* the name, */']])('%s before the name of a set does not hide it from the message', async (_case, gap) => {
    const swaps = async (text: string) => {
      const s = await open(text);
      const { stats } = new StepExporter(s.store, s.view).export({ schema: 'IFC2X3', applyMutations: true });
      return stats.warnings.filter(w => w.includes('changed places'));
    };
    // Walls #1 and #2 carry the two sets in opposite orders.
    const pset = model(schema, rel(20, [1], [11]), rel(21, [1], [13]), rel(22, [2], [13]), rel(23, [2], [11]))
      .replace("$,'A',$,(#10)", `$,${gap}'A',$,(#10)`).replace("$,'B',$,(#12)", `$,${gap}'A',$,(#12)`);
    expect(pset.split(`${gap}'A'`)).toHaveLength(3);
    expect(await swaps(pset)).toEqual([expect.stringContaining('the property sets named "A" changed places on #2.')]);
    const other = `#16=IFCELEMENTQUANTITY('${guid(16)}',$,${gap}'Q',$,$,(#14));`;
    const qset = model(schema, other, rel(20, [1], [15]), rel(21, [1], [16]), rel(22, [2], [16]), rel(23, [2], [15])).replace("$,'Q'", `$,${gap}'Q'`);
    expect(await swaps(qset)).toEqual([expect.stringContaining('the quantity sets named "Q" changed places on #2.')]);
  });

  it('two quantity sets that got one name in the session are named in the message', async () => {
    const other = `#16=IFCELEMENTQUANTITY('${guid(16)}',$,'R',$,$,(#14));`;
    const s = await open(model(schema, other, rel(20, [1], [15]), rel(21, [1], [16]), rel(22, [2], [16]), rel(23, [2], [15])));
    const swaps = () => new StepExporter(s.store, s.view).export({ schema: 'IFC2X3', applyMutations: true }).stats.warnings.filter(w => w.includes('changed places'));
    expect(swaps()).toEqual([]);
    s.view.setAttribute(16, 'Name', 'Q');
    expect(swaps()).toEqual([expect.stringContaining('the quantity sets named "Q" changed places on #2.')]);
  });

  it('without the edits of the session, they change nothing about the relations or the message', async () => {
    const s = await open(model(schema, rel(20, [2], [13]), rel(30, [1], [11]), rel(40, [1], [13])));
    const hidden = { visibleOnly: true, hiddenEntityIds: new Set([5]) };
    const plain = new StepExporter(s.store).export({ schema: 'IFC2X3', ...hidden });
    // The session's line of #20 names the hidden wall #5, so it would be withheld.
    s.editor.setPositionalAttribute(20, 1, '#5');
    s.view.setAttribute(13, 'Name', 'A');
    const { content, stats } = new StepExporter(s.store, s.view).export({ schema: 'IFC2X3', applyMutations: false, ...hidden });
    const text = new TextDecoder().decode(content);
    expect(await expectValid(text, { 1: [A, B], 2: [B] })).toEqual(relations(new TextDecoder().decode(plain.content)));
    expect(stats.warnings.filter(w => w.includes('changed places'))).toEqual([]);
  });

  it('relations with several sets that overlap in part', async () => {
    const s = await open(model(schema, rel(20, [1, 2], [11, 13]), rel(21, [2, 3], [13, 15]), rel(22, [4], [15]), rel(23, [5], [11, 15])));
    const written = await expectValid(save(s), { 1: [A, B], 2: [A, B, Q], 3: [B, Q], 4: [Q], 5: [A, Q] });
    expect(written).toEqual([kept(20, [1, 2, 5], 11), kept(21, [1, 2, 3], 13), kept(22, [2, 3, 4, 5], 15)]);
  });

  it('a set no relation has left to name gets a new relation, the same on every export', async () => {
    const s = await open(model(schema, rel(20, [1], [11, 13, 15]), rel(21, [2], [11, 15])));
    const text = save(s);
    const written = await expectValid(text, { 1: [A, B, Q], 2: [A, Q] });
    expect(written).toEqual(expect.arrayContaining([kept(20, [1, 2], 11), kept(21, [1, 2], 15)]));
    expect(written).toHaveLength(3);
    expect(written.find(r => r.set === '#13')?.related).toEqual([1]);
    expect(relations(save(s))).toEqual(written);
  });

  it('an element listed twice is listed once', async () => {
    const s = await open(model(schema, rel(20, [1, 1, 2], [11]), rel(21, [2, 3, 3], [11]), rel(22, [4, 4], [13])));
    expect(await expectValid(save(s), { 1: [A], 2: [A], 3: [A], 4: [B] })).toEqual([kept(20, [1, 2, 3], 11), kept(22, [4], 13)]);
  });

  it('an edited element keeps its own set and does not get the shared one back', async () => {
    // #3 is on both relations.
    const s = await open(model(schema, rel(20, [1, 3], [11]), rel(21, [3, 4], [11])));
    s.view.setProperty(3, 'A', 'N', 'x');
    const written = await expectValid(save(s), { 1: [A], 3: ['A=x'], 4: [A] });
    expect(written.filter(r => r.set === '#11')).toEqual([kept(20, [1, 4], 11)]);
  });

  it('an edited copy keeps its own set', async () => {
    const s = await open(model(schema, rel(20, [1, 2], [11, 13])));
    const { wall } = addCopy(s, 500, [11, 13]);
    s.view.setProperty(1, 'B', 'N', 'x');
    const written = await expectValid(save(s), { 1: [A, 'B=x'], 2: [A, B], [wall]: [A, B] });
    expect(written.find(r => r.set === '#11')).toEqual(kept(20, [1, 2, wall], 11));
  });

  it.each(['by name', 'by GlobalId'])('a set detached %s does not come back', async how => {
    const s = await open(model(schema, rel(20, [1, 3], [11, 13]), rel(21, [3, 4], [11])));
    if (how === 'by name') s.view.deletePropertySet(3, 'A');
    else s.view.deletePropertySet(3, 'A', { globalId: guid(11) });
    const written = await expectValid(save(s), { 1: [A, B], 3: [B], 4: [A] });
    expect(written.find(r => r.set === '#11')).toEqual(kept(20, [1, 4], 11));
  });

  it('hidden and deleted elements leave the relation, the others stay', async () => {
    const text = model(schema, rel(20, [1, 2], [11]), rel(21, [3, 4], [11]));
    const s = await open(text);
    const hide = (...ids: number[]) => save(s, { visibleOnly: true, hiddenEntityIds: new Set(ids) });
    expect(await expectValid(hide(1, 4), { 2: [A], 3: [A] })).toEqual([kept(20, [2, 3], 11)]);
    // Nothing of #20 is left to write, so #21 keeps its own record.
    expect(await expectValid(hide(1, 2), { 3: [A], 4: [A] })).toEqual([kept(21, [3, 4], 11)]);
    s.editor.removeEntity(2);
    s.editor.removeEntity(3);
    expect(await expectValid(save(s), { 1: [A], 4: [A] })).toEqual([kept(20, [1, 4], 11)]);
  });

  it('a relation the export withholds does not take the elements of another with it', async () => {
    const s = await open(model(schema, rel(20, [1], [11], '#94'), rel(21, [2], [11], '#95'), rel(22, [3], [11], '#95')));
    s.editor.removeEntity(94);
    expect(await expectValid(save(s), { 2: [A], 3: [A] })).toEqual([kept(21, [2, 3], 11)]);
  });

  it('a delta brings together the relations it writes and leaves the source ones out', async () => {
    const s = await open(model(schema, rel(20, [1, 2], [11])));
    const first = addCopy(s, 500, [11]), second = addCopy(s, 600, [11, 13]);
    expect(relations(save(s, { deltaOnly: true }))).toEqual([
      { id: first.rels[0], guid: guid(501), related: [first.wall, second.wall], set: '#11' },
      { id: second.rels[1], guid: guid(602), related: [second.wall], set: '#13' },
    ]);
  });
});

it('#14635 an IFC2X3 file saved as IFC2X3 keeps the relations nobody edited', async () => {
  // No valid IFC2X3, and #21 lists #3 twice, but it is what the file says.
  const lines = [rel(20, [1, 2], [11]), rel(21, [3, 3], [11]), rel(22, [4], [11])];
  const s = await open(model('IFC2X3', ...lines));
  s.view.setAttribute(5, 'Name', 'renamed');
  const renamed = save(s);
  for (const line of lines) expect(renamed).toContain(line);

  s.view.setProperty(1, 'A', 'N', 'x');
  const edited = save(s);
  for (const line of lines.slice(1)) expect(edited).toContain(line);
  const file = await open(edited);
  expect([1, 2, 4].map(id => setsOf(file, id))).toEqual([['A=x'], [A], [A]]);
});

it('#14635 relations edited in an IFC2X3 session come together', async () => {
  const s = await open(model('IFC2X3', rel(20, [1], [11]), rel(21, [2], [11])));
  s.editor.setPositionalAttribute(20, 4, ['#1', '#3']);
  s.editor.setPositionalAttribute(21, 4, ['#2', '#4']);
  expect(await expectValid(save(s), { 1: [A], 2: [A], 3: [A], 4: [A] })).toEqual([kept(20, [1, 3, 2, 4], 11)]);
});

describe('the elements behind the messages about joined relations (#14968)', () => {
  const entries = ({ store, view }: Session, text: string) =>
    (new StepExporter(store, view).export({ schema: 'IFC2X3', applyMutations: true }).stats.recordWarnings ?? []).filter(({ message }) => message.includes(text));

  it('names every element whose sets changed places, also those the message only counts', async () => {
    const more = Array.from({ length: 11 }, (_, i) => 101 + i);
    const keep = Array.from({ length: 13 }, (_, i) => 201 + i);
    const walls = [...more, ...keep].map(id => `#${id}=IFCWALL('${guid(id)}',$,'W${id}',$,$,$,$,$,$);`);
    // More walls carry #13 before #11 than #11 before #13, so settleSetOrder keeps #13 first and #1 + `more` swap.
    const text = model('IFC4', ...walls, rel(20, keep, [13]), rel(25, keep, [11]), rel(30, [1, ...more], [11]), rel(40, [1, ...more], [13])).replace("'B',$,(#12)", "'A',$,(#12)");
    const swapped = entries(await open(text), 'changed places');
    expect(swapped.map(({ recordId }) => recordId)).toEqual([1, ...more]);
    expect(swapped[0].message).toContain('#109 and 2 more.');
    expect(swapped.every(({ elementGroup }) => elementGroup === true), 'marked as a line about a group').toBe(true);
  });

  it('names the elements of a joined relation, not the relation, which is not in the file', async () => {
    const s = await open(model('IFC4', rel(20, [1], [11]), rel(21, [2, 3], [11])));
    s.view.setAttribute(21, 'Name', 'mine');
    const joined = entries(s, 'was joined');
    expect(joined.map(({ recordId }) => recordId)).toEqual([2, 3]);
    // The message is about the relation, so it is not one about a group of elements.
    expect(joined.some(entry => 'elementGroup' in entry)).toBe(false);
  });
});
