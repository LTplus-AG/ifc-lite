/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
// #14448: a file may write RelatingType as a one-item list, `(#20)`. The parser links
// the element to that type, so an edit that reads the row again must find it too.
import { expect, it } from 'vitest';
import { RelationshipType } from '@ifc-lite/data';
import { generateIfcGuid } from '@ifc-lite/encoding';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { newStorey, exportText, parse } from './wall-join-mesh.oracle.js';
import { addWallToStore } from './wall.js';
import { addElementTypeToStore, assignTypeInStore } from './element-type.js';
import { copyBatchInStore } from './copy-batch.js';
import { mirrorElementsInStore } from './element-mirror.js';
import { addHostedDoorToStore } from './hosted-fill.js';
import { resolveHostAnchor } from './resolve-host.js';
import { addClassificationInStore, assignClassificationInStore } from './classification.js';
import { readRelatedLists, resolveAuthoringAnchor } from './resolve-relations.js';

/** Exports the session with its one relationship row naming its target as `(#20)`, or as `write` puts it, and opens it again. */
async function reopenListed(s: Awaited<ReturnType<typeof newStorey>>, write = (ref: string) => `(${ref})`, row = 'IFCRELDEFINESBYTYPE') {
  let listed = 0;
  const text = exportText(s).replace(new RegExp(`(=${row}\\([^;]*,)(#\\d+)\\);`, 'g'), (_, head: string, ref: string) => {
    listed++;
    return `${head}${write(ref)});`;
  });
  expect(listed).toBe(1);
  const store = await parse(text), view = new MutablePropertyView(null, 'reopened'), editor = new StoreEditor(store, view);
  const typesInFile = async () => {
    const saved = await parse(exportText({ store, view, schema: s.schema }));
    return (id: number) => saved.relationships.getRelated(id, RelationshipType.DefinesByType, 'inverse');
  };
  return { store, view, editor, typesInFile };
}

/** A reopened file whose two walls share a type written as a list. */
async function open(write?: (ref: string) => string) {
  const s = await newStorey('IFC4');
  const walls = [1, 5].map(y => addWallToStore(s.editor, s.anchor, { Start: [2, y, 0], End: [8, y, 0], Thickness: .2, Height: 3 }).wallId);
  const anchor = resolveAuthoringAnchor(s.store, s.view);
  const { typeId: wallType } = addElementTypeToStore(s.editor, anchor, { Type: 'IfcWallType', Name: 'Shared', PredefinedType: 'STANDARD' });
  assignTypeInStore(s.editor, anchor, wallType, walls, []);
  const { store, view, editor, typesInFile } = await reopenListed(s, write);
  expect(store.relationships.getRelated(walls[0], RelationshipType.DefinesByType, 'inverse')).toEqual(write ? [] : [wallType]);
  return { store, view, editor, walls, wallType, typesInFile };
}

it('moves an element out of a listed type when another type is assigned', async () => {
  const { store, view, editor, walls, wallType, typesInFile } = await open();
  const anchor = resolveAuthoringAnchor(store, view);
  const next = addElementTypeToStore(editor, anchor, { Type: 'IfcWallType', Name: 'Next', PredefinedType: 'STANDARD' }).typeId;
  assignTypeInStore(editor, anchor, next, [walls[0]], readRelatedLists(store, 'IfcRelDefinesByType', view));
  const typesOf = await typesInFile();
  expect(typesOf(walls[0])).toEqual([next]);
  expect(typesOf(walls[1])).toEqual([wallType]);
});

it.each([
  ['quoted text', (ref: string) => `('${ref}')`],
  ['a number', (ref: string) => `(${ref.slice(1)})`],
])('gives a wall its type in a new row when the present row lists %s', async (_name, write) => {
  const { store, view, editor, walls, wallType, typesInFile } = await open(write);
  assignTypeInStore(editor, resolveAuthoringAnchor(store, view), wallType, [walls[0]], readRelatedLists(store, 'IfcRelDefinesByType', view));
  const typesOf = await typesInFile();
  expect(typesOf(walls[0])).toEqual([wallType]);
});

