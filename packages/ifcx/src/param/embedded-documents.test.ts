/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import * as ifcx from '../index.js';
import type { EvaluationFile, IfcxFile } from '../index.js';

const text = readFileSync(new URL('../../../../tests/vectors/ifcx-param/catalog-products.ifcx', import.meta.url), 'utf8');
const products = () => ifcx.parseIfcxJson(text) as IfcxFile;
const read = async (file: IfcxFile) => {
  const seen: EvaluationFile[] = [];
  await ifcx.parseIfcx(new TextEncoder().encode(ifcx.stringifyIfcx(file, false)).buffer as ArrayBuffer, { onEmbeddedDocuments: (f) => seen.push(f) });
  return seen;
};

test('a reader is given the definitions and data packages a file embeds, once', async () => {
  const seen = await read(products());
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0], ifcx.embeddedDocuments(ifcx.composeIfcx(products())));
  assert.deepEqual(seen[0].documents.map((d) => (JSON.parse(d) as { id: string }).id).sort(), [
    'example.org/pipe/copper-elbow', 'example.org/pipe/copper-elbow-dims',
    'example.org/sanitary/wall-basin', 'example.org/sanitary/wall-basin-catalog',
  ]);
});

test('a document whose name is not the digest of its text is left out', async () => {
  const file = products();
  const node = file.data.find((n) => String(n.attributes?.['ifcxparam::definition']).includes('wall-basin-catalog'))!;
  node.attributes!['ifcxparam::definition'] = `${String(node.attributes!['ifcxparam::definition'])} `;
  assert.equal((await read(file))[0].documents.length, 3);
});

test('a file that embeds nothing calls no reader', async () => {
  const file = products();
  file.data = file.data.filter((n) => n.attributes?.['ifcxparam::definition'] === undefined);
  assert.deepEqual(await read(file), []);
});
