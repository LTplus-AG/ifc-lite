/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A selective detach hides one of several same-named sets. A copy or a split
 * piece must keep the others, and the original must keep its GlobalIds. */

import { describe, expect, it } from 'vitest';
import { IfcParser, extractPredefinedPropertySetNames, extractPropertiesOnDemand, extractQuantitiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { PropertyValueType } from '@ifc-lite/data';
import { MutablePropertyView, StoreEditor, recordCompoundMutation, undoRecordedMutationOperations } from '@ifc-lite/mutations';
import { StepExporter } from '@ifc-lite/export';
import { copyProductInStore, createCopyContext } from './copy-product.js';
import { cloneElementMetadata } from './edit/metadata-clone.js';

const GOOD = '1DDDDDDDDDDDDDDDDDDDDD', JUNK = '1HHHHHHHHHHHHHHHHHHHHH';
const NAME = { property: 'Pset_WallCommon', quantity: 'Qto_WallBaseQuantities' };
type Kind = keyof typeof NAME;

function model(kind: Kind, extra = ''): Uint8Array {
  const member = (id: number, value: number) => kind === 'property'
    ? `#${id}=IFCPROPERTYSINGLEVALUE('Rating',$,IFCREAL(${value}.),$);` : `#${id}=IFCQUANTITYCOUNT('Rating',$,$,${value}.);`;
  const set = (id: number, guid: string, ref: number) => kind === 'property'
    ? `#${id}=IFCPROPERTYSET('${guid}',$,'${NAME.property}',$,(#${ref}));` : `#${id}=IFCELEMENTQUANTITY('${guid}',$,'${NAME.quantity}',$,$,(#${ref}));`;
  return new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#50=IFCPROJECT('0PPPPPPPPPPPPPPPPPPPPP',$,'P',$,$,$,$,(#55),#56);
#51=IFCSITE('0SSSSSSSSSSSSSSSSSSSSS',$,'S',$,$,#60,$,$,.ELEMENT.,$,$,$,$,$);
#52=IFCBUILDING('0QQQQQQQQQQQQQQQQQQQQQ',$,'B',$,$,#61,$,$,.ELEMENT.,$,$,$);
#53=IFCBUILDINGSTOREY('0RRRRRRRRRRRRRRRRRRRRR',$,'L',$,$,#62,$,$,.ELEMENT.,0.);
#55=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#64,$);
#56=IFCUNITASSIGNMENT((#57));
#57=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#60=IFCLOCALPLACEMENT($,#64);
#61=IFCLOCALPLACEMENT(#60,#64);
#62=IFCLOCALPLACEMENT(#61,#64);
#63=IFCLOCALPLACEMENT(#62,#64);
#64=IFCAXIS2PLACEMENT3D(#65,$,$);
#65=IFCCARTESIANPOINT((0.,0.,0.));
#70=IFCRELAGGREGATES('0TTTTTTTTTTTTTTTTTTTTT',$,$,$,#50,(#51));
#71=IFCRELAGGREGATES('0UUUUUUUUUUUUUUUUUUUUU',$,$,$,#51,(#52));
#72=IFCRELAGGREGATES('0VVVVVVVVVVVVVVVVVVVVV',$,$,$,#52,(#53));
#73=IFCRELCONTAINEDINSPATIALSTRUCTURE('0WWWWWWWWWWWWWWWWWWWWW',$,$,$,(#1,#2),#53);
#1=IFCWALL('1AAAAAAAAAAAAAAAAAAAAA',$,'Wall A',$,$,#63,$,$,.STANDARD.);
#2=IFCWALL('1BBBBBBBBBBBBBBBBBBBBB',$,'Wall B',$,$,#63,$,$,.STANDARD.);
${member(10, 60)}
${set(12, GOOD, 10)}
#13=IFCRELDEFINESBYPROPERTIES('1EEEEEEEEEEEEEEEEEEEEE',$,$,$,(#1),#12);
${member(30, 1)}
${set(32, JUNK, 30)}
#33=IFCRELDEFINESBYPROPERTIES('1IIIIIIIIIIIIIIIIIIIII',$,$,$,(#1),#32);
${extra}ENDSEC;
END-ISO-10303-21;
`);
}

const parse = (bytes: Uint8Array): Promise<IfcDataStore> => new IfcParser().parseColumnar(
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, { disableWorkerScan: true });
const row = (set: { globalId?: string; properties?: { value: unknown }[]; quantities?: { value: unknown }[] }) =>
  [set.globalId, ...(set.properties ?? set.quantities ?? []).map(member => member.value)];
const inFile = (store: IfcDataStore, kind: Kind, id: number) =>
  (kind === 'property' ? extractPropertiesOnDemand(store, id) : extractQuantitiesOnDemand(store, id)).map(row);

async function detachedWall(kind: Kind, globalId: string, extra?: string) {
  const store = await parse(model(kind, extra));
  const journal = new MutablePropertyView(null, 'm');
  // Recorded without an extractor, as an unmatched selector reaches a view.
  if (kind === 'property') journal.deletePropertySet(1, NAME[kind], { globalId });
  else journal.deleteQuantitySet(1, NAME[kind], { globalId });
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor((id, current, occurrence) => extractPropertiesOnDemand(store, id, current, occurrence));
  view.setQuantityExtractor((id, current) => extractQuantitiesOnDemand(store, id, current));
  view.setPredefinedSetNames((id, occurrence, current = view) => extractPredefinedPropertySetNames(store, id, current, occurrence));
  view.importMutations(journal.exportMutations());
  const editor = new StoreEditor(store, view);
  const inView = (id: number) => (kind === 'property' ? view.getForEntity(id) : view.getQuantitiesForEntity(id)).map(row);
  const save = () => parse(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content);
  return { store, view, editor, inView, save };
}

const cases = (['property', 'quantity'] as const).flatMap(kind => [
  { kind, globalId: JUNK, what: 'one matching set', kept: [[GOOD, 60]] },
  { kind, globalId: '1ZZZZZZZZZZZZZZZZZZZZZ', what: 'no set', kept: [[GOOD, 60], [JUNK, 1]] },
]);

describe('elements derived from a wall with a selective detach (#14560)', () => {
  it.each(cases)('keeps the $kind sets of the wall itself when the detach matches $what', async ({ kind, globalId, kept }) => {
    const { save } = await detachedWall(kind, globalId);
    expect(inFile(await save(), kind, 1)).toEqual(kept);
  });

  it.each(cases)('copies the remaining $kind sets when the detach matches $what', async ({ kind, globalId, kept }) => {
    const { store, view, editor, inView, save } = await detachedWall(kind, globalId);
    const { copyId } = copyProductInStore(createCopyContext(store, editor), 1);
    const saved = await save();
    expect(inFile(saved, kind, 1)).toEqual(kept);
    expect(inFile(saved, kind, copyId).map(set => set[1])).toEqual(kept.map(set => set[1]));
    // The viewer reads a copy through its source, which still lists the detached set.
    view.setEntityAlias(copyId, 1);
    expect(inView(copyId).map(set => set[1])).toEqual(kept.map(set => set[1]));
    expect(inFile(await save(), kind, copyId).map(set => set[1])).toEqual(kept.map(set => set[1]));
  });

  it.each(cases)('carries the remaining $kind sets to a split piece when the detach matches $what', async ({ kind, globalId, kept }) => {
    const { store, view, editor, save } = await detachedWall(kind, globalId);
    cloneElementMetadata(store, view, editor, 1, [2]);
    const saved = await save();
    expect(inFile(saved, kind, 1)).toEqual(kept);
    // A piece shares one set per name, the first the wall still has.
    expect(inFile(saved, kind, 2)).toEqual(kept.slice(0, 1));
  });

  it.each(['property', 'quantity'] as const)('still drops every %s set when the name is deleted without a GlobalId', async kind => {
    const store = await parse(model(kind));
    const view = new MutablePropertyView(null, 'm');
    view.setOnDemandExtractor((id, current, occurrence) => extractPropertiesOnDemand(store, id, current, occurrence));
    view.setQuantityExtractor((id, current) => extractQuantitiesOnDemand(store, id, current));
    if (kind === 'property') view.deletePropertySet(1, NAME[kind]);
    else view.deleteQuantitySet(1, NAME[kind]);
    const editor = new StoreEditor(store, view);
    const { copyId } = copyProductInStore(createCopyContext(store, editor), 1);
    cloneElementMetadata(store, view, editor, 1, [2]);
    view.setEntityAlias(copyId, 1);
    const saved = await parse(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content);
    for (const id of [1, 2, copyId]) expect(inFile(saved, kind, id)).toEqual([]);
    expect(kind === 'property' ? view.getForEntity(copyId) : view.getQuantitiesForEntity(copyId)).toEqual([]);
  });

  it('copies an edit of the remaining set as well', async () => {
    const { store, view, editor, save } = await detachedWall('property', JUNK);
    view.setProperty(1, NAME.property, 'Rating', 90, PropertyValueType.Real);
    const { copyId } = copyProductInStore(createCopyContext(store, editor), 1);
    cloneElementMetadata(store, view, editor, 1, [2]);
    const saved = await save();
    for (const id of [1, 2, copyId]) expect(inFile(saved, 'property', id).map(set => set[1])).toEqual([90]);
  });

  it.each(['property', 'quantity'] as const)('undoes a copy together with its %s detach, and keeps the detach of the wall', async kind => {
    const { store, view, inView } = await detachedWall(kind, JUNK);
    const before = view.getMutations(), changes = view.getEffectiveChanges();
    recordCompoundMutation(view, draft => copyProductInStore(createCopyContext(store, new StoreEditor(store, draft)), 1));
    undoRecordedMutationOperations(view, 1, () => { throw new Error('Expected one compound undo'); });
    expect(view.getMutations()).toEqual(before);
    expect(view.getEffectiveChanges()).toEqual(changes);
    expect(inView(1)).toEqual([[GOOD, 60]]);
  });

  it('still copies and splits an element that has a predefined set of the detached name', async () => {
    const { store, view, editor, save } = await detachedWall('property', JUNK, `#40=IFCDOORLININGPROPERTIES('1JJJJJJJJJJJJJJJJJJJJJ',$,'${NAME.property}',$,0.05,$,$,$,$,$,$,$,$,$,$,$,$);
#43=IFCRELDEFINESBYPROPERTIES('1KKKKKKKKKKKKKKKKKKKKK',$,$,$,(#1),#40);
`);
    const { copyId } = copyProductInStore(createCopyContext(store, editor), 1);
    cloneElementMetadata(store, view, editor, 1, [2]);
    const saved = await save();
    for (const id of [1, 2, copyId]) expect(inFile(saved, 'property', id)).toContainEqual([GOOD, 60]);
    for (const id of [1, 2, copyId]) expect(inFile(saved, 'property', id).flat()).not.toContain(JUNK);
  });

  // Exported before the reader could tell which sets are predefined, such a detach never applies (#14584).
  it.each([['with values', '0.05'], ['without any value', '$']])('keeps a predefined set %s that a replayed detach names', async (_what, depth) => {
    const LINING = '1JJJJJJJJJJJJJJJJJJJJJ';
    const { store, view, editor, save } = await detachedWall('property', LINING, `#40=IFCDOORLININGPROPERTIES('${LINING}',$,'${NAME.property}',$,${depth},$,$,$,$,$,$,$,$,$,$,$,$);
#43=IFCRELDEFINESBYPROPERTIES('1KKKKKKKKKKKKKKKKKKKKK',$,$,$,(#1),#40);
`);
    const { copyId } = copyProductInStore(createCopyContext(store, editor), 1);
    cloneElementMetadata(store, view, editor, 1, [2]);
    const saved = await save();
    const names = (id: number) => extractPredefinedPropertySetNames(saved, id, new MutablePropertyView(null, 'saved'));
    expect({ wall: names(1), copy: names(copyId), piece: names(2) })
      .toEqual({ wall: [NAME.property], copy: [NAME.property], piece: [NAME.property] });
  });

  it('does not list a predefined set of a type as deleted when a replayed detach names it', async () => {
    const LINING = '1JJJJJJJJJJJJJJJJJJJJJ';
    const store = await parse(model('property', `#40=IFCDOORLININGPROPERTIES('${LINING}',$,'Lining',$,0.05,$,$,$,$,$,$,$,$,$,$,$,$);
#41=IFCDOORTYPE('1LLLLLLLLLLLLLLLLLLLLL',$,'Door',$,$,(#40),$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$);
`));
    const journal = new MutablePropertyView(null, 'm');
    journal.deletePropertySet(41, 'Lining', { globalId: LINING });
    const view = new MutablePropertyView(null, 'm');
    view.setOnDemandExtractor((id, current, occurrence) => extractPropertiesOnDemand(store, id, current, occurrence));
    view.importMutations(journal.exportMutations());
    expect(view.getForEntity(41).map(set => set.name)).toEqual(['Lining']);
    expect(view.getEffectiveChanges()).toEqual([]);
  });

  it.each((['property', 'quantity'] as const).flatMap(kind => ['position', 'name'].flatMap(by => [
    { kind, by, moved: true }, { kind, by, moved: false }])))(
    'copies and splits after a kept $kind set took over the detached GlobalId (edited by $by, detached set renumbered: $moved)', async ({ kind, by, moved }) => {
      const { store, view, editor, inView, save } = await detachedWall(kind, JUNK);
      const setGlobalId = (id: number, guid: string) => by === 'name'
        ? view.setAttribute(id, 'GlobalId', guid) : editor.setPositionalAttribute(id, 0, guid);
      if (moved) setGlobalId(32, '1XXXXXXXXXXXXXXXXXXXXX');
      setGlobalId(12, JUNK);
      const { copyId } = copyProductInStore(createCopyContext(store, editor), 1);
      cloneElementMetadata(store, view, editor, 1, [2]);
      const saved = await save();
      for (const id of [1, 2, copyId]) expect(inFile(saved, kind, id).map(set => set[1])).toEqual([60]);
      if (!moved) return; // Two sets with one GlobalId: the mask cannot tell them apart.
      view.setEntityAlias(copyId, 1);
      expect(inView(copyId).map(set => set[1])).toEqual([60]);
    });

  it.each((['property', 'quantity'] as const).flatMap(kind => ['', '  '].flatMap(blank => ['position', 'name'].map(by => ({ kind, blank, by })))))(
    'copies and splits after the detached $kind set lost its GlobalId ("$blank", edited by $by)', async ({ kind, blank, by }) => {
      const { store, view, editor, inView, save } = await detachedWall(kind, JUNK);
      if (by === 'name') view.setAttribute(32, 'GlobalId', blank); else editor.setPositionalAttribute(32, 0, blank);
      const { copyId } = copyProductInStore(createCopyContext(store, editor), 1);
      cloneElementMetadata(store, view, editor, 1, [2]);
      const saved = await save();
      for (const id of [1, 2, copyId]) expect(inFile(saved, kind, id).map(set => set[1])).toEqual([60]);
      view.setEntityAlias(copyId, 1);
      expect(inView(copyId).map(set => set[1])).toEqual([60]);
    });

  it('hides the detached property set on a piece that shares a relation listing both sets', async () => {
    const { store, view, editor, inView } = await detachedWall('property', JUNK);
    editor.setPositionalAttribute(13, 5, ['#12', '#32']);
    editor.removeEntity(33);
    cloneElementMetadata(store, view, editor, 1, [2]);
    expect(inView(1)).toEqual([[GOOD, 60]]);
    expect(inView(2)).toEqual([[GOOD, 60]]);
  });
});