it('gives a wall its type in a new row when the present row was edited to quoted text', async () => {
  const { store, view, editor, walls, wallType, typesInFile } = await open();
  const [row] = store.entityIndex.byType.get('IFCRELDEFINESBYTYPE')!;
  editor.setPositionalAttribute(row, 5, { literal: `#${wallType}` });
  assignTypeInStore(editor, resolveAuthoringAnchor(store, view), wallType, [walls[0]], readRelatedLists(store, 'IfcRelDefinesByType', view));
  const typesOf = await typesInFile();
  expect(typesOf(walls[0])).toEqual([wallType]);
});

it('saves an unedited row with its type still in the list', async () => {
  const { store, view, walls, wallType, typesInFile } = await open();
  expect(exportText({ store, view, schema: 'IFC4' })).toContain(`,(#${walls[0]},#${walls[1]}),(#${wallType}));`);
  const typesOf = await typesInFile();
  expect(walls.map(typesOf)).toEqual([[wallType], [wallType]]);
});

it('adds an element to the row that lists its classification', async () => {
  const s = await newStorey('IFC4');
  const walls = [1, 5].map(y => addWallToStore(s.editor, s.anchor, { Start: [2, y, 0], End: [8, y, 0], Thickness: .2, Height: 3 }).wallId);
  const reference = addClassificationInStore(s.store, s.editor, { System: 'Uniclass', Identification: 'EF_25', objects: [walls[0]] });
  const { store, editor, view } = await reopenListed(s, undefined, 'IFCRELASSOCIATESCLASSIFICATION');
  const row = assignClassificationInStore(store, editor, reference, [walls[1]]);
  expect(view.getNewEntities()).toEqual([]);
  expect(store.entityIndex.byType.get('IFCRELASSOCIATESCLASSIFICATION')).toEqual([row]);
  expect(exportText({ store, view, schema: s.schema })).toContain(`,(#${walls[0]},#${walls[1]}),(#${reference}));`);
});

it('gives a copied element the listed type of its source', async () => {
  const { store, editor, walls, wallType, typesInFile } = await open();
  const [copy] = copyBatchInStore(store, editor, [walls[0]], [{ offset: [0, 10, 0] }]);
  const typesOf = await typesInFile();
  expect(typesOf(copy.copyId)).toEqual([wallType]);
  expect(typesOf(walls[0])).toEqual([wallType]);
});

