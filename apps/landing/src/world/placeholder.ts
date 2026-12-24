/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Greybox stand-ins: the rough shape of each place, so the whole route can be flown before the art is in. */
import {
  BoxGeometry,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DirectionalLight,
  EdgesGeometry,
  Float32BufferAttribute,
  Group,
  HemisphereLight,
  InstancedMesh,
  LineBasicMaterial,
  LineSegments,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  PlaneGeometry,
  SphereGeometry,
} from 'three';
import type { Level, LevelContext, LevelLook } from './contract.js';
import { STOPS } from './journey.js';

const RED = 0xe30613;

/** Repeatable pseudo-random number in 0..1 for a grid cell. */
const noise = (x: number, z: number): number => {
  const v = Math.sin(x * 127.1 + z * 311.7) * 43758.5453;
  return v - Math.floor(v);
};

class Greybox {
  readonly root = new Group();
  private readonly owned: Array<{ dispose(): void }> = [];
  readonly grey = this.keep(new MeshStandardMaterial({ color: 0xb9b8b2, roughness: 0.85 }));
  readonly light = this.keep(new MeshStandardMaterial({ color: 0xe4e2db, roughness: 0.9 }));
  readonly dark = this.keep(new MeshStandardMaterial({ color: 0x3a3a38, roughness: 0.6, metalness: 0.3 }));
  readonly red = this.keep(new MeshStandardMaterial({ color: RED, roughness: 0.6 }));
  readonly line = this.keep(new LineBasicMaterial({ color: 0x55554f }));

  keep<T extends { dispose(): void }>(item: T): T {
    this.owned.push(item);
    return item;
  }

  add(geometry: BufferGeometry, material = this.grey, at: [number, number, number] = [0, 0, 0], edges = false): Mesh {
    const mesh = new Mesh(this.keep(geometry), material);
    mesh.position.set(...at);
    this.root.add(mesh);
    if (edges) mesh.add(new LineSegments(this.keep(new EdgesGeometry(geometry)), this.line));
    return mesh;
  }

  box(size: [number, number, number], at: [number, number, number], material = this.grey): Mesh {
    return this.add(new BoxGeometry(...size), material, at, true);
  }

  boxes(material: MeshStandardMaterial, items: Array<{ at: [number, number, number]; size: [number, number, number] }>): void {
    const mesh = new InstancedMesh(this.keep(new BoxGeometry(1, 1, 1)), material, items.length);
    const matrix = new Matrix4();
    items.forEach(({ at, size }, i) => mesh.setMatrixAt(i, matrix.makeScale(...size).setPosition(...at)));
    this.keep(mesh);
    this.root.add(mesh);
  }

  dispose(): void {
    for (const item of this.owned) item.dispose();
  }
}

type Build = (g: Greybox) => void;

const terrain: Build = (g) => {
  const geometry = new PlaneGeometry(160, 160, 160, 160).rotateX(-Math.PI / 2);
  const position = geometry.getAttribute('position');
  for (let i = 0; i < position.count; i += 1) {
    const x = position.getX(i);
    const z = position.getZ(i);
    const far = Math.min(1, Math.max(0, (Math.hypot(x, z) - 6) / 30));
    const ridge = Math.abs(Math.sin(x * 0.13 + Math.cos(z * 0.09) * 2)) * Math.abs(Math.cos(z * 0.11 + x * 0.04));
    position.setY(i, far * (ridge * 3.4 + noise(x, z) * 0.35));
  }
  geometry.computeVertexNormals();
  g.add(geometry, g.light);
};

const city: Build = (g) => {
  g.add(new PlaneGeometry(900, 900).rotateX(-Math.PI / 2), g.light);
  const items: Array<{ at: [number, number, number]; size: [number, number, number] }> = [];
  for (let x = -22; x <= 22; x += 1) {
    for (let z = -22; z <= 22; z += 1) {
      if (Math.abs(x) < 1 && Math.abs(z) < 1) continue;
      const h = 0.8 + noise(x, z) * 1.6;
      items.push({ at: [x * 4.4, h / 2, z * 3.6], size: [2.4 + noise(z, x) * 0.8, h, 1.4 + noise(x + 9, z)] });
    }
  }
  g.boxes(g.grey, items);
  g.box([2.6, 1.7, 1.3], [0, 0.85, 0], g.red);
};

const STOREYS: Array<[number, number]> = [[0, 13], [3.4, 13], [6.8, 13], [10.2, 9.75], [13.6, 6.5]];

const building: Build = (g) => {
  g.add(new PlaneGeometry(400, 400).rotateX(-Math.PI / 2), g.light);
  for (const [y, east] of STOREYS) {
    g.box([east + 13, 0.3, 13], [(east - 13) / 2, y + 3.25, 0]);
    g.box([east + 11.4, 3.1, 10], [(east - 13) / 2, y + 1.55, 0], g.dark);
  }
};

// The storey level's origin sits at IFC (6, -2, 6.8); the plan is the building's.
const storey: Build = (g) => {
  g.box([26, 0.3, 13], [-6, -0.15, -2]);
  for (let x = 0; x <= 8; x += 1) for (const z of [-5, 0, 5]) g.box([0.24, 2.4, 0.24], [x * 3.25 - 19, 1.2, z - 2], g.dark);
  for (const x of [-12.5, -6, -2.75]) g.box([0.15, 2.4, 5], [x, 1.2, 0.5], g.light);
  g.box([22, 2.4, 0.15], [-6.5, 1.2, -2], g.light);
};

