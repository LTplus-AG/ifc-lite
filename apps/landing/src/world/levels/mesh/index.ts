/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Stop 7: the corner of the head where three surfaces meet, turned into the triangles it is made of. Millimetres about that vertex. */
import { Color, Group, LinearSRGBColorSpace, Matrix4, Mesh, ShaderMaterial, SphereGeometry, Vector3 } from 'three';
import type { IfcFact, LoadLevel } from '../../contract.js';
import { meshLife } from '../../life/mesh.js';
import { type Facts, headGeometry, loadFacts, loadHead } from '../bolt/head.js';
import { BOLT_FRAME, glint, loadSteel } from '../bolt/metal.js';
import { moodAt, ramp } from '../bolt/mood.js';
import { type Edge, headEdges, type Triple } from './edges.js';
import { buildWires } from './lines.js';

/** The bolt stop's exposure, so the hand-over does not step. Colours that must arrive exactly are divided by it. */
const EXPOSURE = 1.8;
const linear = (r: number, g: number, b: number): Color => new Color().setRGB(r / EXPOSURE, g / EXPOSURE, b / EXPOSURE, LinearSRGBColorSpace);
const GROUND = new Color(0x0e0e0c).multiplyScalar(1 / EXPOSURE);

/** Radius the next stop begins with, 0.8 of its units. */
const BALL = 0.08;

const BALL_VERTEX = /* glsl */ `
varying vec3 vNormal;
void main() {
  vNormal = normalMatrix * normal;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;
const BALL_FRAGMENT = /* glsl */ `
varying vec3 vNormal;
uniform vec3 paper;
void main() {
  vec3 n = normalize(vNormal);
  float key = max(dot(n, normalize(vec3(-0.55, 0.7, 0.55))) * 0.8 + 0.2, 0.0);
  gl_FragColor = vec4(paper * (0.10 + 0.95 * key * key), 1.0);
}`;

export const load: LoadLevel = async (context) => {
  const file = await loadHead(context);
  const hero = new Vector3(...file.head.vertices[file.heroVertex]);
  const turn = new Matrix4().extractRotation(BOLT_FRAME);
  const place = (p: Triple): Triple => new Vector3(...p).sub(hero).applyMatrix4(turn).toArray();
  // The bolt's anchor seen from the hero vertex: 6.25 mm above the bearing face, on the axis.
  const steel = await loadSteel(context, 0.1, place([0, 0, 6.25]));

  const root = new Group();
  const geometry = headGeometry(file).translate(-hero.x, -hero.y, -hero.z).applyMatrix4(turn);
  const head = new Mesh(geometry, steel.make('head'));
  const sun = glint();
  root.add(head, sun, sun.target);

  const edges = headEdges(file).map((edge): Edge => ({
    ...edge, a: place(edge.a), b: place(edge.b), smoothA: place(edge.smoothA), smoothB: place(edge.smoothB),
  }));
  const wires = buildWires(edges, file.head.vertices.map(place), linear(1.9, 1.95, 2.0), linear(0.9, 0.004, 0.0075));
  root.add(...wires.meshes);

  const ball = new Mesh(new SphereGeometry(BALL, 64, 32), new ShaderMaterial({
    vertexShader: BALL_VERTEX, fragmentShader: BALL_FRAGMENT, uniforms: { paper: { value: linear(3.0, 3.0, 2.95) } },
  }));
  ball.renderOrder = 4;
  root.add(ball);

  let facts: Facts | null = null;
  loadFacts(context).then(
    (loaded) => { facts = loaded; },
    (error: unknown) => { if (!context.signal.aborted) console.warn('[world] mesh: no facts from the model', error); },
  );

  return {
    root,
    look: { exposure: EXPOSURE, background: GROUND, focus: { distance: 12, strength: 0.4 }, occlusion: 0, bloom: 0.12, ink: 'light' },
    fade: { in: [-0.7, -0.4], out: [0.72, 0.92] },
    life: meshLife(context, geometry),
    update({ t }) {
      const mood = moodAt(1 + t);
      steel.set(mood);
      sun.intensity = mood.sun;
      wires.set(mood.reach, 1 - ramp(0.55, 0.9, t), 0.02 + 0.4 * ramp(0, -0.6, t), mood.sink);
      const grown = ramp(-0.5, -0.12, t);
      ball.visible = grown > 0;
      ball.scale.setScalar(Math.max(grown, 1e-3));
    },
    pickables: [head],
    describe(object, face): IfcFact | null {
      const triangle = file.head.triangles[face];
      if (object !== head || !triangle || !facts) return null;
      // The file counts from 1 and states metres, about the bolt's own placement.
      const metres = (i: number): string => `(${file.head.vertices[i].map((c) => String(+(c / 1000).toFixed(7))).join(', ')})`;
      return {
        expressId: facts.faceSet.expressId,
        type: 'IfcTriangulatedFaceSet',
        name: `Triangle ${face + 1} of ${file.head.triangles.length}`,
        globalId: facts.bolt.globalId,
        properties: [
          { set: 'IfcTriangulatedFaceSet', name: 'CoordIndex', value: `(${triangle.map((i) => i + 1).join(', ')})` },
          ...triangle.map((i) => ({ set: 'IfcCartesianPointList3D', name: `CoordList ${i + 1}`, value: metres(i) })),
        ],
      };
    },
    dispose() {
      steel.dispose();
      wires.dispose();
      geometry.dispose();
      ball.geometry.dispose();
      ball.material.dispose();
    },
  };
};