it.each([
  ['as a reference', (ref: string) => ref],
  ['in a list', (ref: string) => `(${ref})`],
])('gives a mirrored door a mirrored type when its row names the type %s', async (_name, write) => {
  const s = await newStorey('IFC4');
  const { wallId } = addWallToStore(s.editor, s.anchor, { Start: [2, 1, 0], End: [8, 1, 0], Thickness: .2, Height: 3 });
  const doors = [1, 3].map(Offset => addHostedDoorToStore(s.editor, resolveHostAnchor(s.store, wallId, s.view),
    { Offset, Width: .9, Height: 2.1, OperationType: 'SINGLE_SWING_LEFT' }).fillingId);
  const anchor = resolveAuthoringAnchor(s.store, s.view);
  const { typeId } = addElementTypeToStore(s.editor, anchor,
    { Type: 'IfcDoorType', Name: 'Shared', PredefinedType: 'DOOR', OperationType: 'SINGLE_SWING_LEFT' });
  const pset = s.editor.addEntity('IfcPropertySet', [generateIfcGuid(), null, 'Pset_DoorCommon', null, []]).expressId;
  const origin = s.editor.addEntity('IfcCartesianPoint', [[0, 0, 0]]).expressId;
  const placement = s.editor.addEntity('IfcAxis2Placement3D', [`#${origin}`, null, null]).expressId;
  const shape = s.editor.addEntity('IfcShapeRepresentation', [null, 'Body', 'MappedRepresentation', []]).expressId;
  const map = s.editor.addEntity('IfcRepresentationMap', [`#${placement}`, `#${shape}`]).expressId;
  s.editor.setPositionalAttribute(typeId, 5, [`#${pset}`]);
  s.editor.setPositionalAttribute(typeId, 6, [`#${map}`]);
  assignTypeInStore(s.editor, anchor, typeId, doors, []);
  const { store, view, editor, typesInFile } = await reopenListed(s, write);
  mirrorElementsInStore(store, editor, [wallId], { axis: [[0, 0], [0, 10]] });
  const text = exportText({ store, view, schema: 'IFC4' });
  // The new type differs from its original in GlobalId, name and hand, and in nothing else.
  const [original, mirrored, ...rest] = Array.from(text.matchAll(/=IFCDOORTYPE\('[^']*',(.*)\);/g), match => match[1]);
  expect(rest).toEqual([]);
  expect(original).toContain(`'Shared',$,$,(#${pset}),(#${map}),`);
  expect(original).toContain('.SINGLE_SWING_LEFT.');
  expect(mirrored).toBe(original.replace("'Shared'", "'Shared (mirrored)'").replace('.SINGLE_SWING_LEFT.', '.SINGLE_SWING_RIGHT.'));
  // References in the new records stay references, or the saved file has no owner and no members.
  expect(text).toMatch(/=IFCRELDEFINESBYTYPE\('[^']*',#\d+,\$,\$,\(#\d+,#\d+\),#\d+\);/);
  const typesOf = await typesInFile();
  expect(typesOf(doors[0])).toHaveLength(1);
  expect(typesOf(doors[0])).not.toEqual([typeId]);
  expect(typesOf(doors[1])).toEqual(typesOf(doors[0]));
});

// `[20]` is what a copied decoded row holds. It is saved as the number `(20)`, so it names no type.
it.each([
  ['an edited row', 'a number', (id: number) => [id], false],
  ['an added row', 'a number', (id: number) => [id], false],
  ['an edited row', 'a reference', (id: number) => [`#${id}`], true],
  ['an added row', 'a reference', (id: number) => [`#${id}`], true],
  // The export writes both as `#20`, which is how the parser reads them.
  ['an edited row', 'a reference with spaces', (id: number) => [` #${id} `], true],
  ['an added row', 'a reference with spaces', (id: number) => [` #${id} `], true],
  ['an edited row', 'a reference with a leading zero', (id: number) => [`#0${id}`], true],
  ['an added row', 'a reference with a leading zero', (id: number) => [`#0${id}`], true],
])('shows the same type before and after saving when %s lists %s', async (where, _name, list, linked) => {
  const s = await newStorey('IFC4');
  const [typed, untyped] = [1, 5].map(y => addWallToStore(s.editor, s.anchor, { Start: [2, y, 0], End: [8, y, 0], Thickness: .2, Height: 3 }).wallId);
  const anchor = resolveAuthoringAnchor(s.store, s.view);
  const [first, next] = ['First', 'Next'].map(Name => addElementTypeToStore(s.editor, anchor, { Type: 'IfcWallType', Name, PredefinedType: 'STANDARD' }).typeId);
  assignTypeInStore(s.editor, anchor, first, [typed], []);
  const { store, view, editor, typesInFile } = await reopenListed(s, ref => ref);
  const wall = where === 'an edited row' ? typed : untyped;
  if (wall === typed) editor.setPositionalAttribute(store.entityIndex.byType.get('IFCRELDEFINESBYTYPE')![0], 5, list(next));
  else editor.addEntity('IfcRelDefinesByType', [generateIfcGuid(), null, null, null, [`#${wall}`], list(next)]);
  const shown = readRelatedLists(store, 'IfcRelDefinesByType', view).filter(list => list.relatedIds.includes(wall));
  expect(shown.map(list => list.relatingId)).toEqual(linked ? [next] : []);
  expect(exportText({ store, view, schema: 'IFC4' })).toContain(`,(#${wall}),(${linked ? '#' : ''}${next}));`);
  expect((await typesInFile())(wall)).toEqual(linked ? [next] : []);
});
