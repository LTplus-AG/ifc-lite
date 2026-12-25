/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14583: copy, mirror and split of an element that shares ONE
 * `IfcRelDefinesByProperties` naming several sets with a neighbour. The saved
 * file holds for the source, the new element and the neighbour exactly the sets
 * the session shows, and every reference points to a record in the file.
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { StepExporter } from '@ifc-lite/export';
import { MutablePropertyView, StoreEditor, recordCompoundMutation, undoRecordedMutationOperations } from '@ifc-lite/mutations';
import { IfcParser, extractPredefinedPropertySetNames, extractPropertiesOnDemand } from '@ifc-lite/parser';
import { readFile } from 'node:fs/promises';
import { configureAuthoredQuantityReader } from './configure-authored-quantities.js';
import { copyBatchInStore } from './copy-batch.js';
import { mirrorElementsInStore } from './element-mirror.js';
import { splitElementInStore } from './element-split.js';
import { cloneElementMetadata } from './edit/metadata-clone.js';
import { addOrdinaryElementInStore } from './ordinary-element.js';
import { refId } from './host-geometry-frame.js';
import { AnchorEntityReader, resolveSpatialAnchor } from './resolve-anchor.js';
import { editFootprintRoofInStore } from './roof-footprint.js';
import { addRoofToStore } from './roof.js';

const A = '0000000000000000000A01', B = '0000000000000000000A02';

async function open(text: string) {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor((id, current = view, occurrence = id) => extractPropertiesOnDemand(store, id, current, occurrence));
  view.setPredefinedSetNames((id, occurrence, current = view) => extractPredefinedPropertySetNames(store, id, current, occurrence));
  configureAuthoredQuantityReader(store, view);
  const save = () => new TextDecoder().decode(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content);
  return { store, view, save };
}
type Session = Awaited<ReturnType<typeof open>>;

