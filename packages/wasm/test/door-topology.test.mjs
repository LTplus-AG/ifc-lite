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
    const spatial = JSON.parse(api.doorTopology(bytes, undefined, undefined, true));
    assert.deepEqual(spatial.shared_walls.filter(({ wall }) => wall === 18465), [{
      wall: 18465, spaces: [21283, 21640],
    }]);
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

test('Duplex STEP spatial mode emits sampled room occupancy and circulation evidence (#12430)', {
  skip: !existsSync(wasm) ? 'run pnpm build:wasm'
    : !existsSync(duplex) ? 'run pnpm fixtures' : false,
}, async () => {
  const { IfcAPI, initSync } = await import('../pkg/ifc-lite.js');
  initSync({ module: readFileSync(wasm) });
  const api = new IfcAPI();
  try {
    const graph = JSON.parse(api.doorTopology(readFileSync(duplex), undefined, undefined, true));
    const cabinet = graph.occupancy.find(({ element }) => element === 12574);
    assert.ok(cabinet && cabinet.samples_inside > 0);
    assert.equal(cabinet.space, 3013); // Bedroom 1
    assert.deepEqual(graph.circulation.find(({ element }) => element === 8970), {
      element: 8970, kind: 'stair', lower_space: 514, upper_space: 819,
    });
    assert.deepEqual(JSON.parse(api.doorTopology(readFileSync(duplex), 514, 819, true)), {
      status: 'found', spaces: [514, 819], connectors: [8970], work_limit_reached: false,
    });
  } finally {
    api.free();
  }
});

test('a straight IFC ramp flight connects the modeled landing rooms (#12430)', {
  skip: !existsSync(wasm) ? 'run pnpm build:wasm' : false,
}, async () => {
  const { IfcAPI, initSync } = await import('../pkg/ifc-lite.js');
  initSync({ module: readFileSync(wasm) });
  const api = new IfcAPI();
  const faces = '((1,3,2),(1,4,3),(5,6,7),(5,7,8),(1,2,6),(1,6,5),(2,3,7),(2,7,6),(3,4,8),(3,8,7),(4,1,5),(4,5,8))';
  function body(id, [x, y, z], [a, b, c], rise = 0) {
    const vertices = [
      [x, y, z], [a, y, z + rise], [a, b, z + rise], [x, b, z],
      [x, y, c], [a, y, c + rise], [a, b, c + rise], [x, b, c],
    ];
    return `#${id}=IFCCARTESIANPOINTLIST3D((${vertices.map(p => `(${p.map(v => v.toFixed(3)).join(',')})`).join(',')}));
#${id + 1}=IFCTRIANGULATEDFACESET(#${id},$,.T.,${faces},$);
#${id + 2}=IFCSHAPEREPRESENTATION(#2,'Body','Tessellation',(#${id + 1}));
#${id + 3}=IFCPRODUCTDEFINITIONSHAPE($,$,(#${id + 2}));`;
  }
  const bytes = new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Spatial topology regression'),'2;1');
FILE_NAME('ramp.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0$ScRe4drECQ4DMSqUjd6d',$,'P',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#5,$);
#3=IFCUNITASSIGNMENT((#6));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#7=IFCLOCALPLACEMENT($,#5);
${body(10, [-2, 0, 0], [0, 2, 2])}
${body(20, [4, 0, 2], [6, 2, 4])}
${body(30, [0, 0.25, -0.2], [4, 1.75, 0], 2)}
#40=IFCSPACE('0$ScRe4drECQ4DMSqUjd60',$,'Lower',$,$,#7,#13,$,.ELEMENT.,.INTERNAL.,$);
#41=IFCSPACE('0$ScRe4drECQ4DMSqUjd61',$,'Upper',$,$,#7,#23,$,.ELEMENT.,.INTERNAL.,$);
#42=IFCRAMPFLIGHT('0$ScRe4drECQ4DMSqUjd62',$,'Ramp',$,$,#7,#33,$,.STRAIGHT.);
ENDSEC;
END-ISO-10303-21;
`);
  try {
    const graph = JSON.parse(api.doorTopology(bytes, undefined, undefined, true));
    assert.deepEqual(graph.circulation, [
      { element: 42, kind: 'ramp', lower_space: 40, upper_space: 41 },
    ]);
    assert.deepEqual(JSON.parse(api.doorTopology(bytes, 40, 41, true)), {
      status: 'found', spaces: [40, 41], connectors: [42], work_limit_reached: false,
    });
  } finally {
    api.free();
  }
});

test('door topology rejects invalid JavaScript space IDs before narrowing (#12540)', {
  skip: !existsSync(wasm) ? 'run pnpm build:wasm' : false,
}, async () => {
  const { IfcAPI, initSync } = await import('../pkg/ifc-lite.js');
  initSync({ module: readFileSync(wasm) });
  const api = new IfcAPI();
  try {
    const bytes = new Uint8Array();
    for (const [from, to] of [[1], [undefined, 1], [1.5, 2], [1, 2.5], [0, 2],
      [-1, 2], [Infinity, 2], [NaN, 2], [2 ** 32 + 1, 2]]) {
      assert.throws(() => api.doorTopology(bytes, from, to), /Provide two positive space EXPRESS IDs/);
    }
  } finally {
    api.free();
  }
});
