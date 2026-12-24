/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Dresses a baked GLB with the materials of materials.ts. Used by the levels `building` and `storey`. */
import { FrontSide, BufferAttribute, Group, Mesh, Vector3, type Material, type Object3D, type ShaderMaterial } from 'three';
import type { IfcFact, LevelContext } from '../../contract.js';
import { STOPS } from '../../journey.js';
import { landMaterial } from './land.js';
import { atlasMaterial, leafMaterial, makeMotion, paneMaterial, vertexMaterial, type Motion, type Spread, type Tint } from './materials.js';

/** Scales that undo the 8-bit encoding, written beside each baked image by world/tools/encode.py. */
export interface Scales {
  [image: string]: number;
}

export interface House {
  group: Group;
  motion: Motion;
  /** Meshes with IFC elements in them. */
  pickables: Mesh[];
  materials: ShaderMaterial[];
}

/** Where a stop's origin lies in building coordinates (IFC metres, Y up). */
export function originOf(id: string): Vector3 {
  const at = new Vector3();
  let unit = 0;
  for (const stop of STOPS) {
    at.addScaledVector(new Vector3(...stop.origin), unit);
    unit = stop.unit;
    if (stop.id === id) return at;
  }
  throw new Error(`no stop ${id}`);
}

export async function json<T>(context: LevelContext, path: string): Promise<T> {
  const response = await fetch(context.asset(path), { signal: context.signal });
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return (await response.json()) as T;
}

/** From above one sees the sunny side of the leaves; their light was measured from the lake. Both after the stills. */
export const sunlit = (name: string): Tint => {
  if (name.startsWith('leaves-leaves')) return [1.3, 1.25, 1.1];
  return name.startsWith('leaves-plants') ? [1.05, 1, 1.1] : [2.45, 2.15, 1.6];
};

/** Birches let the light through; see `dense` in materials.ts. */
const THIN = 0.1;

/**
 * Mesh names say how a mesh is lit: `NAME` in an atlas called NAME, `trim-*` in its vertices, `panes` as glass,
 * `leaves-CUTOUT-*` as cut-outs. `far-` in front adds haze. `elsewhere` names images that lie in another stop's folder.
 * With `ring` the meshes come in from the house outwards. `glow` tints leaves, by the names of their meshes.
 */
export async function dress(context: LevelContext, glb: string, folder: string, scales: Scales, motion = makeMotion(),
  elsewhere: Record<string, string> = {}, ring?: Spread, glow?: (name: string) => Tint): Promise<House> {
  const gltf = await context.gltf(`${folder}/${glb}`);
  const image = (name: string, type: string): string => `${elsewhere[name] ?? folder}/${name}.${type}`;
  const light = Number(gltf.parser.json.extras?.light ?? 1);
  const faced = gltf.parser.json.extras?.faced === true;
  const group = new Group();
  const materials: ShaderMaterial[] = [];
  const pickables: Mesh[] = [];
  const meshes: Mesh[] = [];
  gltf.scene.updateMatrixWorld(true);
  gltf.scene.traverse((object) => { if (object instanceof Mesh) meshes.push(object); });

  await Promise.all(meshes.map(async (mesh) => {
    const parted = 'getAttribute' in mesh.geometry && mesh.geometry.hasAttribute('_part');
    const far = mesh.name.startsWith('far-');
    const name = mesh.name.replace(/^far-/, '');
    // Land lies flat; everything else in the garden stands.
    const spread = ring && { ring, middle: originOf(folder).negate(), stands: !/^(ground|land)/.test(name) };
    const options = { parted, far, spread };
    let material: ShaderMaterial;
    if (name.startsWith('trim')) {
      material = vertexMaterial(motion, light, options);
    } else if (name.startsWith('panes')) {
      const mirror = await context.texture(image('mirror', 'avif'), 'color');
      material = paneMaterial(motion, mirror, scales.mirror ?? 1, new Vector3(3, 8, 9).sub(originOf(folder)), options);
      mesh.renderOrder = 2;
    } else if (name.startsWith('leaves-')) {
      const cutout = await context.texture(image(name.split('-')[1] ?? '', 'webp'), 'color');
      material = leafMaterial(motion, cutout, light, glow?.(name), name.startsWith('leaves-leaves') ? THIN : undefined, options);
      mesh.renderOrder = 1;
    } else if (name === 'land') {
      const [atlas, ground] = await Promise.all([mesh.name, 'ground'].map((map) => context.texture(image(map, 'avif'), 'light')));
      material = landMaterial(motion, atlas, scales[mesh.name] ?? 1, { map: ground, scale: scales.ground ?? 1 }, mesh.matrixWorld.clone(), options);
    } else {
      material = atlasMaterial(motion, await context.texture(image(mesh.name, 'avif'), 'light'), scales[mesh.name] ?? 1, options);
    }
    // Outer sides only, where the file has sheets seen from either side twice: a thin blind must not fight with its back.
    if (faced && /^(trim|shell|quay)/.test(name)) material.side = FrontSide;
    (mesh.material as Material).dispose();
    mesh.material = material;
    // Storeys leave their bounding box when they rise.
    mesh.frustumCulled = !parted;
    materials.push(material);
    if (mesh.geometry.hasAttribute('_element')) pickables.push(mesh);
  }));
  group.add(gltf.scene);
  return { group, motion, pickables, materials };
}

/** `facts.json` is the element table of the GLB: row n describes `_ELEMENT` n + 1. */
export class Facts {
  private rows: IfcFact[] = [];

  /** Loads on its own; until then nothing has a name yet. */
  constructor(context: LevelContext, path: string) {
    json<IfcFact[]>(context, path).then((rows) => { this.rows = rows; }, (error: unknown) => {
      if (!context.signal.aborted) console.warn('[world] no element facts', error);
    });
  }

  describe(object: Object3D, face: number): IfcFact | null {
    if (!(object instanceof Mesh)) return null;
    const { index } = object.geometry;
    const elements = object.geometry.getAttribute('_element');
    if (!(elements instanceof BufferAttribute) && !elements) return null;
    const vertex = index ? index.getX(face * 3) : face * 3;
    return this.rows[Math.round(elements.getX(vertex)) - 1] ?? null;
  }
}

export function disposeHouse(house: House): void {
  house.group.traverse((object) => { if (object instanceof Mesh) object.geometry.dispose(); });
  for (const material of house.materials) material.dispose();
}
