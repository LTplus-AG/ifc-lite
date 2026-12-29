/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A replayed deletion by name deletes the ordinary sets of that name and never a
 * predefined one, on the element, in the saved file and on a copy (#14924). */
import { describe, expect, it } from 'vitest';
import { StepExporter } from '@ifc-lite/export';
import { MutablePropertyView, PARAMETER_VALUES_SET, StoreEditor } from '@ifc-lite/mutations';
import { IfcParser, extractPredefinedPropertySetNames, extractPropertiesOnDemand } from '@ifc-lite/parser';
import { copyBatchInStore } from './copy-batch.js';
import { copyProductInStore, createCopyContext } from './copy-product.js';
import { cloneElementMetadata } from './edit/metadata-clone.js';

const DOOR = 1, OTHER = 2, TYPE = 3, LINING = 10, ORDINARY = 12;
const SET = 'Panel', LINING_ID = '1DDDDDDDDDDDDDDDDDDDDD', ORDINARY_ID = '1HHHHHHHHHHHHHHHHHHHHH';
type Owner = 'element' | 'type';

/** The ordinary set shares the member name `LiningDepth` with the predefined one. */
const file = (owner: Owner) => new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#50=IFCPROJECT('0PPPPPPPPPPPPPPPPPPPPP',$,'P',$,$,$,$,(#55),#56);
#53=IFCBUILDINGSTOREY('0RRRRRRRRRRRRRRRRRRRRR',$,'L',$,$,#62,$,$,.ELEMENT.,0.);
#55=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#64,$);
#56=IFCUNITASSIGNMENT((#57));
#57=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#62=IFCLOCALPLACEMENT($,#64);
#63=IFCLOCALPLACEMENT(#62,#64);
#64=IFCAXIS2PLACEMENT3D(#65,$,$);
#65=IFCCARTESIANPOINT((0.,0.,0.));
#70=IFCRELAGGREGATES('0TTTTTTTTTTTTTTTTTTTTT',$,$,$,#50,(#53));
#73=IFCRELCONTAINEDINSPATIALSTRUCTURE('0WWWWWWWWWWWWWWWWWWWWW',$,$,$,(#1,#2),#53);
#1=IFCDOOR('1AAAAAAAAAAAAAAAAAAAAA',$,'Door A',$,$,#63,$,$,2.,1.,$,$,$);
#2=IFCDOOR('1BBBBBBBBBBBBBBBBBBBBB',$,'Door B',$,$,#63,$,$,2.,1.,$,$,$);
#3=IFCDOORTYPE('1CCCCCCCCCCCCCCCCCCCCC',$,'Type',$,$,${owner === 'type' ? `(#${LINING},#${ORDINARY})` : '$'},$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$);
#22=IFCRELDEFINESBYTYPE('1GGGGGGGGGGGGGGGGGGGGG',$,$,$,(#1),#3);
#${LINING}=IFCDOORLININGPROPERTIES('${LINING_ID}',$,'${SET}',$,0.1,$,$,$,$,$,$,$,$,$,$,$,$);
#11=IFCPROPERTYSINGLEVALUE('LiningDepth',$,IFCLABEL('x'),$);
#${ORDINARY}=IFCPROPERTYSET('${ORDINARY_ID}',$,'${SET}',$,(#11));
${owner === 'element' ? `#20=IFCRELDEFINESBYPROPERTIES('1EEEEEEEEEEEEEEEEEEEEE',$,$,$,(#1),#${LINING});
#21=IFCRELDEFINESBYPROPERTIES('1FFFFFFFFFFFFFFFFFFFFF',$,$,$,(#1),#${ORDINARY});` : ''}
ENDSEC;
END-ISO-10303-21;
`);

const parse = (bytes: Uint8Array) => new IfcParser().parseColumnar(new Uint8Array(bytes).buffer, { disableWorkerScan: true });
type Store = Awaited<ReturnType<typeof parse>>;

function installReader(store: Store, view: MutablePropertyView): void {
  view.setOnDemandExtractor((id, current = view, occurrence = id) => extractPropertiesOnDemand(store, id, current, occurrence));
  view.setPredefinedSetNames((id, occurrence, current = view) => extractPredefinedPropertySetNames(store, id, current, occurrence));
}

/** Recorded by a reader that listed no predefined set, as before #12518. */
function journal(owner: number): string {
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor(id => id === owner
    ? [{ name: SET, globalId: ORDINARY_ID, properties: [{ name: 'LiningDepth', type: 0, value: 'x' }] }] : []);
  view.deletePropertySet(owner, SET);
  return view.exportMutations();
}

async function replayed(owner: Owner) {
  const store = await parse(file(owner)), view = new MutablePropertyView(null, 'm');
  view.importMutations(journal(owner === 'type' ? TYPE : DOOR));
  installReader(store, view);
  return { store, view, editor: new StoreEditor(store, view) };
}

const save = (store: Store, view: MutablePropertyView): string => {
  const { content } = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
  return typeof content === 'string' ? content : new TextDecoder().decode(content);
};
/** The class of every set that the element is related to in the saved file. */
const relatedSets = (text: string, id: number): string[] => {
  const classOf = new Map([...text.matchAll(/^#(\d+)=(\w+)\(/gm)].map(([, record, name]) => [record, name]));
  return [...text.matchAll(/^#\d+=IFCRELDEFINESBYPROPERTIES\([^(]*\(([^)]*)\),#(\d+)\);/gm)]
    .filter(([, objects]) => objects.split(',').includes(`#${id}`)).map(([, , set]) => classOf.get(set) ?? '').sort();
};
const typeSets = (text: string): string => /^#3=IFCDOORTYPE\([^(]*\(([^)]*)\)/m.exec(text)?.[1] ?? '';

