/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { parseMeshesViaPrePass } from '../lib/mesh-via-prepass.mjs';

// The four solids from issue_14983_cylinder_cap_seam.rs. Each outline vertex
// starts a straight segment, or a counterclockwise arc if it names a centre.
// A single vertex closes a full circle, reusing one seam in both directions.
const shapes = [
  {
    name: 'quarter cylinder', height: 1,
    outline: [[0, 0], [0.8, 0, [0, 0]], [0, 0.8]],
  },
  {
    name: 'cylinder in two halves', height: 1,
    outline: [[0.5, 0, [0, 0]], [-0.5, 0, [0, 0]]],
  },
  {
    name: 'rounded box', height: 0.6,
    outline: [
      [0.3, 0.1, [0.2, 0.1]], [0.2, 0.2], [-0.2, 0.2, [-0.2, 0.1]], [-0.3, 0.1],
      [-0.3, -0.1, [-0.2, -0.1]], [-0.2, -0.2], [0.2, -0.2, [0.2, -0.1]], [0.3, -0.1],
    ],
  },
  ...[0, 100].map(degrees => {
    const angle = degrees * Math.PI / 180;
    return {
      name: `full turn, seam at ${degrees} degrees`, height: 1,
      outline: [[0.5 * Math.cos(angle), 0.5 * Math.sin(angle), [0, 0]]],
    };
  }),
];

