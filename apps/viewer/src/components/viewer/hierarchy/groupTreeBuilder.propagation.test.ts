/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { IfcParser } from '@ifc-lite/parser';
import { buildGroupTree } from './groupTreeBuilder.js';

it('forwards a nested group’s direct spaces once as deeper groups contribute (#15259)', async () => {
  // Each later zone contributes one more space. Only the first child owns
  // the wide batch, so those ids cross just one edge, regardless of depth.
  const depth = 32;
  const spaces = Array.from({ length: 512 }, (_, i) => 1000 + i);
  const lines = spaces.map(id => `#${id}=IFCSPACE('s${id}',$,'Room ${id}',$,$,$,$,$,$,$,$);`);
  const wide = spaces.slice(0, spaces.length - (depth - 2));
  for (let i = 0; i < depth; i++) {
    const members = i === 0 ? [] : i === 1 ? [...wide] : [spaces[wide.length + i - 2]];
    if (i + 1 < depth) members.push(i + 2);
    lines.push(`#${i + 1}=IFCZONE('g${i}',$,'Group ${i}',$,$,$);`,
      `#${100 + i}=IFCRELASSIGNSTOGROUP('r${i}',$,$,$,(#${members.join(',#')}),$,#${i + 1});`);
  }
  const source = `ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${lines.join('\n')}\nENDSEC;\nEND-ISO-10303-21;`;
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer, { disableWorkerScan: true });
  const geometry = new Set(spaces);
  const batch = new Set(wide);
  // Count actual work during the synchronous build, including duplicate
  // insertions. Allow room for the builder's membership and ownership sets.
  const add = Set.prototype.add;
  let insertions = 0;
  Set.prototype.add = function<T>(this: Set<T>, value: T) {
    if (typeof value === 'number' && batch.has(value)) insertions++;
    return add.call(this, value);
  };
  try {
    const rows = buildGroupTree(new Map(), store, new Set(), false, geometry);
    assert.deepEqual(rows.map(row => row.globalIds), [spaces]);
  } finally {
    Set.prototype.add = add;
  }
  assert.ok(insertions <= 8 * wide.length, `${insertions} insertions for ${wide.length} direct spaces`);
});