describe('replaying a deletion by name beside a predefined set of the same name (#14924)', () => {
  it('keeps the predefined set of a type in the list and in the saved file', async () => {
    const { store, view } = await replayed('type');
    expect(view.getForEntity(TYPE).map(set => [set.globalId, set.predefined, set.properties.map(p => [p.name, p.value])]))
      .toEqual([[LINING_ID, true, [['LiningDepth', 0.1]]]]);
    expect(view.getPropertyValue(TYPE, SET, 'LiningDepth')).toBe(0.1);
    const text = save(store, view);
    expect(typeSets(text)).toBe(`#${LINING}`);
    expect(text).not.toContain(ORDINARY_ID);
  });

  it('keeps the predefined set of an element in the saved file', async () => {
    const { store, view } = await replayed('element');
    expect(view.getForEntity(DOOR)).toEqual([]);
    expect(relatedSets(save(store, view), DOOR)).toEqual(['IFCDOORLININGPROPERTIES']);
  });

  it.each<[string, (editor: StoreEditor, store: Store) => number]>([
    ['a copy', (editor, store) => copyProductInStore(createCopyContext(store, editor), DOOR).copyId],
    ['a copy in a batch', (editor, store) => copyBatchInStore(store, editor, [DOOR], [{ offset: [0, 3, 0] }])[0].copyId],
    ['an element that takes over the metadata', (editor, store) => (cloneElementMetadata(store, editor.getMutationView(), editor, DOOR, [OTHER]), OTHER)],
  ])('keeps the predefined set on %s, without the deleted one', async (_what, copy) => {
    const { store, view, editor } = await replayed('element');
    const id = copy(editor, store), text = save(store, view);
    expect(relatedSets(text, id)).toEqual(['IFCDOORLININGPROPERTIES']);
    expect(relatedSets(text, DOOR)).toEqual(['IFCDOORLININGPROPERTIES']);
    expect(text).not.toContain(ORDINARY_ID);
    // A host reads the new element through its source, whose file still lists the ordinary set.
    view.setEntityAlias(id, DOOR);
    expect(view.getForEntity(id)).toEqual([]);
  });

  it('copies an element whose ordinary set lost its only member', async () => {
    const store = await parse(file('element')), view = new MutablePropertyView(null, 'm');
    installReader(store, view);
    view.deleteProperty(DOOR, SET, 'LiningDepth');
    const { copyId } = copyProductInStore(createCopyContext(store, new StoreEditor(store, view)), DOOR);
    expect(relatedSets(save(store, view), copyId)).toContain('IFCDOORLININGPROPERTIES');
  });

  it('keeps the predefined set of the type when an element of it is copied', async () => {
    const { store, view, editor } = await replayed('type');
    const { copyId } = copyProductInStore(createCopyContext(store, editor), DOOR);
    const text = save(store, view);
    expect(typeSets(text)).toBe(`#${LINING}`);
    expect(text).toMatch(new RegExp(`IFCRELDEFINESBYTYPE\\([^(]*\\([^)]*#${copyId}\\b[^)]*\\),#3\\)`));
  });

  it.each<[Owner, number]>([['element', DOOR], ['type', TYPE]])('changes nothing on the %s when the reader is installed before the import', async (owner, id) => {
    const store = await parse(file(owner)), view = new MutablePropertyView(null, 'm');
    installReader(store, view);
    const before = view.getForEntity(id);
    expect(() => view.importMutations(journal(id))).toThrow(/predefined property set/);
    expect(view.getForEntity(id)).toEqual(before);
    expect(view.hasChanges()).toBe(false);
    const text = save(store, view);
    expect(text).toContain(LINING_ID);
    expect(text).toContain(ORDINARY_ID);
  });
});

