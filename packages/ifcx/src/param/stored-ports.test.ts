/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { parseFederatedIfcx, parseIfcx } from '../index.js';
import type { IfcxFile, ParamDiagnostic } from '../index.js';

const FILE = readFileSync(new URL('../../../../tests/vectors/ifcx-param/catalog-products.ifcx', import.meta.url), 'utf8');
const BASIN = '039e09fd-5c07-5fb4-887b-a3f57836d52d';

interface Ported {
  ports: Record<string, { size: number }>;
  portsDigest?: string;
}

/** Reads the example file without an evaluator, alone and as a stack, with `edit` on the record of one basin. */
async function read(edit: (record: Ported) => void = () => {}) {
  const file = JSON.parse(FILE) as IfcxFile;
  edit(file.data.find(node => node.path === BASIN)!.attributes!['ifcxparam::derived'] as Ported);
  const buffer = new TextEncoder().encode(JSON.stringify(file)).buffer;
  const results = [];
  for (const stack of [false, true]) {
    const seen: ParamDiagnostic[] = [];
    const options = { onParamDiagnostic: (d: ParamDiagnostic) => { seen.push(d); } };
    const { meshes, displayOnlyMeshes } = stack
      ? await parseFederatedIfcx([{ name: 'products', buffer }], options) : await parseIfcx(buffer, options);
    results.push({
      drawn: [meshes.length, displayOnlyMeshes?.length ?? 0],
      invalid: seen.filter(d => d.status === 'invalid').map(d => [d.path, d.code, d.pointer]),
      others: seen.filter(d => d.status !== 'invalid').map(d => [d.path, d.status, d.code]),
    });
  }
  assert.deepEqual(results[0], results[1]);
  return results[0];
}

it('ifcx-param#94 a file that is only read has its stored ports checked, and keeps its geometry', async () => {
  const stored = await read();
  assert.deepEqual(stored.invalid, []);
  assert.ok(stored.drawn[0] > 0);
  assert.equal(stored.others.length, 4);

  const [id] = Object.keys((JSON.parse(FILE) as IfcxFile).data.flatMap(node =>
    node.path === BASIN ? [(node.attributes!['ifcxparam::derived'] as Ported).ports] : [])[0]);
  for (const [edit, code, pointer] of [
    [record => { record.ports[id].size *= 2; }, 'portDigest', '/portsDigest'],
    [record => { delete record.portsDigest; }, 'portDigest', '/portsDigest'],
    [record => { record.ports[id].size = 0; }, 'portShape', `/ports/${id}/size`],
  ] as [(record: Ported) => void, string, string][]) {
    // Beside the status of the occurrence, which stays as it was.
    assert.deepEqual(await read(edit), { ...stored, invalid: [[BASIN, code, pointer]] });
  }
});
