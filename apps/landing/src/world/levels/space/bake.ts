/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What the bakes of the room and of the connection have in common: the sheet of scales and the GLB with its groups. */
import { Float32BufferAttribute, Group, Mesh, Vector3 } from 'three';
import type { LevelContext } from '../../contract.js';
import { bakedMaterial, followWires, ifcToLevel, NO_SECTION, type Room, type Sheen } from './baked.js';

/** `<stop>.json`, written by world/blender/space_pack.py. */
interface BakeSheet {
  /** expressId behind each part number; 0 is not in the model. */
  parts: number[];
  /** Linear value that white stands for, per group. */
  groups: Record<string, number>;
  probe: number;
  view: { scale: number; window: [number, number, number, number] };
  /** Only where a level looks out of the building. */
  around?: { scale: number; window: [number, number, number, number] };
}

type Point = readonly [number, number, number];

export interface BakeOptions {
  stop: string;
  /** Level origin in IFC metres, and metres per level unit. */
  focus: Point;
  unit: number;
  /** All in IFC metres. */
  eye: Point;
  probeAt: Point;
  box: { min: Point; max: Point };
  sheen: Record<string, Sheen>;
}

export interface Baked {
  group: Group;
  sheet: BakeSheet;
  room: Room;
  meshes: Map<string, Mesh>;
}

/** One step of the phone's texture coordinates, which come as small whole numbers; see world/blender/space_phone.mjs. */
const STEP = 32 / 65535;

function restoreCoordinates({ geometry }: Mesh): void {
  const uv = geometry.getAttribute('uv');
  if (!uv || uv.normalized || uv.array instanceof Float32Array) return;
  const values = Float32Array.from({ length: uv.count * 2 }, (_, i) => (i % 2 ? uv.getY(i >> 1) : uv.getX(i >> 1)) * STEP);
  geometry.setAttribute('uv', new Float32BufferAttribute(values, 2));
}

export async function loadBaked(context: LevelContext, options: BakeOptions): Promise<Baked> {
  const { stop } = options;
  const [sheet, gltf, probe] = await Promise.all([
    fetch(context.asset(`${stop}/${stop}.json`), { signal: context.signal }).then((response) => {
      if (!response.ok) throw new Error(`${stop}.json: ${response.status}`);
      return response.json() as Promise<BakeSheet>;
    }),
    context.gltf(`${stop}/${stop}.glb`),
    context.texture(`${stop}/probe.webp`, 'data'),
  ]);
  const toLevel = ifcToLevel(options.focus, options.unit);
  const place = (p: Point): Vector3 => new Vector3(...p).applyMatrix4(toLevel);
  const [a, b] = [place(options.box.min), place(options.box.max)];
  const room: Room = {
    probe,
    probeScale: sheet.probe,
    center: place(options.probeAt),
    min: a.clone().min(b),
    max: a.clone().max(b),
    eye: place(options.eye),
    top: { value: NO_SECTION },
  };
  // The GLB is already Y up in building metres; only the origin and the unit change.
  const group = new Group();
  const [fx, fy, fz] = options.focus;
  group.scale.setScalar(1 / options.unit);
  group.position.set(-fx, -fz, fy).divideScalar(options.unit);
  group.add(gltf.scene);
  const meshes = new Map<string, Mesh>();
  gltf.scene.traverse((object) => {
    if (!(object instanceof Mesh)) return;
    restoreCoordinates(object);
    meshes.set(object.name, object);
  });
  await Promise.all(Object.entries(sheet.groups).map(async ([name, scale]) => {
    const mesh = meshes.get(name);
    if (!mesh) throw new Error(`${stop}.glb has no mesh ${name}`);
    const light = await context.texture(`${stop}/${name}.webp`, 'data');
    mesh.material = bakedMaterial(light, scale, room, options.sheen[name]);
    followWires(mesh);
  }));
  return { group, sheet, room, meshes };
}

export function disposeBaked({ meshes }: Baked): void {
  for (const mesh of meshes.values()) {
    mesh.geometry.dispose();
    for (const material of [mesh.material].flat()) material.dispose();
  }
}
