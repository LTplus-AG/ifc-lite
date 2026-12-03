/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const wasm = new URL('../pkg/ifc-lite_bg.wasm', import.meta.url);
const fixture = new URL('../../../tests/models/ara3d/AC20-FZK-Haus.ifc', import.meta.url);

test('Archicad door evidence and minimum-door route cross the real WASM boundary (#12430)', {
  skip: !existsSync(wasm) ? 'run pnpm build:wasm'
    : !existsSync(fixture) ? 'run pnpm fixtures' : false,
}, async () => {
  const { IfcAPI, initSync } = await import('../pkg/ifc-lite.js');
  initSync({ module: readFileSync(wasm) });
  const api = new IfcAPI();
  try {
    const bytes = readFileSync(fixture);
    const graph = JSON.parse(api.doorTopology(bytes));
    assert.deepEqual(graph.doors.filter(({ status }) => status === 'connected').map(({ door }) => door),
      [17468, 19199, 19504]);
    const door = graph.doors.find(({ door }) => door === 17468);
    assert.deepEqual(door.spaces, [20909, 34191]);
    assert.deepEqual(new Set(door.authored_boundaries.map(({ space }) => space)), new Set([20909, 34191]));
    assert.equal(door.routing_eligible, true);
    assert.deepEqual(JSON.parse(api.doorTopology(bytes, 20909, 21283)), {
      status: 'found', spaces: [20909, 34191, 21283], doors: [17468, 19199], work_limit_reached: false,
    });
  } finally {
    api.free();
  }
});

const duplex = new URL('../../../tests/models/ara3d/duplex.ifc', import.meta.url);
test('Duplex exposes the disputed portal while excluding it from the route (#12430)', {
  skip: !existsSync(wasm) ? 'run pnpm build:wasm'
    : !existsSync(duplex) ? 'run pnpm fixtures' : false,
}, async () => {
  const { IfcAPI, initSync } = await import('../pkg/ifc-lite.js');
  initSync({ module: readFileSync(wasm) });
  const api = new IfcAPI();
  try {
    const bytes = readFileSync(duplex);
    const graph = JSON.parse(api.doorTopology(bytes));
    const door = graph.doors.find(({ door }) => door === 35413);
    assert.deepEqual(door.spaces, [1059, 3197]);
    assert.deepEqual(new Set(door.authored_boundaries.map(({ space }) => space)), new Set([819, 1059, 3197]));
    assert.equal(door.routing_eligible, false);
    assert.deepEqual(JSON.parse(api.doorTopology(bytes, 1059, 3197)), { status: 'no_known_route', work_limit_reached: false });
    const withoutDispute = Buffer.from(bytes.toString('utf8').replace(
      /^#(?:38735|38738)\s*=\s*IFCRELSPACEBOUNDARY[^;]*;/gm, '',
    ));
    assert.ok(withoutDispute.length < bytes.length);
    assert.deepEqual(JSON.parse(api.doorTopology(withoutDispute, 1059, 3197)), {
      status: 'found', spaces: [1059, 3197], doors: [35413], work_limit_reached: false,
    });
  } finally {
    api.free();
  }
});
