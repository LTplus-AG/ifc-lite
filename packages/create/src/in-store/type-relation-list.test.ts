/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
// #14448: a file may write RelatingType as a one-item list, `(#20)`. The parser links
// the element to that type, so an edit that reads the row again must find it too.
import { expect, it } from 'vitest';
import { RelationshipType } from '@ifc-lite/data';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { newStorey, exportText, parse } from './wall-join-mesh.oracle.js';
import { addWallToStore } from './wall.js';
import { addElementTypeToStore, assignTypeInStore } from './element-type.js';
import { copyBatchInStore } from './copy-batch.js';
import { mirrorElementsInStore } from './element-mirror.js';
import { addHostedDoorToStore } from './hosted-fill.js';
import { resolveHostAnchor } from './resolve-host.js';
import { readRelatedLists, resolveAuthoringAnchor } from './resolve-relations.js';

/** Exports the session with its one type row naming the type as `(#20)`, and opens it again. */
async function reopenListed(s: Awaited<ReturnType<typeof newStorey>>) {
  let listed = 0;
  const text = exportText(s).replace(/(=IFCRELDEFINESBYTYPE\([^;]*,)(#\d+)\);/g, (_, head: string, ref: string) => {
    listed++;
    return `${head}(${ref}));`;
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
async function open() {
  const s = await newStorey('IFC4');
  const walls = [1, 5].map(y => addWallToStore(s.editor, s.anchor, { Start: [2, y, 0], End: [8, y, 0], Thickness: .2, Height: 3 }).wallId);
  const anchor = resolveAuthoringAnchor(s.store, s.view);
  const { typeId: wallType } = addElementTypeToStore(s.editor, anchor, { Type: 'IfcWallType', Name: 'Shared', PredefinedType: 'STANDARD' });
  assignTypeInStore(s.editor, anchor, wallType, walls, []);
  const { store, view, editor, typesInFile } = await reopenListed(s);
  expect(store.relationships.getRelated(walls[0], RelationshipType.DefinesByType, 'inverse')).toEqual([wallType]);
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

it('gives a copied element the listed type of its source', async () => {
  const { store, editor, walls, wallType, typesInFile } = await open();
  const [copy] = copyBatchInStore(store, editor, [walls[0]], [{ offset: [0, 10, 0] }]);
  const typesOf = await typesInFile();
  expect(typesOf(copy.copyId)).toEqual([wallType]);
  expect(typesOf(walls[0])).toEqual([wallType]);
});

it('gives a mirrored door a mirrored type when its row lists the type', async () => {
  const s = await newStorey('IFC4');
  const { wallId } = addWallToStore(s.editor, s.anchor, { Start: [2, 1, 0], End: [8, 1, 0], Thickness: .2, Height: 3 });
  const doors = [1, 3].map(Offset => addHostedDoorToStore(s.editor, resolveHostAnchor(s.store, wallId, s.view),
    { Offset, Width: .9, Height: 2.1, OperationType: 'SINGLE_SWING_LEFT' }).fillingId);
  const anchor = resolveAuthoringAnchor(s.store, s.view);
  const { typeId } = addElementTypeToStore(s.editor, anchor,
    { Type: 'IfcDoorType', Name: 'Shared', PredefinedType: 'DOOR', OperationType: 'SINGLE_SWING_LEFT' });
  assignTypeInStore(s.editor, anchor, typeId, doors, []);
  const { store, editor, typesInFile } = await reopenListed(s);
  mirrorElementsInStore(store, editor, [wallId], { axis: [[0, 0], [0, 10]] });
  const typesOf = await typesInFile();
  expect(typesOf(doors[0])).toHaveLength(1);
  expect(typesOf(doors[0])).not.toEqual([typeId]);
  expect(typesOf(doors[1])).toEqual(typesOf(doors[0]));
});