const space: Build = (g) => {
  g.box([9, 0.05, 5], [-0.875, -1.55, 0.4], g.light);
  g.box([9, 0.05, 5], [-0.875, 1.6, 0.4], g.light);
  g.box([9, 3.1, 0.1], [-0.875, 0, -2.1], g.light);
  for (const z of [-2, 0.35, 2.9]) g.box([0.1, 3.1, 0.1], [3.6, 0, z], g.dark);
  g.box([2.4, 0.06, 1], [-0.6, -0.8, 0.4]);
  g.box([0.24, 3.1, 0.24], [1.15, 0, 0.35], g.dark);
};

const node: Build = (g) => {
  g.box([0.2, 30, 3], [0, 0, 0], g.dark);
  for (const z of [-1.5, 1.5]) g.box([2.4, 30, 0.2], [1.1, 0, z], g.dark);
  g.box([30, 0.2, 2], [-15.4, 1.6, 0]);
  g.box([30, 0.2, 2], [-15.4, -1.6, 0]);
  g.box([30, 3, 0.12], [-15.4, 0, 0]);
  g.box([0.2, 4.4, 2.4], [-0.3, 0, 0]);
  for (const y of [0.7, -0.7]) {
    for (const z of [-0.7, 0.7]) g.add(new CylinderGeometry(0.173, 0.173, 0.13, 6).rotateZ(Math.PI / 2), g.light, [-0.5, y, z]);
  }
};

const bolt: Build = (g) => {
  g.box([1, 60, 40], [2, 0, 0], g.dark);
  g.add(new CylinderGeometry(1.85, 1.85, 0.3, 48).rotateZ(Math.PI / 2), g.grey, [0.95, 0, 0]);
  g.add(new CylinderGeometry(1.73, 1.73, 1.3, 6).rotateX(Math.PI / 6).rotateZ(Math.PI / 2), g.light, [0, 0, 0], true);
};

const facets = (g: Greybox, size: number, step: number, bump: number): BufferGeometry => {
  const half = size / 2;
  const geometry = new PlaneGeometry(size, size, size / step, size / step).toNonIndexed();
  const position = geometry.getAttribute('position');
  for (let i = 0; i < position.count; i += 1) {
    const [x, y] = [position.getX(i), position.getY(i)];
    const inside = Math.abs(x) < half && Math.abs(y) < half;
    const origin = Math.hypot(x, y) < step / 2;
    position.setXYZ(i, x + (inside && !origin ? (noise(x, y) - 0.5) * step * 0.5 : 0), y, origin ? 0 : -noise(y, x) * bump);
  }
  geometry.computeVertexNormals();
  return g.keep(geometry);
};

const mesh: Build = (g) => {
  g.add(facets(g, 60, 3, 1.4), g.grey, [0, 0, 0], true).rotation.set(-0.5, -0.65, 0);
};

const point: Build = (g) => {
  g.add(new SphereGeometry(0.35, 32, 16), g.red);
  const ends: number[] = [];
  for (let i = 0; i < 6; i += 1) {
    const a = (i / 6) * Math.PI * 2 + 0.3;
    ends.push(0, 0, 0, Math.cos(a) * 30, Math.sin(a) * 30, -8 - noise(i, 1) * 6);
  }
  const geometry = g.keep(new BufferGeometry().setAttribute('position', new Float32BufferAttribute(ends, 3)));
  g.root.add(new LineSegments(geometry, g.line));
};

const bits: Build = (g) => {
  g.box([80, 0.4, 80], [0, -1.6, 0], g.dark);
  const items: Array<{ at: [number, number, number]; size: [number, number, number] }> = [];
  for (let x = -16; x <= 16; x += 1) {
    for (let z = -16; z <= 16; z += 1) {
      const h = x === 0 && z === 0 ? 1.4 : 0.4 + (noise(x, z) > 0.5 ? 0.9 : 0);
      items.push({ at: [x * 1.25, h / 2 - 1.4, z * 1.25], size: [1, h, 1] });
    }
  }
  g.boxes(g.grey, items);
};

const BUILD: Record<string, Build> = { site: terrain, city, building, storey, space, node, bolt, mesh, point, bits };

const daylight = (): LevelLook => ({ exposure: 1, background: new Color(0xc9d3dc), ink: 'dark' });
const night = (): LevelLook => ({ exposure: 1, background: new Color(0x0d0d0c), ink: 'light' });

export async function loadPlaceholder(index: number, _context: LevelContext): Promise<Level> {
  const { id } = STOPS[index];
  const g = new Greybox();
  BUILD[id]?.(g);
  const dark = index === 0 || index >= 7;
  const sun = new DirectionalLight(0xfff1dd, dark ? 1.6 : 3);
  // World anchors: towards the sun in IFC is (-0.366, -0.785, 0.5), here (x, z, -y).
  sun.position.set(-0.366, 0.5, 0.785).multiplyScalar(100);
  g.root.add(sun, new HemisphereLight(0xd8e4f2, 0x8d877c, dark ? 0.5 : 1.3));
  return { root: g.root, look: dark ? night() : daylight(), update() {}, dispose: () => g.dispose() };
}