function advancedBrep({ outline, height }) {
  const records = [];
  function add(entity) {
    const id = 101 + records.length;
    records.push(`#${id}=${entity};`);
    return id;
  }
  const real = n => n.toFixed(15);
  const point = (x, y, z) => add(`IFCCARTESIANPOINT((${[x, y, z].map(real).join(',')}))`);
  const direction = (x, y, z) => add(`IFCDIRECTION((${[x, y, z].map(real).join(',')}))`);
  const up = direction(0, 0, 1);
  const right = direction(1, 0, 0);
  const frame = (p, axis = up, ref = right) => add(`IFCAXIS2PLACEMENT3D(#${p},#${axis},#${ref})`);
  const origin = point(0, 0, 0);
  const base = frame(origin);
  const next = i => (i + 1) % outline.length;

  function circleGeometry(kind, [cx, cy], x, y, z) {
    const axis = frame(point(cx, cy, z));
    return add(`${kind}(#${axis},${real(Math.hypot(x - cx, y - cy))})`);
  }
  function line(p, dx, dy, dz) {
    const vector = add(`IFCVECTOR(#${direction(dx, dy, dz)},${real(Math.hypot(dx, dy, dz))})`);
    return add(`IFCLINE(#${p},#${vector})`);
  }
  function rim(z) {
    const points = outline.map(([x, y]) => point(x, y, z));
    const vertices = points.map(p => add(`IFCVERTEXPOINT(#${p})`));
    const edges = outline.map(([x, y, centre], i) => {
      const j = next(i);
      const [u, v] = outline[j];
      const curve = centre
        ? circleGeometry('IFCCIRCLE', centre, x, y, z)
        : line(points[i], u - x, v - y, 0);
      return add(`IFCEDGECURVE(#${vertices[i]},#${vertices[j]},#${curve},.T.)`);
    });
    return { points, vertices, edges };
  }
  // Negative ids traverse the very same IfcEdgeCurve backwards.
  function face(edges, surface) {
    const oriented = edges.map(id => add(`IFCORIENTEDEDGE(*,*,#${Math.abs(id)},${id > 0 ? '.T.' : '.F.'})`));
    const loop = add(`IFCEDGELOOP((#${oriented.join(',#')}))`);
    const bound = add(`IFCFACEOUTERBOUND(#${loop},.T.)`);
    return add(`IFCADVANCEDFACE((#${bound}),#${surface},.T.)`);
  }

  const bottom = rim(0);
  const top = rim(height);
  const vertical = bottom.vertices.map((v, i) =>
    add(`IFCEDGECURVE(#${v},#${top.vertices[i]},#${line(bottom.points[i], 0, 0, height)},.T.)`));
  const faces = [
    face(bottom.edges.map(id => -id).reverse(), add(`IFCPLANE(#${frame(origin, direction(0, 0, -1))})`)),
    face(top.edges, add(`IFCPLANE(#${frame(point(0, 0, height))})`)),
  ];
  outline.forEach(([x, y, centre], i) => {
    const j = next(i);
    const [u, v] = outline[j];
    const surface = centre
      ? circleGeometry('IFCCYLINDRICALSURFACE', centre, x, y, 0)
      : add(`IFCPLANE(#${frame(bottom.points[i], direction(v - y, x - u, 0), up)})`);
    faces.push(face([bottom.edges[i], vertical[j], -top.edges[i], -vertical[i]], surface));
  });
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#8),#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#8=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#${base},$);
${records.join('\n')}
#21=IFCCLOSEDSHELL((#${faces.join(',#')}));
#22=IFCADVANCEDBREP(#21);
#23=IFCSHAPEREPRESENTATION(#8,'Body','AdvancedBrep',(#22));
#24=IFCPRODUCTDEFINITIONSHAPE($,$,(#23));
#25=IFCLOCALPLACEMENT($,#${base});
#26=IFCMEMBER('0000000000000000000002',$,'solid',$,$,#25,#24,$,$);
ENDSEC;
END-ISO-10303-21;`;
}

// Hard normals and separate meshes duplicate vertex ids. Weld in Y-up world
// metres on the native test's 10 µm grid before counting incident triangles.
const grid = value => Math.round(value * 1e5);

function checkSeams(collection, { height, outline }) {
  const edges = new Map();
  function countEdge(a, b, face) {
    assert.notEqual(a, b, 'collapsed triangle edge');
    const key = a < b ? `${a} / ${b}` : `${b} / ${a}`;
    const incident = edges.get(key) ?? [];
    incident.push({ face, forward: a < b });
    edges.set(key, incident);
  }

  for (let i = 0; i < collection.length; i++) {
    const mesh = collection.get(i);
    try {
      const { expressId, positions, origin, indices } = mesh;
      assert.equal(expressId, 26);
      assert.equal(indices.length % 3, 0);
      const vertices = [];
      for (let k = 0; k < positions.length; k += 3) {
        const xyz = [0, 1, 2].map(axis => grid(positions[k + axis] + origin[axis]));
        assert.ok(xyz.every(Number.isFinite), 'invalid mesh coordinate');
        vertices.push({ key: xyz.join(','), y: xyz[1] });
      }
      for (let k = 0; k < indices.length; k += 3) {
        const a = vertices[indices[k]];
        const b = vertices[indices[k + 1]];
        const c = vertices[indices[k + 2]];
        assert.ok(a && b && c, 'invalid triangle index');
        const horizontal = a.y === b.y && b.y === c.y;
        const face = horizontal && a.y === 0 ? 'bottom'
          : horizontal && a.y === grid(height) ? 'top' : 'side';
        countEdge(a.key, b.key, face);
        countEdge(b.key, c.key, face);
        countEdge(c.key, a.key, face);
      }
    } finally {
      mesh.free();
    }
  }

  assert.ok(edges.size > 0, 'IfcMember #26 emitted no triangles');
  // This also catches vertical cracks where the rounded box meets a flat side.
  const bad = [...edges].filter(([, uses]) =>
    uses.length !== 2 || uses[0].forward === uses[1].forward);
  assert.equal(bad.length, 0,
    `${bad.length}/${edges.size} edges lack opposite uses. First: ${JSON.stringify(bad[0])}`);
  for (const cap of ['bottom', 'top']) {
    let shared = 0;
    for (const incident of edges.values()) {
      if (incident.some(use => use.face === cap) && incident.some(use => use.face === 'side')) shared++;
    }
    // Even the coarsest arc contributes more than its single input chord.
    assert.ok(shared > outline.length, `${cap} has only ${shared} edges shared with sides`);
  }
}

export function runAdvancedBrepSeamContracts({ IfcAPI, test }) {
  for (const shape of shapes) {
    const source = advancedBrep(shape);
    for (const quality of ['lowest', 'low', 'medium', 'high', 'highest']) {
      test(`#14983 cap/side edge incidence — ${shape.name} (${quality})`, () => {
        const api = new IfcAPI();
        try {
          api.setTessellationQuality(quality);
          const collection = parseMeshesViaPrePass(api, source);
          try {
            checkSeams(collection, shape);
          } finally {
            collection.free();
          }
        } finally {
          api.free();
        }
      });
    }
  }
}
