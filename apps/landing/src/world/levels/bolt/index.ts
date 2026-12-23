/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Stop 6: one M20 bolt through a macro lens. Centimetres, the bolt a little left of the origin: the right belongs to the text. */
import { Box3, Color, Group, Matrix4, Mesh, Object3D, PCFShadowMap, Vector3 } from 'three';
import type { IfcFact, LoadLevel } from '../../contract.js';
import { type Facts, headGeometry, loadFacts, loadHead } from './head.js';
import { BOLT_FRAME, glint, type Kind, loadSteel } from './metal.js';
import { moodAt } from './mood.js';

/** Parts of bolt.glb: material, and the baked light each one has. */
const PARTS: Record<string, { kind: Kind; light?: string }> = {
  marks: { kind: 'marks' },
  washer: { kind: 'washer', light: 'washer' },
  plate: { kind: 'paint', light: 'plate' },
  web: { kind: 'paint', light: 'web' },
  weld: { kind: 'paint', light: 'weld' },
  top: { kind: 'paint', light: 'top' },
  column: { kind: 'paint' },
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

  const head = new Mesh(headGeometry(file), steel.make('head'));
  head.applyMatrix4(new Matrix4().copy(BOLT_FRAME).scale(head.scale.clone().setScalar(0.1)));
  head.castShadow = head.receiveShadow = true;
  hero.add(head);
  root.add(head);

  const found: Mesh[] = [];
  gltf.scene.traverse((object) => { if (object instanceof Mesh) found.push(object); });
  await Promise.all(found.map(async (mesh) => {
    const part = PARTS[mesh.name] ?? { kind: 'zinc' as const };
    const map = part.light ? await context.texture(`bolt/${part.light}-lm.avif`, 'light') : undefined;
    mesh.material = steel.make(part.kind, map && part.light ? { map, scale: scales[part.light] } : undefined);
    mesh.receiveShadow = true;
    mesh.castShadow = CASTS.has(mesh.name);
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