let wall: number, neighbour: number;
const files = {} as Record<'typed' | 'bare', string>;
beforeAll(async () => {
  const s = await open(await readFile(new URL('../../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url), 'utf8'));
  const editor = new StoreEditor(s.store, s.view);
  const add = (type: string, attributes: Parameters<StoreEditor['addEntity']>[1]) => `#${editor.addEntity(type, attributes).expressId}`;
  [wall, neighbour] = [5, 9].map(y => addOrdinaryElementInStore(editor, resolveSpatialAnchor(s.store, 42, s.view),
    { kind: 'wall', params: { Start: [0, y, 0], End: [8, y, 0], Thickness: .2, Height: 3 } }));
  const label = (name: string, value: string) => add('IfcPropertySingleValue', [name, null, { typed: { type: 'IfcLabel', value } }, null]);
  const layers = add('IfcPropertyListValue', ['Layers', null, ['p', 'q'].map(value => ({ typed: { type: 'IfcLabel', value } })), null]);
  const sets = [
    add('IfcPropertySet', [A, null, 'Pset_A', null, [label('Note', 'before'), label('Keep', 'kept'), layers]]),
    add('IfcPropertySet', [B, null, 'Pset_B', null, [label('Free', 'b')]]),
    add('IfcElementQuantity', ['0000000000000000000A03', null, 'Qto_C', null, null, [add('IfcQuantityCount', ['Pieces', null, null, 1])]]),
  ];
  const relation = add('IfcRelDefinesByProperties', ['0000000000000000000B00', null, null, null, [`#${wall}`, `#${neighbour}`], sets]);
  files.typed = s.save();
  const list = `(${sets.join(',')})`;
  expect(files.typed).toMatch(new RegExp(`^${relation}=`, 'm'));
  files.bare = files.typed.replace(`),IFCPROPERTYSETDEFINITIONSET(${list}));`, `),${list});`);
  expect(files.typed).not.toBe(files.bare);
}, 120_000);

/** Every property set of an element with its members, in a fixed order; two of one name both show. */
const properties = ({ view }: Session, id: number): string[] => view.getForEntity(id)
  .map(set => `${set.name}{${set.properties.map(p => `${p.name}=${String(p.value)}`).join()}}`).sort();
const quantities = ({ view }: Session, id: number): string[] => view.getQuantitiesForEntity(id)
  .map(set => `${set.name}{${set.quantities.map(q => `${q.name}=${q.value.toFixed(6)}`).join()}}`).sort();
const BASE = ['Pset_A{Note=before,Keep=kept,Layers=p, q}', 'Pset_B{Free=b}', 'Qto_C{Pieces=1.000000}'];

/** The file holds `expected` for each element, and the property sets the session
 * shows. A session derives a new element's base quantities instead of reading its
 * relations, so the quantities are compared for the elements of the opened file. */
async function expectSaved(s: Session, expected: Array<[id: number, sets: string[]]>): Promise<string> {
  const text = s.save();
  const bodies = new Map([...text.matchAll(/^#(\d+)=(.*);$/gm)].map(m => [Number(m[1]), m[2].replace(/'(?:[^']|'')*'/g, '')]));
  const dangling = [...bodies.values()].flatMap(body => [...body.matchAll(/#(\d+)/g)]).filter(m => !bodies.has(Number(m[1])));
  expect(dangling.map(m => m[0]), 'references to records that are not in the file').toEqual([]);
  const file = await open(text);
  for (const [id, sets] of expected) {
    expect([...properties(file, id), ...quantities(file, id).filter(set => set.startsWith('Qto_C'))], `#${id} in the file`).toEqual(sets);
    expect(properties(s, id), `#${id} in the session`).toEqual(properties(file, id));
    if (!s.view.getNewEntity(id)) expect(quantities(s, id), `#${id} in the session`).toEqual(quantities(file, id));
  }
  return text;
}

const OPERATIONS: Record<string, (s: Session) => number> = {
  copy: s => copyBatchInStore(s.store, new StoreEditor(s.store, s.view), [wall], [{ offset: [0, 3, 0] }])[0].copyId,
  // As the viewer copies: the copy also reads its source's sets.
  'aliased copy': s => {
    const copy = OPERATIONS.copy(s);
    s.view.setEntityAlias(copy, wall);
    return copy;
  },
  mirror: s => {
    const before = new Set(s.view.getNewEntities().map(entity => entity.expressId));
    mirrorElementsInStore(s.store, new StoreEditor(s.store, s.view), [wall], { axis: [[0, 0], [1, 0]], copy: true });
    return s.view.getNewEntities().find(entity => /^IfcWall/i.test(entity.type) && !before.has(entity.expressId))!.expressId;
  },
  split: s => splitElementInStore(s.store, new StoreEditor(s.store, s.view), wall, { kind: 'wall', distance: 2 }).addedId,
};
const EDITS: Record<string, { edit: (view: MutablePropertyView, id: number) => void; expected: string[] }> = {
  nothing: { edit: () => {}, expected: BASE },
  'an edited property': { edit: (view, id) => view.setProperty(id, 'Pset_A', 'Note', 'after'), expected: [BASE[0].replace('before', 'after'), BASE[1], BASE[2]] },
  'a deleted property': { edit: (view, id) => view.deleteProperty(id, 'Pset_A', 'Note'), expected: [BASE[0].replace('Note=before,', ''), BASE[1], BASE[2]] },
  'a deleted set': { edit: (view, id) => view.deletePropertySet(id, 'Pset_A'), expected: BASE.slice(1) },
  'a detached set': { edit: (view, id) => view.deletePropertySet(id, 'Pset_B', { globalId: B }), expected: [BASE[0], BASE[2]] },
  'an edited quantity': { edit: (view, id) => view.setQuantity(id, 'Qto_C', 'Pieces', 4), expected: [BASE[0], BASE[1], 'Qto_C{Pieces=4.000000}'] },
};

describe.each(['typed', 'bare'] as const)('#14583 one relation naming several sets (%s)', spelling => {
  for (const [operation, run] of Object.entries(OPERATIONS)) for (const [name, { edit, expected }] of Object.entries(EDITS)) {
    it(`${name}, then ${operation}`, async () => {
      const s = await open(files[spelling]);
      edit(s.view, wall);
      const added = run(s);
      const text = await expectSaved(s, [[wall, expected], [added, expected], [neighbour, BASE]]);
      expect(text).toContain("IFCPROPERTYLISTVALUE('Layers',$,(IFCLABEL('p'),IFCLABEL('q')),$)");
      expect(text).not.toMatch(/IFCPROPERTY\w+\('Layers',\$,IFC/);
    });

    if (name !== 'nothing') it(`${operation}, then ${name} on the new element`, async () => {
      const s = await open(files[spelling]);
      const added = run(s);
      edit(s.view, added);
      await expectSaved(s, [[wall, BASE], [added, expected], [neighbour, BASE]]);
    });
  }

  // Meets #14560: the detach names one set by GlobalId, so its namesake stays.
  for (const [operation, run] of Object.entries(OPERATIONS)) it(`one of two same-named sets detached, then ${operation}`, async () => {
    const s = await open(files[spelling].replace("'Pset_B'", "'Pset_A'"));
    s.view.deletePropertySet(wall, 'Pset_A', { globalId: B });
    const added = run(s), both = ['Pset_A{Free=b}', BASE[0], BASE[2]];
    await expectSaved(s, [[wall, [BASE[0], BASE[2]]], [added, [BASE[0], BASE[2]]], [neighbour, both]]);
  });

  it('undoing an edit and its copy restores the file', async () => {
    const s = await open(files[spelling]);
    const data = (text: string) => text.slice(text.indexOf('DATA;'));
    const before = data(s.save());
    recordCompoundMutation(s.view, draft => { draft.setProperty(wall, 'Pset_A', 'Note', 'after'); });
    recordCompoundMutation(s.view, draft => copyBatchInStore(s.store, new StoreEditor(s.store, draft), [wall], [{ offset: [0, 3, 0] }]));
    await expectSaved(s, [[wall, EDITS['an edited property'].expected], [neighbour, BASE]]);
    undoRecordedMutationOperations(s.view, 2, () => { throw new Error('Each step must undo as one'); });
    expect(data(s.save())).toBe(before);
  });

  it.each(['a deleted set', 'a detached set', 'an edited quantity'])('%s: carrying the sets over again adds nothing (#14648)', async name => {
    const s = await open(files[spelling]), { edit, expected } = EDITS[name];
    edit(s.view, wall);
    const added = OPERATIONS.copy(s), created = () => s.view.getNewEntities().map(entity => entity.expressId);
    const before = created(), saved = await expectSaved(s, [[wall, expected], [added, expected], [neighbour, BASE]]);
    for (const editor of [new StoreEditor(s.store, s.view), new StoreEditor(s.store, s.view)]) {
      expect(cloneElementMetadata(s.store, s.view, editor, wall, [added]).relationshipsTouched).toBe(0);
    }
    expect(created()).toEqual(before);
    const again = await expectSaved(s, [[wall, expected], [added, expected], [neighbour, BASE]]);
    expect(again.match(/IFCRELDEFINESBYPROPERTIES/g)).toEqual(saved.match(/IFCRELDEFINESBYPROPERTIES/g));
  });

  it('a deleted copy leaves the source and the neighbour whole', async () => {
    const s = await open(files[spelling]);
    const added = OPERATIONS.copy(s);
    s.view.setProperty(added, 'Pset_A', 'Note', 'after');
    s.view.deleteEntity(added);
    await expectSaved(s, [[wall, BASE], [neighbour, BASE]]);
  });
});

it.each(['typed', 'bare'] as const)('#14583 a roof plane that goes takes every set of its relation along (%s)', async spelling => {
  const authored = await open(files.bare), slope = Math.PI / 6;
  const editor = new StoreEditor(authored.store, authored.view);
  const { roofId } = addRoofToStore(editor, resolveSpatialAnchor(authored.store, 42, authored.view),
    { Position: [0, 0, 3], Width: 10, Depth: 8, Thickness: .25, EdgeSlopes: Array(4).fill(slope) });
  const planes = ({ store, view }: Session) => {
    const reader = new AnchorEntityReader(store, view);
    return [...reader.ids('IFCRELAGGREGATES')].map(id => reader.entity(id)!.attributes)
      .filter(a => refId(a[4]) === roofId).flatMap(a => (a[5] as unknown[]).map(refId));
  };
  const last = planes(authored).at(-1)!;
  const own = ['Pset_R1', 'Pset_R2'].map((name, i) => `#${editor.addEntity('IfcPropertySet', [`0000000000000000000C0${i}`, null, name, null, []]).expressId}`);
  editor.addEntity('IfcRelDefinesByProperties', ['0000000000000000000C09', null, null, null, [`#${last}`], own]);
  const list = `(${own.join(',')})`, text = authored.save();
  expect(text).toContain(`(#${last}),IFCPROPERTYSETDEFINITIONSET(${list}));`);

  const s = await open(spelling === 'typed' ? text : text.replace(`,IFCPROPERTYSETDEFINITIONSET(${list}));`, `,${list});`));
  editFootprintRoofInStore(s.store, new StoreEditor(s.store, s.view), roofId, { EdgeSlopes: [slope, 0, slope, 0] });
  expect(planes(s)).not.toContain(last);
  expect(s.save()).not.toContain("'Pset_R");
});
