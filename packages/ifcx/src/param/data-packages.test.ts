/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { parseIfcx } from '../index.js';
import type { IfcxFile, ParamDiagnostic } from '../index.js';

const FILE = readFileSync(new URL('../../../../tests/vectors/ifcx-param/catalog-products.ifcx', import.meta.url), 'utf8');
const ELBOW = '49944fa3-d8dd-5288-9999-470987ca4985';

/** The reports on the example file, with `edit` on the `dependencies.packages` of its elbow. */
async function reports(edit: (packages: Record<string, unknown>) => void = () => {}) {
  const file = JSON.parse(FILE) as IfcxFile;
  const derived = file.data.find(node => node.path === ELBOW)!.attributes!['ifcxparam::derived'];
  edit((derived as { dependencies: { packages: Record<string, unknown> } }).dependencies.packages);
  const seen: ParamDiagnostic[] = [];
  await parseIfcx(new TextEncoder().encode(JSON.stringify(file)).buffer, { onParamDiagnostic: d => seen.push(d) });
  return seen;
}

it('ifcx-param#34 a record that names the packages its definition pins matches its stamps', async () => {
  const seen = await reports();
  assert.equal(seen.length, 4, 'three basins and an elbow that reads a package');
  for (const { status, code } of seen) assert.deepEqual([status, code], ['unverified', undefined]);
});

it('ifcx-param#34 a record that names other packages is not verified', async () => {
  const other = `sha256-${'0'.repeat(64)}`;
  for (const edit of [
    (packages: Record<string, unknown>) => { packages.dims = other; },
    (packages: Record<string, unknown>) => { packages.sizes = packages.dims; },
    (packages: Record<string, unknown>) => { Object.assign(packages, { constructor: other }); },
  ]) {
    const seen = await reports(edit);
    assert.deepEqual(seen.filter(d => d.code !== undefined).map(d => [d.path, d.status, d.code]), [[ELBOW, 'unverified', 'unverified']]);
  }
});
