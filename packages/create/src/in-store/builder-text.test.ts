/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14568: the text a caller gives a new element is saved as that text, whatever it looks like. */

import { readFile } from 'node:fs/promises';
import { beforeAll, expect, it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { StepExporter } from '@ifc-lite/export';
import { addDoorToStore } from './door.js';
import { addWindowToStore } from './window.js';
import { addOpeningToStore } from './opening.js';
import { addWallToStore } from './wall.js';
import { resolveHostAnchor } from './resolve-host.js';
import { resolveSpatialAnchor } from './resolve-anchor.js';
import type { HostAnchor, SpatialAnchor } from './anchor.js';

let hello: Uint8Array;
beforeAll(async () => { hello = await readFile(new URL('../../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url)); });

type Add = (editor: StoreEditor, anchor: SpatialAnchor, host: HostAnchor) => number;
/** The STEP record of the element `add` creates. */
async function record(add: Add): Promise<string | undefined> {
  const store = await new IfcParser().parseColumnar(new Uint8Array(hello).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm'), editor = new StoreEditor(store, view);
  const id = add(editor, resolveSpatialAnchor(store, 42, view), resolveHostAnchor(store, 1222, view));
  const file = new TextDecoder().decode(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content);
  return file.split('\n').find(line => line.startsWith(`#${id}=`));
}

const texts = { Name: '#12', Tag: '#12' }, Position: [number, number, number] = [1, 0, 0];
it.each<[string, Add]>([
  ['door', (editor, anchor) => addDoorToStore(editor, anchor, { ...texts, Position, Width: 0.9, Height: 2.1 }).doorId],
  ['window', (editor, anchor) => addWindowToStore(editor, anchor, { ...texts, Position, Width: 0.9, Height: 1.2 }).windowId],
  ['opening', (editor, _anchor, host) => addOpeningToStore(editor, host, { ...texts, Offset: 2, Width: 0.9, Height: 2.1 }).openingId],
])('a new %s named and tagged #12 is saved with that text, not a reference', async (_kind, add) => {
  expect(await record(add)).toMatch(/^#\d+=IFC\w+\('[^']+',(?:\$|#\d+),'#12',\$,\$,#\d+,#\d+,'#12'/);
});

it.each([
  ['101', `'101'`], ['', `''`], ['Wand Süd', String.raw`'Wand S\X2\00FC\X0\d'`], [`Louis' wall`, `'Louis'' wall'`], ['a #12 b', `'a #12 b'`],
])('the ordinary text %j stays a plain attribute value and is saved as before', async (text, token) => {
  let created: unknown;
  const line = await record((editor, anchor) => {
    const { wallId } = addWallToStore(editor, anchor, { Start: [0, 5, 0], End: [4, 5, 0], Thickness: 0.2, Height: 3, Name: text, Tag: text });
    created = editor.getNewEntity(wallId)?.attributes[2];
    return wallId;
  });
  expect(created).toBe(text);
  expect(line?.split(`,${token},`)).toHaveLength(3);
});