/** A session with the reader installed, as the viewer has it, and an import of its journal into another one. */
async function open(owner: Owner) {
  const store = await parse(file(owner)), view = new MutablePropertyView(null, 'm');
  installReader(store, view);
  return { store, view, editor: new StoreEditor(store, view) };
}
type Session = Awaited<ReturnType<typeof open>>;

async function importInto(owner: Owner, from: Session): Promise<Session> {
  const fresh = await open(owner);
  for (const entity of from.view.getNewEntities()) fresh.view.restoreNewEntity(structuredClone(entity));
  fresh.view.importMutations(from.view.exportMutations());
  return fresh;
}
const listed = ({ view }: Session, id: number) => view.getForEntity(id).map(set => [set.predefined ?? false, set.properties.map(p => p.value)]);
const deleteOrdinary = ({ view }: Session, id = DOOR) => { view.deletePropertySet(id, SET, { besidePredefined: true }); };

describe('the journal of a deletion beside a predefined set, imported with the reader installed (#14924)', () => {
  it.each<[string, Owner, (session: Session) => number]>([
    ['the deletion itself on an element', 'element', session => (deleteOrdinary(session), DOOR)],
    ['the deletion itself on a type', 'type', session => (deleteOrdinary(session, TYPE), TYPE)],
    ['a copy', 'element', session => (deleteOrdinary(session), copyProductInStore(createCopyContext(session.store, session.editor), DOOR).copyId)],
    ['metadata carried to another element', 'element', session => {
      deleteOrdinary(session);
      cloneElementMetadata(session.store, session.view, session.editor, DOOR, [OTHER]);
      return OTHER;
    }],
    ['a copy after the last member was deleted', 'element', session => {
      session.view.deleteProperty(DOOR, SET, 'LiningDepth');
      return copyProductInStore(createCopyContext(session.store, session.editor), DOOR).copyId;
    }],
  ])('gives the sets and the file of the session for %s, also when exported again', async (_what, owner, edit) => {
    const session = await open(owner), id = edit(session), source = owner === 'type' ? TYPE : DOOR;
    const sets = (text: string) => owner === 'type' ? typeSets(text) : [DOOR, id].map(element => relatedSets(text, element));
    const saved = sets(save(session.store, session.view));
    expect(JSON.stringify(saved)).toContain(owner === 'type' ? `#${LINING}` : 'IFCDOORLININGPROPERTIES');
    const once = await importInto(owner, session), twice = await importInto(owner, once);
    for (const replay of [once, twice]) {
      for (const element of [source, id]) expect(listed(replay, element)).toEqual(listed(session, element));
      expect(sets(save(replay.store, replay.view))).toEqual(saved);
      const marks = replay.view.getMutations().filter(row => row.type === 'DELETE_PROPERTY_SET').map(row => row.besidePredefined);
      expect(marks.length).toBeGreaterThan(0);
      expect(new Set(marks)).toEqual(new Set([true]));
    }
  });

  it('imports the journal of a copy that is read through its source', async () => {
    const session = await open('element');
    deleteOrdinary(session);
    const { copyId } = copyProductInStore(createCopyContext(session.store, session.editor), DOOR);
    const fresh = await open('element');
    for (const { view } of [session, fresh]) view.setEntityAlias(copyId, DOOR);
    for (const entity of session.view.getNewEntities()) fresh.view.restoreNewEntity(structuredClone(entity));
    fresh.view.importMutations(session.view.exportMutations());
    expect([listed(session, copyId), listed(fresh, copyId)]).toEqual([[], []]);
    expect(relatedSets(save(fresh.store, fresh.view), copyId)).toEqual(['IFCDOORLININGPROPERTIES']);
  });

  it.each<[Owner, number]>([['element', DOOR], ['type', TYPE]])('undoes and redoes the imported deletion on the %s', async (owner, id) => {
    const session = await open(owner), untouched = listed(session, id);
    deleteOrdinary(session, id);
    const replay = await importInto(owner, session), row = replay.view.getMutations().at(-1)!;
    const has = () => save(replay.store, replay.view).includes(ORDINARY_ID);
    expect(has()).toBe(false);
    replay.view.restoreSetOverlay(row.setOverlay!.before);
    expect([listed(replay, id), has(), replay.view.hasChanges()]).toEqual([untouched, true, false]);
    replay.view.restoreSetOverlay(row.setOverlay!.after);
    expect([listed(replay, id), has()]).toEqual([listed(session, id), false]);
  });
});

