/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Stop 6: one M20 bolt through a macro lens. Centimetres, the bolt a little left of the origin: the right belongs to the text. */
import { BackSide, Box3, Color, Group, Matrix4, Mesh, MeshDepthMaterial, Object3D, PCFShadowMap, Vector3 } from 'three';
import type { IfcFact, LoadLevel } from '../../contract.js';
import { type Facts, headGeometry, loadFacts, loadHead } from './head.js';
import { BOLT_FRAME, type Early, glint, type Kind, loadSteel, type Making } from './metal.js';
import { moodAt } from './mood.js';

/** The zinc in the connection stop's colours: measured in both stops at the same pixels, halfway from one to the other. */
const ZINC: Early = { tint: [0.52, 0.57, 0.58], top: [1.4, 1.46, 1.39] };
const WASHER: Early = { tint: [0.55, 0.6, 0.6] };
/** Parts of bolt.glb: material, and the baked light each one has. */
const PARTS: Record<string, Omit<Making, 'light'> & { kind: Kind; light?: string }> = {
  marks: { kind: 'marks', early: ZINC },
  washer: { kind: 'washer', light: 'washer', early: WASHER },
  'washer-0': { kind: 'zinc', early: WASHER },
  'washer-1': { kind: 'zinc', early: WASHER },
  plate: { kind: 'paint', light: 'plate', early: { tint: [0.674, 0.71, 0.712], lift: [0.0183, 0.0169, 0.0126] } },
  web: { kind: 'paint', light: 'web', early: { tint: [0.7, 0.755, 0.77] } },
  weld: { kind: 'paint', light: 'weld', early: { tint: [0.76, 0.81, 0.8] } },
  top: { kind: 'paint', light: 'top' },
  column: { kind: 'paint', early: { tint: [0.78, 0.83, 0.825] } },
  // The fitter's strokes lie on the plate, in the plate's light.
  chalk: { kind: 'chalk', light: 'plate', early: { tint: [0.76, 0.817, 0.82] } },
  // The bolts above and below, turned as in NEIGHBOURS in world/blender/bolt_scene.py.
  'head-0': { kind: 'head', early: ZINC, beside: { up: 10, turn: 0.24 } },
  'head-1': { kind: 'head', early: ZINC, beside: { up: -14, turn: -0.33 } },
};
/** anchors.json `bolt` in this level; journey.ts puts the origin the same distance beside it. */
const ANCHOR: [number, number, number] = [-0.29568, 0, -0.35238];
const CASTS = new Set(['marks', 'washer', 'web', 'head-0', 'washer-0', 'head-1', 'washer-1']);
/** Half the width of the shadow picture, cm: with the neighbouring bolts while they are in view, then only this one. */
const SHADOW = { wide: 17, close: 4.5, until: -0.32 };

export const load: LoadLevel = async (context) => {
  const [steel, file, gltf, scales] = await Promise.all([
    loadSteel(context, 1, ANCHOR),
    loadHead(context),
    context.gltf('bolt/bolt.glb'),
    fetch(context.asset('bolt/light.json'), { signal: context.signal }).then((r) => r.json() as Promise<Record<string, number>>),
  ]);
  const root = new Group();
  root.position.set(...ANCHOR);
  const hero = new Set<Object3D>();
  const washers = new Set<Object3D>();

  const head = new Mesh(headGeometry(file), steel.make('head', { early: ZINC }));
  head.applyMatrix4(new Matrix4().copy(BOLT_FRAME).scale(head.scale.clone().setScalar(0.1)));
  head.castShadow = head.receiveShadow = true;
  hero.add(head);
  root.add(head);

  // What the shadow is drawn with. three would build it at the first shadow, while the page waits. As the material of a
  // mesh that is never seen, it is built in the background with the rest of the level. Its faces are those three asks for.
  const caster = new MeshDepthMaterial({ side: BackSide });
  const unseen = new Mesh(head.geometry, caster);
  unseen.visible = false;
  root.add(unseen);
  head.customDepthMaterial = caster;

  const found: Mesh[] = [];
  gltf.scene.traverse((object) => { if (object instanceof Mesh) found.push(object); });
  await Promise.all(found.map(async (mesh) => {
    const part = PARTS[mesh.name] ?? { kind: 'zinc' as const };
    const map = part.light ? await context.texture(`bolt/${part.light}-lm.avif`, 'light') : undefined;
    mesh.material = steel.make(part.kind, { ...part, light: map && part.light ? { map, scale: scales[part.light] } : undefined });
    mesh.receiveShadow = true;
    mesh.castShadow = CASTS.has(mesh.name);
    mesh.customDepthMaterial = caster;
    if (mesh.name === 'marks') hero.add(mesh);
    if (mesh.name === 'washer') washers.add(mesh);
  }));
  root.add(gltf.scene);

  const sun = glint();
  sun.position.multiplyScalar(14);
  sun.castShadow = true;
  sun.shadow.mapSize.setScalar(context.quality === 'low' ? 1024 : 2048);
  let shade = 0;
  const frameShadow = (half: number): void => {
    if (half === shade) return;
    shade = half;
    Object.assign(sun.shadow.camera, { left: -half, right: half, top: half, bottom: -half, near: 1, far: 28 });
    sun.shadow.camera.updateProjectionMatrix();
    // The soft edge stays as wide on the steel.
    sun.shadow.radius = Math.max(1, (2.2 * SHADOW.close) / half);
    sun.shadow.needsUpdate = true;
  };
  sun.shadow.bias = -0.0006;
  sun.shadow.normalBias = 0.012;
  sun.shadow.autoUpdate = false;
  frameShadow(SHADOW.close);
  root.add(sun, sun.target);
  context.renderer.shadowMap.enabled = true;
  context.renderer.shadowMap.type = PCFShadowMap;

  let facts: Facts | null = null;
  loadFacts(context).then(
    (loaded) => { facts = loaded; },
    (error: unknown) => { if (!context.signal.aborted) console.warn('[world] bolt: no facts from the model', error); },
  );

  return {
    root,
    look: {
      exposure: 1.8,
      background: new Color(0.004, 0.0042, 0.0045),
      focus: { distance: 10.5, strength: 3.2 },
      occlusion: 0,
      bloom: 0.25,
      ink: 'light',
    },
    update({ t }) {
      const mood = moodAt(t);
      steel.set(mood);
      sun.intensity = mood.sun;
      frameShadow(t < SHADOW.until ? SHADOW.wide : SHADOW.close);
    },
    // The node's plainer steel yields to this one: end plate, column flange, web and beam flanges round the bolt.
    replaces: new Box3(new Vector3(-31, -36, -23), new Vector3(8, 21, 9)),
    pickables: [...hero, ...washers],
    describe(object): IfcFact | null {
      if (!facts) return null;
      return washers.has(object) ? facts.washer : hero.has(object) ? facts.bolt : null;
    },
    dispose() {
      steel.dispose();
      sun.dispose();
      root.traverse((object) => { if (object instanceof Mesh) object.geometry.dispose(); });
    },
  };
};
