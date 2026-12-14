/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12616: editing one value of a property set from the file regenerates the
 * set, and the copy keeps the GlobalId of the set it wholly replaces, and of
 * the relation when no element is left on it. A set or relation still written
 * for another element keeps its own GlobalId, and no GlobalId appears twice.
 * When two elements copy one set, the first copy keeps it. A merge bake keeps
 * none, so the edited set cannot unify onto another model's copy. An edited
 * quantity set does the same (#12656).
 */

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { IfcParser, extractPropertiesOnDemand, extractQuantitiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import type { RandomSource } from '@ifc-lite/encoding';
import { StepExporter } from './step-exporter.js';
import { MergedExporter } from './merged-exporter.js';

const WALL = 8;
const OTHER_WALL = 9;

const SOURCE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('f.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'P',$,$,$,$,$,$);
#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall A',$,$,$,$,$,$);
#9=IFCWALL('0OSuGGYUFyIf0LtE29OSuI',$,'Wall B',$,$,$,$,$,$);
#30=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('a'),$);
#31=IFCPROPERTYSINGLEVALUE('B',$,IFCLABEL('b'),$);
#32=IFCPROPERTYSET('1ownSetGlobalId0000001',$,'Pset_Own',$,(#30,#31));
#33=IFCRELDEFINESBYPROPERTIES('1ownRelGlobalId0000001',$,$,$,(#8),#32);
#40=IFCPROPERTYSINGLEVALUE('S',$,IFCLABEL('s'),$);
#41=IFCPROPERTYSET('2sharedSetGlobalId0001',$,'Pset_Shared',$,(#40));
#42=IFCRELDEFINESBYPROPERTIES('2sharedRelGlobalId0001',$,$,$,(#8,#9),#41);
#50=IFCPROPERTYSINGLEVALUE('T',$,IFCLABEL('t'),$);
#51=IFCPROPERTYSET('3twoRelSetGlobalId0001',$,'Pset_TwoRels',$,(#50));
#52=IFCRELDEFINESBYPROPERTIES('3twoRelRelAGlobalId001',$,$,$,(#8),#51);
#53=IFCRELDEFINESBYPROPERTIES('3twoRelRelBGlobalId001',$,$,$,(#9),#51);
#60=IFCPROPERTYSINGLEVALUE('D',$,IFCLABEL('d'),$);
#61=IFCPROPERTYSET('4dupSetGlobalId0000001',$,'Pset_Dup',$,(#60));
#62=IFCRELDEFINESBYPROPERTIES('4dupRelSharedGlobalId1',$,$,$,(#8,#9),#61);
#63=IFCRELDEFINESBYPROPERTIES('4dupRelOwnGlobalId0001',$,$,$,(#8),#61);
#70=IFCPROPERTYSINGLEVALUE('M',$,IFCLABEL('m'),$);
#71=IFCPROPERTYSET('6badRelSetGlobalId0001',$,'Pset_BadRel',$,(#70));
#72=IFCRELDEFINESBYPROPERTIES('not-a-global-id',$,$,$,(#8),#71);
#73=IFCRELDEFINESBYPROPERTIES('6badRelRelGoodGlobalId',$,$,$,(#8),#71);
ENDSEC;
END-ISO-10303-21;`;

const parse = (source: string): Promise<IfcDataStore> => new IfcParser().parseColumnar(
  new TextEncoder().encode(source).buffer as ArrayBuffer, { disableWorkerScan: true });

function editedView(store: IfcDataStore, edit: (view: MutablePropertyView) => void): MutablePropertyView {
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor((id: number) => extractPropertiesOnDemand(store, id));
  view.setQuantityExtractor((id: number) => extractQuantitiesOnDemand(store, id));
  edit(view);
  return view;
}

async function exportEdited(source: string, edit: (view: MutablePropertyView) => void, guidRandom?: RandomSource): Promise<string> {
  const store = await parse(source);
  const { content } = new StepExporter(store, editedView(store, edit)).export({ schema: 'IFC4', applyMutations: true, guidRandom });
  return new TextDecoder().decode(content);
}

/** Small deterministic PRNG, as in `anonymize-export.test.ts`. */
function seededRandom(seed: number): RandomSource {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

const recordsOf = (text: string, type: string, name?: string): string[] =>
  text.split('\n').filter((l) => l.includes(`=${type}(`) && (name === undefined || l.includes(`'${name}'`)));
const globalIdOf = (line: string | undefined): string | undefined => /^#\d+=IFC\w+\('([^']*)'/.exec(line ?? '')?.[1];
/** The relation that relates a set to `entity` alone. */
const relationOf = (text: string, setLine: string, entity: number): string | undefined => {
  const setId = /^#(\d+)=/.exec(setLine)![1];
  return recordsOf(text, 'IFCRELDEFINESBYPROPERTIES').find((l) => l.includes(`,(#${entity}),#${setId});`));
};
const expectNoGlobalIdTwice = (text: string): void => {
  const ids = text.split('\n').map((l) => /^#\d+=IFC\w+\('([0-9A-Za-z_$]{22})'/.exec(l)?.[1]).filter((g) => g !== undefined);
  expect(ids.length).toBeGreaterThan(0);
  expect(new Set(ids).size).toBe(ids.length);
};

const COPY_CASES = [['the original deleted', true], ['the original kept and edited too', false]] as const;

/**
 * #9296: a copy of `WALL` made this session, linked to source set #32, is a new
 * object, so the set regenerated on it gets new GlobalIds even when #32 is
 * withheld; the original, when kept and edited too, keeps `setGlobalId` and
 * `relGlobalId`.
 */
async function expectCopyGetsNewGlobalIds(deleteOriginal: boolean, c: {
  source: string;
  setType: string;
  setName: string;
  setGlobalId: string;
  relGlobalId: string;
  edit: (view: MutablePropertyView, id: number, value: number) => void;
}): Promise<void> {
  const store = await parse(c.source);
  const view = editedView(store, () => {});
  new StoreEditor(store, view); // sets the created-id watermark above the source ids
  const copy = view.createEntity('IfcWall', ['0copyWallGlobalId00001', null, 'Copy', null, null, null, null, null, null]).expressId;
  view.createEntity('IfcRelDefinesByProperties', ['0copyRelGlobalId000001', null, null, null, [`#${copy}`], '#32']);
  // The copy is edited first, so a missing guard would let it claim #32's GlobalIds before the original.
  c.edit(view, copy, 7);
  if (deleteOriginal) view.deleteEntity(WALL);
  else c.edit(view, WALL, 6);
  const text = new TextDecoder().decode(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content);
  const sets = recordsOf(text, c.setType, c.setName);
  // The copy's set is the one its relation names.
  const copySet = sets.find((set) => relationOf(text, set, copy) !== undefined);
  expect(copySet).toBeDefined();
  expect(globalIdOf(copySet)).not.toBe(c.setGlobalId);
  expect(globalIdOf(relationOf(text, copySet!, copy))).not.toBe(c.relGlobalId);
  if (deleteOriginal) {
    expect(sets).toHaveLength(1);
    expect(text).not.toContain(c.setGlobalId);
  } else {
    // The original is the same object: its edited set and relation keep their GlobalIds.
    const own = sets.find((set) => relationOf(text, set, WALL) !== undefined);
    expect(globalIdOf(own)).toBe(c.setGlobalId);
    expect(globalIdOf(relationOf(text, own!, WALL))).toBe(c.relGlobalId);
  }
  expectNoGlobalIdTwice(text);
}

describe('an edited property set keeps its GlobalId (#12616)', () => {
  it('a set and relation of this element alone keep theirs when one value is edited', async () => {
    const text = await exportEdited(SOURCE, (v) => v.setProperty(WALL, 'Pset_Own', 'A', 'changed', PropertyValueType.Label));
    expect(text).toContain("IFCLABEL('changed')");
    const [set] = recordsOf(text, 'IFCPROPERTYSET', 'Pset_Own');
    expect(globalIdOf(set)).toBe('1ownSetGlobalId0000001');
    expect(globalIdOf(relationOf(text, set, WALL))).toBe('1ownRelGlobalId0000001');
    expect(text).not.toContain('#32=IFCPROPERTYSET');
    expectNoGlobalIdTwice(text);
  });

  it.each(COPY_CASES)('a copy created this session gets new GlobalIds for the set it replaces, %s (#9296)', (_, deleteOriginal) =>
    expectCopyGetsNewGlobalIds(deleteOriginal, {
      source: SOURCE,
      setType: 'IFCPROPERTYSET',
      setName: 'Pset_Own',
      setGlobalId: '1ownSetGlobalId0000001',
      relGlobalId: '1ownRelGlobalId0000001',
      edit: (v, id, value) => v.setProperty(id, 'Pset_Own', 'A', String(value), PropertyValueType.Label),
    }));

  it('deleting one property keeps them too', async () => {
    const source = await parse(SOURCE);
    const text = await exportEdited(SOURCE, (v) => v.deleteProperty(WALL, 'Pset_Own', 'B'));
    const [set] = recordsOf(text, 'IFCPROPERTYSET', 'Pset_Own');
    expect(globalIdOf(set)).toBe('1ownSetGlobalId0000001');
    expect(globalIdOf(relationOf(text, set, WALL))).toBe('1ownRelGlobalId0000001');
    const reparsed = await parse(text);
    const walls = (reparsed.entityIndex.byType.get('IFCWALL') ?? [])
      .filter((id) => reparsed.entities.getGlobalId(id) === source.entities.getGlobalId(WALL));
    expect(walls).toHaveLength(1);
    const names = extractPropertiesOnDemand(reparsed, walls[0])
      .filter((pset) => pset.name === 'Pset_Own')
      .flatMap((pset) => pset.properties.map((prop) => prop.name));
    expect(names).toContain('A');
    expect(names).not.toContain('B');
  });

  it('a set still shared with another element stays as it was, and the copy gets new GlobalIds', async () => {
    const text = await exportEdited(SOURCE, (v) => v.setProperty(WALL, 'Pset_Shared', 'S', 'mine', PropertyValueType.Label));
    expect(text).toContain("#41=IFCPROPERTYSET('2sharedSetGlobalId0001'");
    expect(text).toContain("#42=IFCRELDEFINESBYPROPERTIES('2sharedRelGlobalId0001',$,$,$,(#9),#41);");
    const copy = recordsOf(text, 'IFCPROPERTYSET', 'Pset_Shared').find((l) => !l.startsWith('#41='))!;
    expect(globalIdOf(copy)).not.toBe('2sharedSetGlobalId0001');
    const copyRel = relationOf(text, copy, WALL);
    expect(copyRel).toBeDefined();
    expect(globalIdOf(copyRel)).not.toBe('2sharedRelGlobalId0001');
    expectNoGlobalIdTwice(text);
  });

  it('two elements editing one shared set: one copy keeps the GlobalIds, the other gets new ones', async () => {
    const text = await exportEdited(SOURCE, (v) => {
      v.setProperty(WALL, 'Pset_Shared', 'S', 'a', PropertyValueType.Label);
      v.setProperty(OTHER_WALL, 'Pset_Shared', 'S', 'b', PropertyValueType.Label);
    });
    const sets = recordsOf(text, 'IFCPROPERTYSET', 'Pset_Shared');
    expect(sets).toHaveLength(2);
    expect(sets.map(globalIdOf).filter((g) => g === '2sharedSetGlobalId0001')).toHaveLength(1);
    expect(text).not.toContain('#41=');
    expectNoGlobalIdTwice(text);
  });

  it('a set another relation still names keeps its GlobalId there, while this element\'s own relation keeps its', async () => {
    const text = await exportEdited(SOURCE, (v) => v.setProperty(WALL, 'Pset_TwoRels', 'T', 'x', PropertyValueType.Label));
    expect(text).toContain("#51=IFCPROPERTYSET('3twoRelSetGlobalId0001'");
    const copy = recordsOf(text, 'IFCPROPERTYSET', 'Pset_TwoRels').find((l) => !l.startsWith('#51='))!;
    expect(globalIdOf(copy)).not.toBe('3twoRelSetGlobalId0001');
    expect(globalIdOf(relationOf(text, copy, WALL))).toBe('3twoRelRelAGlobalId001');
    expectNoGlobalIdTwice(text);
  });

  it('of two relations naming the set, the one this element alone was on gives its GlobalId', async () => {
    const text = await exportEdited(SOURCE, (v) => v.setProperty(WALL, 'Pset_Dup', 'D', 'x', PropertyValueType.Label));
    expect(text).toContain("#61=IFCPROPERTYSET('4dupSetGlobalId0000001'");
    const copy = recordsOf(text, 'IFCPROPERTYSET', 'Pset_Dup').find((l) => !l.startsWith('#61='))!;
    expect(globalIdOf(relationOf(text, copy, WALL))).toBe('4dupRelOwnGlobalId0001');
    expectNoGlobalIdTwice(text);
  });

  it('a withheld relation with a malformed GlobalId gives way to the next one', async () => {
    const text = await exportEdited(SOURCE, (v) => v.setProperty(WALL, 'Pset_BadRel', 'M', 'x', PropertyValueType.Label));
    const [set] = recordsOf(text, 'IFCPROPERTYSET', 'Pset_BadRel');
    expect(set.startsWith('#71=')).toBe(false); // the regenerated copy
    expect(text).toContain("IFCLABEL('x')");
    expect(globalIdOf(set)).toBe('6badRelSetGlobalId0001');
    expect(globalIdOf(relationOf(text, set, WALL))).toBe('6badRelRelGoodGlobalId');
    expectNoGlobalIdTwice(text);
  });

  it.each(['pending', 'saved and reparsed'] as const)('merging a %s edit after the original keeps the edit', async (mode) => {
    const original = await parse(SOURCE);
    const edited = await parse(SOURCE);
    const view = editedView(edited, (v) => v.setProperty(WALL, 'Pset_Own', 'A', 'changed', PropertyValueType.Label));
    let dataStore = edited;
    let mutationView: MutablePropertyView | undefined = view;
    if (mode === 'saved and reparsed') {
      const saved = new TextDecoder().decode(new StepExporter(edited, view).export({
        schema: 'IFC4', applyMutations: true,
      }).content);
      const [set] = recordsOf(saved, 'IFCPROPERTYSET', 'Pset_Own');
      expect(globalIdOf(set)).toBe('1ownSetGlobalId0000001');
      expect(globalIdOf(relationOf(saved, set, WALL))).toBe('1ownRelGlobalId0000001');
      dataStore = await parse(saved);
      mutationView = undefined;
    }
    const { content } = await new MergedExporter([
      { id: 'a', name: 'A', dataStore: original },
      { id: 'b', name: 'B', dataStore, mutationView },
    ]).exportAsync({ schema: 'IFC4' });
    const merged = await parse(new TextDecoder().decode(content));
    const walls = (merged.entityIndex.byType.get('IFCWALL') ?? [])
      .filter((id) => merged.entities.getGlobalId(id) === original.entities.getGlobalId(WALL));
    expect(walls).toHaveLength(1);
    const values = extractPropertiesOnDemand(merged, walls[0])
      .filter((set) => set.name === 'Pset_Own')
      .flatMap((set) => set.properties.filter((prop) => prop.name === 'A').map((prop) => prop.value));
    expect(values).toContain('changed');
  });

  // The file was written by an export with the same seed, so its own draws are the kept set's GlobalIds.
  const addPset = (v: MutablePropertyView) => v.setProperty(WALL, 'Pset_New_B', 'Z', 'z', PropertyValueType.Label);
  const addQset = (v: MutablePropertyView) => v.setQuantity(WALL, 'Qto_New_B', 'Length', 2, QuantityType.Length);
  it.each([
    ['a new set on the same element', WALL, addPset, 'IFCPROPERTYSET'],
    ['a new set on an element written first', OTHER_WALL, addPset, 'IFCPROPERTYSET'],
    ['a new quantity set', WALL, addQset, 'IFCELEMENTQUANTITY'],
  ] as const)('a seeded export keeps an edited set\'s GlobalId and draws no copy of it for %s', async (_, host, add, addedType) => {
    const saved = await exportEdited(SOURCE, (v) => v.setProperty(host, 'Pset_New_A', 'X', 'x', PropertyValueType.Label), seededRandom(8453));
    const text = await exportEdited(saved, (v) => {
      v.setProperty(host, 'Pset_New_A', 'X', 'y', PropertyValueType.Label);
      add(v);
    }, seededRandom(8453));
    expect(text).toContain("IFCLABEL('y')");
    expect(globalIdOf(recordsOf(text, 'IFCPROPERTYSET', 'Pset_New_A')[0]))
      .toBe(globalIdOf(recordsOf(saved, 'IFCPROPERTYSET', 'Pset_New_A')[0]));
    expect(recordsOf(text, addedType).filter((l) => /'(Pset|Qto)_New_B'/.test(l))).toHaveLength(1);
    expectNoGlobalIdTwice(text);
  });

  it('a seeded export keeps an edited quantity set\'s GlobalId and draws no copy of it for a new set', async () => {
    const saved = await exportEdited(SOURCE, (v) => v.setQuantity(OTHER_WALL, 'Qto_New_A', 'Length', 1, QuantityType.Length), seededRandom(8453));
    const text = await exportEdited(saved, (v) => {
      v.setQuantity(OTHER_WALL, 'Qto_New_A', 'Length', 3, QuantityType.Length);
      addPset(v);
    }, seededRandom(8453));
    const [set] = recordsOf(text, 'IFCELEMENTQUANTITY', 'Qto_New_A');
    const [savedSet] = recordsOf(saved, 'IFCELEMENTQUANTITY', 'Qto_New_A');
    expect(globalIdOf(set)).toBe(globalIdOf(savedSet));
    expect(globalIdOf(relationOf(text, set, OTHER_WALL))).toBe(globalIdOf(relationOf(saved, savedSet, OTHER_WALL)));
    expect(recordsOf(text, 'IFCPROPERTYSET', 'Pset_New_B')).toHaveLength(1);
    expectNoGlobalIdTwice(text);
  });

  it('a merge of the edited model alone keeps the GlobalId, as nothing can unify with it', async () => {
    const store = await parse(SOURCE);
    const view = editedView(store, (v) => v.setProperty(WALL, 'Pset_Own', 'A', 'changed', PropertyValueType.Label));
    const { content } = await new MergedExporter([{ id: 'b', name: 'B', dataStore: store, mutationView: view }]).exportAsync({ schema: 'IFC4' });
    const [set] = recordsOf(new TextDecoder().decode(content), 'IFCPROPERTYSET', 'Pset_Own');
    expect(globalIdOf(set)).toBe('1ownSetGlobalId0000001');
  });

  it('deletePropertySet + createPropertySet keeps source GlobalId, Description, and withheldSourceGlobalIds without reusing deleted member units (#13362 code review round 20 finding 5)', async () => {
    const describedSource = SOURCE
      .replace("#30=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('a'),$);", "#20=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n#30=IFCPROPERTYSINGLEVALUE('A',$,IFCLENGTHMEASURE(10.),#20);")
      .replace("#32=IFCPROPERTYSET('1ownSetGlobalId0000001',$,'Pset_Own',$,(#30,#31));", "#32=IFCPROPERTYSET('1ownSetGlobalId0000001',$,'Pset_Own','Own description',(#30,#31));");
    const text = await exportEdited(describedSource, (v) => {
      v.deletePropertySet(WALL, 'Pset_Own');
      v.createPropertySet(WALL, 'Pset_Own', [{ name: 'A', value: 42, type: PropertyValueType.Real }]);
    });
    const [set] = recordsOf(text, 'IFCPROPERTYSET', 'Pset_Own');
    expect(set).toBeDefined();
    expect(globalIdOf(set)).toBe('1ownSetGlobalId0000001');
    expect(set).toContain("'Pset_Own','Own description',(");
    expect(globalIdOf(relationOf(text, set, WALL))).toBe('1ownRelGlobalId0000001');
    expect(text).toMatch(/IFCPROPERTYSINGLEVALUE\('A',\$,IFCREAL\(42\.?0*\),\$\)/);
    expect(text).not.toMatch(/IFCPROPERTYSINGLEVALUE\('A',[^;]*#20\)/);
    const reparsed = await parse(text);
    const wallOwn = extractPropertiesOnDemand(reparsed, WALL).filter((p) => p.name === 'Pset_Own');
    expect(wallOwn).toHaveLength(1);
    expect(wallOwn[0].properties).toHaveLength(1);
    expect(wallOwn[0].properties[0]).toMatchObject({ name: 'A', value: 42, type: PropertyValueType.Real });
    expect(wallOwn[0].properties[0].unit).toBeUndefined();
    expectNoGlobalIdTwice(text);

    // Seeded export keeps withheldSourceGlobalIds reserved for delete+recreate too.
    const saved = await exportEdited(SOURCE, (v) => v.setProperty(WALL, 'Pset_New_A', 'X', 'x', PropertyValueType.Label), seededRandom(8453));
    const seededText = await exportEdited(saved, (v) => {
      v.deletePropertySet(WALL, 'Pset_New_A');
      v.createPropertySet(WALL, 'Pset_New_A', [{ name: 'X', value: 'y', type: PropertyValueType.Label }]);
      addPset(v);
    }, seededRandom(8453));
    const savedGuid = globalIdOf(recordsOf(saved, 'IFCPROPERTYSET', 'Pset_New_A')[0]);
    expect(savedGuid).toMatch(/^[0-9A-Za-z_$]{22}$/);
    expect(globalIdOf(recordsOf(seededText, 'IFCPROPERTYSET', 'Pset_New_A')[0])).toBe(savedGuid);
    expect(recordsOf(seededText, 'IFCPROPERTYSET', 'Pset_New_B')).toHaveLength(1);
    expectNoGlobalIdTwice(seededText);
  });

  it('deletePropertySet + createPropertySet keeps source GlobalId and Description even alongside an unrelated rename on the entity (#13362 code review round 21 finding 1)', async () => {
    const describedSource = SOURCE
      .replace("#30=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('a'),$);", "#20=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n#30=IFCPROPERTYSINGLEVALUE('A',$,IFCLENGTHMEASURE(10.),#20);")
      .replace("#32=IFCPROPERTYSET('1ownSetGlobalId0000001',$,'Pset_Own',$,(#30,#31));", "#32=IFCPROPERTYSET('1ownSetGlobalId0000001',$,'Pset_Own','Own description',(#30,#31));")
      .replace('ENDSEC;\nEND-ISO', "#80=IFCPROPERTYSINGLEVALUE('X',$,IFCLABEL('x'),$);\n#81=IFCPROPERTYSET('7unrelatedQGlobalId001',$,'Q',$,(#80));\n#82=IFCRELDEFINESBYPROPERTIES('7unrelatedQRelGlobalId',$,$,$,(#8),#81);\nENDSEC;\nEND-ISO");
    const text = await exportEdited(describedSource, (v) => {
      v.renameProperty([WALL], { psetName: 'Q', propName: 'X' }, { psetName: 'Q', propName: 'Y' });
      v.deletePropertySet(WALL, 'Pset_Own');
      v.createPropertySet(WALL, 'Pset_Own', [{ name: 'A', value: 42, type: PropertyValueType.Real }]);
    });
    const [set] = recordsOf(text, 'IFCPROPERTYSET', 'Pset_Own');
    expect(set).toBeDefined();
    expect(globalIdOf(set)).toBe('1ownSetGlobalId0000001');
    expect(set).toContain("'Pset_Own','Own description',(");
    expect(globalIdOf(relationOf(text, set, WALL))).toBe('1ownRelGlobalId0000001');
    expect(text).toMatch(/IFCPROPERTYSINGLEVALUE\('A',\$,IFCREAL\(42\.?0*\),\$\)/);
    expect(text).not.toMatch(/IFCPROPERTYSINGLEVALUE\('A',[^;]*#20\)/);
    expect(text).not.toMatch(/^#30=/m);
    expect(text).not.toMatch(/^#31=/m);
    expect(text).toContain("IFCPROPERTYSINGLEVALUE('Y',$,IFCLABEL('x'),$)");
    const reparsed = await parse(text);
    const reparsedWall = extractPropertiesOnDemand(reparsed, WALL);
    const wallOwn = reparsedWall.filter((p) => p.name === 'Pset_Own');
    expect(wallOwn).toHaveLength(1);
    expect(wallOwn[0].properties).toHaveLength(1);
    expect(wallOwn[0].properties[0]).toMatchObject({ name: 'A', value: 42, type: PropertyValueType.Real });
    expect(wallOwn[0].properties[0].unit).toBeUndefined();
    expect(reparsedWall.find((p) => p.name === 'Q')?.properties).toMatchObject([{ name: 'Y', value: 'x' }]);
    expectNoGlobalIdTwice(text);
  });

  // The model the issue was reported on; fixtures are not committed (AGENTS.md).
  const FZK_HAUS = resolve(new URL('.', import.meta.url).pathname, '../../../tests/models/ara3d/AC20-FZK-Haus.ifc');
  it.skipIf(!existsSync(FZK_HAUS))('AC20-FZK-Haus (skipped without `pnpm fixtures`): wall #15042 keeps Pset_WallCommon\'s GlobalId when ThermalTransmittance is edited', async () => {
    const text = await exportEdited(readFileSync(FZK_HAUS, 'latin1'), (v) =>
      v.setProperty(15042, 'Pset_WallCommon', 'ThermalTransmittance', 8.5, PropertyValueType.Real));
    const set = recordsOf(text, 'IFCPROPERTYSET', 'Pset_WallCommon').find((l) => globalIdOf(l) === '0ujPvzz6NA66fLYKcu0IHg');
    expect(set).toBeDefined();
    expect(set).not.toMatch(/^#15079=/);
    expectNoGlobalIdTwice(text);
  });
});

const QTO_SOURCE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('f.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'P',$,$,$,$,$,$);
#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall A',$,$,$,$,$,$);
#9=IFCWALL('0OSuGGYUFyIf0LtE29OSuI',$,'Wall B',$,$,$,$,$,$);
#30=IFCQUANTITYLENGTH('Length',$,$,5.,$);
#31=IFCQUANTITYAREA('Area',$,$,12.,$);
#32=IFCELEMENTQUANTITY('1ownQsetGlobalId000001',$,'Qto_Own',$,$,(#30,#31));
#33=IFCRELDEFINESBYPROPERTIES('1ownQrelGlobalId000001',$,$,$,(#8),#32);
#40=IFCQUANTITYLENGTH('Height',$,$,3.,$);
#41=IFCELEMENTQUANTITY('2sharedQsetGlobalId001',$,'Qto_Shared',$,$,(#40));
#42=IFCRELDEFINESBYPROPERTIES('2sharedQrelGlobalId001',$,$,$,(#8,#9),#41);
ENDSEC;
END-ISO-10303-21;`;

describe('an edited quantity set keeps its GlobalId (#12656)', () => {
  it('a set and relation of this element alone keep theirs when one quantity is edited', async () => {
    const text = await exportEdited(QTO_SOURCE, (v) => v.setQuantity(WALL, 'Qto_Own', 'Length', 7, QuantityType.Length));
    const [set] = recordsOf(text, 'IFCELEMENTQUANTITY', 'Qto_Own');
    expect(set.startsWith('#32=')).toBe(false); // the regenerated copy
    expect(text).toMatch(/IFCQUANTITYLENGTH\('Length',\$,\$,7\./);
    expect(globalIdOf(set)).toBe('1ownQsetGlobalId000001');
    const rel = relationOf(text, set, WALL);
    expect(rel).toBeDefined();
    expect(globalIdOf(rel)).toBe('1ownQrelGlobalId000001');
    expectNoGlobalIdTwice(text);
  });

  it('deleting one quantity keeps them too', async () => {
    const text = await exportEdited(QTO_SOURCE, (v) => v.deleteQuantity(WALL, 'Qto_Own', 'Area'));
    const [set] = recordsOf(text, 'IFCELEMENTQUANTITY', 'Qto_Own');
    expect(set.startsWith('#32=')).toBe(false);
    // Quantities are written at new ids, so check what the set's one member is.
    const members = /,\(([^()]*)\)\);$/.exec(set)![1].split(',');
    expect(members).toHaveLength(1);
    expect(text).toContain(`${members[0]}=IFCQUANTITYLENGTH('Length'`);
    expect(globalIdOf(set)).toBe('1ownQsetGlobalId000001');
    expect(globalIdOf(relationOf(text, set, WALL))).toBe('1ownQrelGlobalId000001');
  });

  it('a set still shared with another element stays as it was, and the copy gets new GlobalIds', async () => {
    const text = await exportEdited(QTO_SOURCE, (v) => v.setQuantity(WALL, 'Qto_Shared', 'Height', 4, QuantityType.Length));
    expect(text).toContain("#41=IFCELEMENTQUANTITY('2sharedQsetGlobalId001'");
    expect(text).toContain("#42=IFCRELDEFINESBYPROPERTIES('2sharedQrelGlobalId001',$,$,$,(#9),#41);");
    const copy = recordsOf(text, 'IFCELEMENTQUANTITY', 'Qto_Shared').find((l) => !l.startsWith('#41='))!;
    expect(globalIdOf(copy)).not.toBe('2sharedQsetGlobalId001');
    const copyRel = relationOf(text, copy, WALL);
    expect(copyRel).toBeDefined();
    expect(globalIdOf(copyRel)).not.toBe('2sharedQrelGlobalId001');
    expectNoGlobalIdTwice(text);
  });

  it.each(COPY_CASES)('a copy created this session gets new GlobalIds for the quantity set it replaces, %s (#9296)', (_, deleteOriginal) =>
    expectCopyGetsNewGlobalIds(deleteOriginal, {
      source: QTO_SOURCE,
      setType: 'IFCELEMENTQUANTITY',
      setName: 'Qto_Own',
      setGlobalId: '1ownQsetGlobalId000001',
      relGlobalId: '1ownQrelGlobalId000001',
      edit: (v, id, value) => v.setQuantity(id, 'Qto_Own', 'Length', value, QuantityType.Length),
    }));

  it('merging the file with an edited copy of it keeps the edit', async () => {
    const original = await parse(QTO_SOURCE);
    const edited = await parse(QTO_SOURCE);
    const view = editedView(edited, (v) => v.setQuantity(WALL, 'Qto_Own', 'Length', 7, QuantityType.Length));
    const { content } = await new MergedExporter([
      { id: 'a', name: 'A', dataStore: original },
      { id: 'b', name: 'B', dataStore: edited, mutationView: view },
    ]).exportAsync({ schema: 'IFC4' });
    const merged = await parse(new TextDecoder().decode(content));
    const walls = (merged.entityIndex.byType.get('IFCWALL') ?? [])
      .filter((id) => merged.entities.getGlobalId(id) === original.entities.getGlobalId(WALL));
    expect(walls).toHaveLength(1);
    const values = extractQuantitiesOnDemand(merged, walls[0])
      .filter((set) => set.name === 'Qto_Own')
      .flatMap((set) => set.quantities.filter((q) => q.name === 'Length').map((q) => q.value));
    expect(values).toContain(7);
  });
});