describe('metadata carried to an element with the read-only inputs of a parametric object (#14924)', () => {
  const inputs = (globalId = PARAMETER_VALUES_SET) => ({ name: PARAMETER_VALUES_SET, globalId, properties: [{ name: 'length', type: 0, value: 2 }] });
  /** Changes of the set, recorded before the view could know that it is read-only. */
  it.each<[string, (view: MutablePropertyView) => void]>([
    ['a changed value', view => { view.setProperty(DOOR, PARAMETER_VALUES_SET, 'length', 3); }],
    ['a deleted value', view => { view.deleteProperty(DOOR, PARAMETER_VALUES_SET, 'length'); }],
    ['the deleted set', view => { view.deletePropertySet(DOOR, PARAMETER_VALUES_SET); }],
  ])('keeps them as they are and carries the rest, when the source has %s', async (_what, change) => {
    const store = await parse(file('element')), early = new MutablePropertyView(null, 'm'), view = new MutablePropertyView(null, 'm');
    early.setOnDemandExtractor(id => id === DOOR ? [inputs('own-gid')] : []);
    change(early);
    early.setProperty(DOOR, 'Pset_Own', 'Mark', 'D1');
    view.importMutations(early.exportMutations());
    view.setOnDemandExtractor((id, current = view, occurrence = id) =>
      [...extractPropertiesOnDemand(store, id, current, occurrence), ...(id === DOOR || id === OTHER ? [inputs()] : [])]);
    const editor = new StoreEditor(store, view);
    cloneElementMetadata(store, view, editor, DOOR, [OTHER]);
    expect(view.getForEntity(OTHER).filter(set => set.name === PARAMETER_VALUES_SET).map(set => set.properties.map(p => [p.name, p.value]))).toEqual([[['length', 2]]]);
    expect(view.getPropertyValue(OTHER, 'Pset_Own', 'Mark')).toBe('D1');
    expect(view.getMutations().filter(row => row.entityId === OTHER && row.psetName === PARAMETER_VALUES_SET)).toEqual([]);
  });
});
