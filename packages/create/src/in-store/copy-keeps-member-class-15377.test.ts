/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A copy of an element with one edited property keeps the other members of that set as the file has them (#15377). */

import { describe, expect, it } from 'vitest';
import { PropertyValueType } from '@ifc-lite/data';
import { StepExporter } from '@ifc-lite/export';
import { MutablePropertyView, StoreEditor, recordCompoundMutation, undoRecordedMutationOperations } from '@ifc-lite/mutations';
import { IfcParser, extractPropertiesOnDemand } from '@ifc-lite/parser';
import { copyBatchInStore } from './copy-batch.js';

const WALL = 20, SET = 'Pset_Own';
const FILE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,$,#9);
#9=IFCUNITASSIGNMENT((#10));
#10=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#20=IFCWALL('2Z2BGIG3j5fRzbeoRb82L1',$,'Wall',$,$,#100,$,$,$);
#30=IFCPROPERTYSINGLEVALUE('Note',$,IFCLABEL('before'),$);
#31=IFCPROPERTYLISTVALUE('Layers',$,(IFCLABEL('p'),IFCLABEL('q')),$);
#34=IFCPROPERTYBOUNDEDVALUE('Range',$,IFCREAL(2.),IFCREAL(1.),$,$);
#35=IFCPROPERTYTABLEVALUE('Curve',$,(IFCREAL(1.),IFCREAL(2.)),(IFCREAL(10.),IFCREAL(20.)),$,$,$,$);
#40=IFCPROPERTYSET('3wkd_mjInDCfOthy7w_A60',$,'${SET}',$,(#30,#31,#34,#35));
#41=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1M1',$,$,$,(#20),#40);
#100=IFCLOCALPLACEMENT($,#101);
#101=IFCAXIS2PLACEMENT3D(#102,$,$);
#102=IFCCARTESIANPOINT((0.,0.,0.));
ENDSEC;
END-ISO-10303-21;`;

const parse = (bytes: Uint8Array) => new IfcParser().parseColumnar(bytes.slice().buffer as ArrayBuffer, { disableWorkerScan: true });
type Store = Awaited<ReturnType<typeof parse>>;
const members = (store: Store, id: number) => {
  const sets = extractPropertiesOnDemand(store, id).filter(set => set.name === SET);
  expect(sets).toHaveLength(1);
  return sets[0].properties;
};
/** What the edit view reads the saved sets through: the file alone, or the file with the session's own relations. */
const BASES = ['file', 'session'] as const;

async function open(base: typeof BASES[number], file = FILE) {
  const store = await parse(new TextEncoder().encode(file)), view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor(base === 'file' ? id => extractPropertiesOnDemand(store, id)
    : (id, current = view, occurrence = id) => extractPropertiesOnDemand(store, id, current, occurrence));
  const copy = (id: number) => recordCompoundMutation(view, draft =>
    copyBatchInStore(store, new StoreEditor(store, draft), [id], [{ offset: [0, 3, 0] }])[0].copyId);
  const save = async () => parse(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content);
  const shown = (id: number) => view.getForEntity(id).filter(set => set.name === SET)
    .map(set => set.properties.map(({ name, value }) => [name, value]));
  return { store, view, copy, save, shown };
}

describe.each(BASES)('a copy beside an edited property (%s base)', base => {
  it('keeps a bounded, a list and a table value, and so does a copy of the copy', async () => {
    const { store, view, copy, save, shown } = await open(base);
    view.setProperty(WALL, SET, 'Note', 'after', PropertyValueType.Label);
    const first = copy(WALL), second = copy(first), saved = await save();
    const untouched = members(store, WALL).filter(({ name }) => name !== 'Note');
    expect(untouched.map(({ name, value }) => [name, value])).toContainEqual(['Range', '2 [1 – 2]']);
    for (const id of [WALL, first, second]) {
      expect(shown(id), `#${id} in the session`).toEqual(shown(WALL));
      const inFile = members(saved, id);
      expect(inFile.find(({ name }) => name === 'Note')?.value, `#${id}`).toBe('after');
      expect(inFile.filter(({ name }) => name !== 'Note'), `#${id}`).toEqual(untouched);
    }
  });

  it('keeps a deletion of the source, and takes a later edit of its own', async () => {
    const { store, view, copy, save } = await open(base);
    view.deleteProperty(WALL, SET, 'Layers');
    const added = copy(WALL);
    view.setProperty(added, SET, 'Note', 'on the copy', PropertyValueType.Label);
    const saved = await save(), notes = (id: number) => members(saved, id).map(({ name, value }) => [name, value]);
    const [range, curve] = ['Range', 'Curve'].map(name => [name, members(store, WALL).find(member => member.name === name)?.value]);
    expect(notes(WALL)).toEqual([['Note', 'before'], range, curve]);
    expect(notes(added)).toEqual([['Note', 'on the copy'], range, curve]);
  });

  it('keeps the unit of an edited value that has its own', async () => {
    const { store, view, copy, save, shown } = await open(base, FILE
      .replace('#20=', '#11=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n#20=')
      .replace('#40=', "#36=IFCPROPERTYSINGLEVALUE('Height',$,IFCLENGTHMEASURE(2500.),#11);\n#40=")
      .replace('#34,#35)', '#34,#35,#36)'));
    const height = (from: Store, id: number) => members(from, id).find(({ name }) => name === 'Height');
    expect(height(store, WALL)).toMatchObject({ value: 2500, unit: 'mm' });
    view.setProperty(WALL, SET, 'Height', 2600, PropertyValueType.Real);
    const first = copy(WALL), second = copy(first), saved = await save();
    for (const id of [WALL, first, second]) {
      expect(shown(id), `#${id} in the session`).toEqual(shown(WALL));
      expect(height(saved, id), `#${id}`).toMatchObject({ value: 2600, unit: 'mm' });
    }
  });

  it('is undone in one step', async () => {
    const { view, copy, save, shown } = await open(base);
    view.setProperty(WALL, SET, 'Note', 'after', PropertyValueType.Label);
    const before = view.getMutationCount(), changes = view.getEffectiveChanges(), added = copy(WALL);
    undoRecordedMutationOperations(view, 1, () => { throw new Error('The copy must undo as one step'); });
    expect(view.getMutationCount()).toBe(before);
    expect(view.getEffectiveChanges()).toEqual(changes);
    expect(shown(added)).toEqual([]);
    expect((await save()).entities.getTypeName(added)).toBe('Unknown');
  });
});
