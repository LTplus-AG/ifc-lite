/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Writes one M20 bolt head and its washer as IFC solids, tessellates them with the ifc-lite kernel and saves the
 * triangles for the `mesh` stop. The head is a hexagon prism; a lathe tool, revolved round the
 * axis, takes the 30 degree chamfer cone off it.
 *
 *   node world/blender/mesh_kernel.mjs [--wasm packages/wasm/pkg] [--quality high] [--out public/world/mesh] [--ifc bolt.ifc]
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const flag = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`);
  return at < 0 ? fallback : process.argv[at + 1];
};
const root = resolve(import.meta.dirname, '../../../..');
const pkg = resolve(flag('wasm', join(root, 'packages/wasm/pkg')));
const out = resolve(flag('out', join(root, 'apps/landing/public/world/mesh')));
const quality = flag('quality', 'high');

/** ISO 4017 M20 head and ISO 7089 washer, millimetres. Local Z is the bolt axis, z = 0 the bearing face, X a hexagon corner. */
const HEAD = { acrossFlats: 30, height: 12.5, chamferDeg: 30, topDiameter: 28.5 };
const WASHER = { outer: 37, inner: 21, thickness: 3 };

const n = (v) => (Number.isInteger(v) ? `${v}.` : String(+v.toFixed(9)));
const slope = Math.tan((HEAD.chamferDeg * Math.PI) / 180);
/** Section of the lathe tool: a triangle whose hypotenuse runs along the chamfer. */
const tool = [[-0.5, 0.5], [3, -3], [3, 0.5]].map(([dr, dz]) => [HEAD.topDiameter / 2 + dr / slope, HEAD.height + dz]);
const corner = HEAD.acrossFlats / Math.sqrt(3);

const lines = [];
const add = (text) => lines.push(`#${lines.length + 1}=${text};`) && `#${lines.length}`;
const point = (...c) => add(`IFCCARTESIANPOINT((${c.map(n).join(',')}))`);
const guid = (i) => `0BoltHeadLanding00000${i}`.slice(0, 22).padEnd(22, '0');
const origin = point(0, 0, 0);
const world = add(`IFCAXIS2PLACEMENT3D(${origin},$,$)`);
const context = add(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-6,${world},$)`);
const mm = add('IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)');
const rad = add('IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.)');
const units = add(`IFCUNITASSIGNMENT((${mm},${rad}))`);
const project = add(`IFCPROJECT('${guid(1)}',$,'M20 bolt',$,$,$,$,(${context}),${units})`);
const place = add(`IFCLOCALPLACEMENT($,${world})`);
const up = add('IFCDIRECTION((0.,0.,1.))');

const hexagon = Array.from({ length: 6 }, (_, i) => {
  const a = (i * Math.PI) / 3;
  return add(`IFCCARTESIANPOINT((${n(corner * Math.cos(a))},${n(corner * Math.sin(a))}))`);
});
const outline = add(`IFCPOLYLINE((${[...hexagon, hexagon[0]].join(',')}))`);
const profile = add(`IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,'Hexagon AF 30',${outline})`);
const prism = add(`IFCEXTRUDEDAREASOLID(${profile},${world},${up},${n(HEAD.height)})`);
const half = tool.map(([r, z]) => add(`IFCCARTESIANPOINT((${n(r)},${n(z)}))`));
const section = add(`IFCPOLYLINE((${[...half, half[0]].join(',')}))`);
const toolProfile = add(`IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,'Chamfer tool',${section})`);
const toolAxis = add('IFCDIRECTION((0.,-1.,0.))');
const toolRef = add('IFCDIRECTION((1.,0.,0.))');
const toolPlace = add(`IFCAXIS2PLACEMENT3D(${origin},${toolAxis},${toolRef})`);
const along = add('IFCDIRECTION((0.,1.,0.))');
const spin = add(`IFCAXIS1PLACEMENT(${origin},${along})`);
const cutter = add(`IFCREVOLVEDAREASOLID(${toolProfile},${toolPlace},${spin},${n(2 * Math.PI)})`);
const head = add(`IFCBOOLEANRESULT(.DIFFERENCE.,${prism},${cutter})`);
const centre = add('IFCCARTESIANPOINT((0.,0.))');
const flat = add(`IFCAXIS2PLACEMENT2D(${centre},$)`);
const ring = add(`IFCCIRCLEHOLLOWPROFILEDEF(.AREA.,'Washer 20',${flat},${n(WASHER.outer / 2)},${n((WASHER.outer - WASHER.inner) / 2)})`);
const below = add(`IFCAXIS2PLACEMENT3D(${point(0, 0, -WASHER.thickness)},$,$)`);
const washer = add(`IFCEXTRUDEDAREASOLID(${ring},${below},${up},${n(WASHER.thickness)})`);

const product = (id, name, item, type, kind) => {
  const body = add(`IFCSHAPEREPRESENTATION(${context},'Body','${type}',(${item}))`);
  const shape = add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${body}))`);
  return add(`IFCMECHANICALFASTENER('${guid(id)}',$,'${name}',$,$,${place},${shape},$,20.,$,.${kind}.)`);
};
const headId = product(2, 'Bolt head ISO 4017 M20 8.8', head, 'CSG', 'BOLT');
const washerId = product(3, 'Washer ISO 7089 20', washer, 'SweptSolid', 'USERDEFINED');
const site = add(`IFCBUILDING('${guid(4)}',$,'Bolt',$,$,${place},$,$,.ELEMENT.,$,$,$)`);
add(`IFCRELAGGREGATES('${guid(5)}',$,$,$,${project},(${site}))`);
add(`IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(6)}',$,$,$,(${headId},${washerId}),${site})`);
const step = `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');\n`
  + `FILE_NAME('bolt.ifc','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${lines.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`;

