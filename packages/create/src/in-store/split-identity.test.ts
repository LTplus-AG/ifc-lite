/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14568: a new split piece carries what its source is called now, not what the file says. */

import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { Ifc5Exporter, StepExporter } from '@ifc-lite/export';
import { splitElementInStore, type ElementSplitCut } from './element-split.js';
import { addOrdinaryElementInStore, type OrdinaryInStoreElement } from './ordinary-element.js';
import { resolveSpatialAnchor } from './resolve-anchor.js';
import { readSplitSource } from './split-identity.js';

async function open(bytes: Uint8Array) {
  const store = await new IfcParser().parseColumnar(new Uint8Array(bytes).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  const save = () => new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content;
  return { store, view, editor: new StoreEditor(store, view), save };
}
/** What a fresh reader finds on `id` in the exported file. */
async function described(file: Uint8Array, id: number) {
  const { store, editor } = await open(file);
  return readSplitSource(store, editor, id)?.identity;
}
/** The record of `id` as the file holds it. */
const recordText = (file: Uint8Array, id: number) => new TextDecoder().decode(file).split('\n').find(line => line.startsWith(`#${id}=`));

const linear: ElementSplitCut = { kind: 'linear', distance: 2 }, area: ElementSplitCut = { kind: 'slab', a: [2, -10], b: [2, 10] };
const saved = { Name: 'File name', Description: 'File text', ObjectType: 'File type' };
const run = { ...saved, Tag: 'F-1', Start: [0, 5, 3] as [number, number, number], End: [8, 5, 3] as [number, number, number] };
const flat = { ...saved, Position: [0, 0, 0] as [number, number, number], Width: 8, Depth: 6 };
const elements: { element: OrdinaryInStoreElement; cut: ElementSplitCut; eighth: 'Tag' | 'LongName' }[] = [
  { element: { kind: 'wall', params: { ...run, Thickness: 0.2, Height: 3 } }, cut: { kind: 'wall', distance: 2 }, eighth: 'Tag' },
  { element: { kind: 'beam', params: { ...run, Width: 0.2, Height: 0.3 } }, cut: linear, eighth: 'Tag' },
  { element: { kind: 'member', params: { ...run, Width: 0.2, Height: 0.3 } }, cut: linear, eighth: 'Tag' },
  { element: { kind: 'column', params: { ...saved, Tag: 'F-1', Position: [0, 5, 0], Width: 0.3, Depth: 0.3, Height: 6 } }, cut: linear, eighth: 'Tag' },
  { element: { kind: 'slab', params: { ...flat, Tag: 'F-1', Thickness: 0.2 } }, cut: area, eighth: 'Tag' },
  { element: { kind: 'plate', params: { ...flat, Tag: 'F-1', Thickness: 0.2 } }, cut: area, eighth: 'Tag' },
  { element: { kind: 'space', params: { ...flat, LongName: 'F-1', Height: 3 } }, cut: area, eighth: 'LongName' },
];

async function savedElement(element: OrdinaryInStoreElement) {
  const first = await open(await readFile(new URL('../../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url)));
  const id = addOrdinaryElementInStore(first.editor, resolveSpatialAnchor(first.store, 42, first.view), element);
  return { ...await open(first.save()), id };
}

it.each(elements)('a split $element.kind carries the edited name, description, type and $eighth to both pieces', async ({ element, cut, eighth }) => {
  const { store, view, editor, id, save } = await savedElement(element);
  const now = { Name: 'Edited name', Description: 'Edited text', ObjectType: 'Edited type', [eighth]: 'E-2' };
  for (const [name, value] of Object.entries(now)) view.setAttribute(id, name, value);
  const { addedId } = splitElementInStore(store, editor, id, cut);
  const file = save();
  expect(await described(file, id)).toEqual(now);
  expect(await described(file, addedId)).toEqual(now);
});

it.each(elements)('a split $element.kind carries the unedited attributes from the file', async ({ element, cut, eighth }) => {
  const { store, editor, id, save } = await savedElement(element);
  const { addedId } = splitElementInStore(store, editor, id, cut);
  expect(await described(save(), addedId)).toEqual({ ...saved, [eighth]: 'F-1' });
});

// The writer reads these as a reference, an enumeration, a derived value and no value (#9876).
const tokenLike = ['#12', '.A.', '*', '$'];
const labelled = elements.filter(({ element }) => element.kind === 'wall' || element.kind === 'space');
const tokenCases = labelled.flatMap(row => tokenLike.map(text => ({ ...row, kind: row.element.kind, text })));

it.each(tokenCases)('a split $kind keeps the text $text from the file as text, also when the new piece is split again', async ({ element, cut, eighth, text }) => {
  const texts = { Name: text, Description: text, ObjectType: text, [eighth]: text };
  const { store, editor, id, save } = await savedElement({ ...element, params: { ...element.params, ...texts } } as OrdinaryInStoreElement);
  const first = splitElementInStore(store, editor, id, cut).addedId;
  const second = splitElementInStore(store, editor, first, cut.kind === 'slab' ? { kind: 'slab', a: [-10, 3], b: [20, 3] } : { ...cut, distance: 1 }).addedId;
  const file = save();
  for (const piece of [id, first, second]) {
    expect(await described(file, piece)).toEqual(texts);
    // Read back, a bare `*` or `.A.` looks like the text; the record tells them apart.
    expect(recordText(file, piece)).toContain(`,'${text}','${text}','${text}',#`);
  }
});

it.each(labelled)("a split $element.kind keeps the apostrophes of the name 'A' on the new piece, in STEP and IFC5", async ({ element, cut, eighth }) => {
  const text = "'A'", texts = { Name: text, Description: text, ObjectType: text, [eighth]: text };
  const { store, view, editor, id, save } = await savedElement({ ...element, params: { ...element.params, ...texts } } as OrdinaryInStoreElement);
  const { addedId } = splitElementInStore(store, editor, id, cut);
  expect(await described(save(), addedId)).toEqual(texts);
  const ifc5 = JSON.parse(new Ifc5Exporter(store, null, view).export({ onlyTreeEntities: false }).content) as { data: { path: string; attributes?: Record<string, unknown> }[] };
  const guid = String(editor.getNewEntity(addedId)?.attributes[0]);
  expect(ifc5.data.find(node => node.path.endsWith(guid))?.attributes).toMatchObject({ 'bsi::ifc::prop::Name': text, 'bsi::ifc::prop::Description': text });
});

// `$` as an edit clears the attribute, so it is no text to carry; the next test covers it.
it.each(tokenCases.filter(({ text }) => text !== '$'))('a split $kind carries the text $text typed in the session as text', async ({ element, cut, eighth, text }) => {
  const { store, view, editor, id, save } = await savedElement(element);
  const texts = { Name: text, Description: text, ObjectType: text, [eighth]: text };
  for (const [name, value] of Object.entries(texts)) view.setAttribute(id, name, value);
  const first = splitElementInStore(store, editor, id, cut).addedId;
  const second = splitElementInStore(store, editor, first, cut.kind === 'slab' ? { kind: 'slab', a: [-10, 3], b: [20, 3] } : { ...cut, distance: 1 }).addedId;
  const file = save();
  for (const piece of [first, second]) {
    expect(await described(file, piece)).toEqual(texts);
    expect(recordText(file, piece)).toContain(`,'${text}','${text}','${text}',#`);
  }
});

it.each(labelled)('a split $element.kind leaves an attribute cleared in the session empty on the new piece', async ({ element, cut, eighth }) => {
  const { store, view, editor, id, save } = await savedElement(element);
  for (const name of ['Description', eighth]) view.setAttribute(id, name, '$');
  editor.setPositionalAttribute(id, 4, '$');
  const { addedId } = splitElementInStore(store, editor, id, cut);
  const file = save();
  for (const piece of [id, addedId]) expect(await described(file, piece)).toEqual({ Name: saved.Name });
});