const { IfcAPI, initSync } = await import(pathToFileURL(join(pkg, 'ifc-lite.js')).href);
initSync({ module: readFileSync(join(pkg, 'ifc-lite_bg.wasm')) });
const api = new IfcAPI();
api.setTessellationQuality(quality);
const bytes = new TextEncoder().encode(step);
const none = new Uint32Array();
const pass = api.buildPrePassOnce(bytes);
const parts = api.processGeometryBatch(bytes, pass.jobs, pass.unitScale, 0, 0, 0, false, none, none, none, none, new Uint8Array());

/** The kernel answers in metres, Y up, about an origin per product. Back to the file's millimetres, Z up, and one vertex per place. */
const WELD = 0.025;
function solid(expressId) {
  for (let i = 0; i < parts.length; i++) {
    const part = parts.get(i);
    try {
      if (part.expressId !== Number(expressId.slice(1))) continue;
      const { positions, indices, origin } = part;
      const vertices = [];
      const place = [];
      for (let v = 0; v < positions.length; v += 3) {
        const [x, y, z] = [0, 1, 2].map((k) => (positions[v + k] + origin[k]) * 1000);
        const at = [x, -z, y];
        let found = vertices.findIndex((o) => Math.hypot(o[0] - at[0], o[1] - at[1], o[2] - at[2]) < WELD);
        if (found < 0) found = vertices.push(at) - 1;
        place.push(found);
      }
      const triangles = [];
      for (let t = 0; t < indices.length; t += 3) {
        const abc = [place[indices[t]], place[indices[t + 1]], place[indices[t + 2]]];
        if (new Set(abc).size === 3) triangles.push(abc);
      }
      const open = new Map();
      for (const abc of triangles) {
        abc.forEach((a, e) => {
          const b = abc[(e + 1) % 3];
          const key = a < b ? `${a} ${b}` : `${b} ${a}`;
          open.set(key, (open.get(key) ?? 0) + (a < b ? 1 : -1));
        });
      }
      if ([...open.values()].some((sum) => sum !== 0)) throw new Error(`#${part.expressId} is not watertight at ${quality}`);
      return { vertices: vertices.map((p) => p.map((c) => +c.toFixed(4) + 0)), triangles };
    } finally {
      part.free();
    }
  }
  throw new Error(`no geometry for ${expressId} at ${quality}`);
}
const result = { unit: 'mm', quality, headSpec: HEAD, head: solid(headId), washer: solid(washerId) };
parts.free();
api.clearPrePassCache();
api.free();

const target = [corner, 0, HEAD.height - (corner - HEAD.topDiameter / 2) * slope];
const gap = (p) => Math.hypot(p[0] - target[0], p[1] - target[1], p[2] - target[2]);
const hero = result.head.vertices.reduce((best, p, i, all) => (gap(p) < gap(all[best]) ? i : best), 0);
if (gap(result.head.vertices[hero]) > 0.001) throw new Error('the hero vertex moved');
result.heroVertex = hero;
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'head.json'), JSON.stringify(result));
if (flag('ifc')) writeFileSync(resolve(flag('ifc')), step);
console.log(`head ${result.head.vertices.length} vertices, ${result.head.triangles.length} triangles; hero vertex ${hero} at ${result.head.vertices[hero]}`);
