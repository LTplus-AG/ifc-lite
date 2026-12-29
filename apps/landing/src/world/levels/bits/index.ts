/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Stop 9: inside the decimal point lies the index the parser builds, bit by bit. One lit bit holds the next world. */
import {
  Box3, BoxGeometry, BufferAttribute, BufferGeometry, Color, DataTexture, Group, InstancedBufferAttribute, InstancedBufferGeometry,
  LinearFilter, LinearMipmapLinearFilter, MathUtils, Mesh, NoColorSpace, PlaneGeometry, RGBAFormat, ShaderMaterial, Vector2, Vector3, Vector4,
  type IUniform, type PerspectiveCamera, type Texture,
} from 'three';
import type { IfcFact, Level, LevelContext, LevelFrame } from '../../contract.js';
import type { Field, IndexRows } from '../point/field.js';
import { openSource, type Shown } from '../point/source.js';
import {
  AVENUES, bitOf, CELLS, CENTRE, COLUMNS, FLOOR, MAP, paintDie, PITCH, ROW_X, ROWS, SIDE, valueOf, ZERO,
} from './die.js';
import { buildPlayhead } from './playhead.js';
import {
  BLOCK_FRAGMENT, BLOCK_VERTEX, FLOOR_FRAGMENT, FLOOR_VERTEX, LABEL_FRAGMENT, LABEL_VERTEX,
} from './die.glsl.js';

/** A block one unit wide and high with a chamfer round its top. Its foot is stretched to the height of the bit. */
function blockGeometry(chamfer: number): BufferGeometry {
  const position: number[] = [];
  const normal: number[] = [];
  const quad = (points: number[][], n: number[]): void => {
    for (const i of [0, 1, 2, 0, 2, 3]) {
      position.push(...points[i]);
      normal.push(...n);
    }
  };
  const [a, b] = [0.5, 0.5 - chamfer];
  const low = 1 - chamfer;
  const s = Math.SQRT1_2;
  quad([[-b, 1, b], [b, 1, b], [b, 1, -b], [-b, 1, -b]], [0, 1, 0]);
  for (let turn = 0; turn < 4; turn += 1) {
    const [c, d] = [[1, 0], [0, 1], [-1, 0], [0, -1]][turn];
    const spin = ([x, y, z]: number[]): number[] => [x * c + z * d, y, z * c - x * d];
    quad([[-a, low, a], [a, low, a], [b, 1, b], [-b, 1, b]].map(spin), spin([0, s, s]));
    quad([[-a, 0, a], [a, 0, a], [a, low, a], [-a, low, a]].map(spin), spin([0, 0, 1]));
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(position), 3));
  geometry.setAttribute('normal', new BufferAttribute(new Float32Array(normal), 3));
  return geometry;
}

/** x, z, height and light of every block. */
function cityBlocks(index: IndexRows): Float32Array {
  const data = new Float32Array(CELLS.length * ROWS * 4);
  let o = 0;
  for (let r = 0; r < ROWS; r += 1) {
    for (const cell of CELLS) {
      const lit = bitOf(index, cell, r);
      data.set([ROW_X[r], cell.z, lit ? COLUMNS[cell.column].height : ZERO, lit], o);
      o += 4;
    }
  }
  return data;
}

function cityGeometry(index: IndexRows): InstancedBufferGeometry {
  const block = blockGeometry(0.045);
  const geometry = new InstancedBufferGeometry();
  geometry.setAttribute('position', block.getAttribute('position'));
  geometry.setAttribute('normal', block.getAttribute('normal'));
  geometry.setAttribute('block', new InstancedBufferAttribute(cityBlocks(index), 4));
  // A number of its own for every block, in steps a float holds exactly. Made here, because sines of large numbers come out
  // differently on every graphics chip, and the still would show other lights than the live picture.
  const seeds = Float32Array.from({ length: CELLS.length * ROWS }, (_, i) => {
    const mixed = Math.imul(i + 3, 0x9e3779b1);
    const again = Math.imul(mixed ^ (mixed >>> 15), 0x85ebca6b);
    return ((again ^ (again >>> 13)) >>> 22) / 1024;
  });
  geometry.setAttribute('seed', new InstancedBufferAttribute(seeds, 1));
  geometry.instanceCount = CELLS.length * ROWS;
  return geometry;
}

/** Column names, milled into the clear strip in front of each column. */
function labelGeometry(): BufferGeometry {
  const position: number[] = [];
  const uv: number[] = [];
  const centre: number[] = [];
  const em = 1.5;
  const width = 0.618 * em;
  const every = 72;
  for (const { column, z } of AVENUES) {
    const name = nameOf(column);
    // Half a turn from the origin, so none is in the frame at rest: the page has its headline and its text there.
    const middle = every / 2;
    for (let turn = -1; turn <= 1; turn += 1) {
      [...name].forEach((letter, i) => {
        const code = letter.charCodeAt(0) - 32;
        const x0 = middle + turn * every + (i - name.length / 2) * width;
        if (!code || x0 < ROW_X[0] || x0 > ROW_X[ROWS - 1]) return;
        const [u0, v0] = [((code % 16) * 64 + 2) / 1024, (Math.floor(code / 16) * 128) / 768];
        const [u1, v1] = [u0 + 60 / 1024, v0 + 128 / 768];
        const foot = z + (0.35 + 30 / 97) * em;
        const head = foot - (128 / 97) * em;
        const corners = [[x0, foot, u0, v1], [x0 + width, foot, u1, v1], [x0 + width, head, u1, v0], [x0, head, u0, v0]];
        for (const c of [0, 1, 2, 0, 2, 3]) {
          position.push(corners[c][0], FLOOR + 0.02, corners[c][1]);
          uv.push(corners[c][2], corners[c][3]);
          centre.push(middle + turn * every, z);
        }
      });
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(position), 3));
  geometry.setAttribute('centre', new BufferAttribute(new Float32Array(centre), 2));
  geometry.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
  return geometry;
}

/** Two triangles per bit, in the order of the blocks, only for the pointer. */
function pickGeometry(index: IndexRows): BufferGeometry {
  const position = new Float32Array(CELLS.length * ROWS * 18);
  let o = 0;
  for (let r = 0; r < ROWS; r += 1) {
    for (const cell of CELLS) {
      const y = FLOOR + (bitOf(index, cell, r) ? COLUMNS[cell.column].height : ZERO);
      const h = PITCH / 2;
      for (const [dx, dz] of [[-h, h], [h, h], [h, -h], [-h, h], [h, -h], [-h, -h]]) {
        position.set([ROW_X[r] + dx, y, cell.z + dz], o);
        o += 3;
      }
    }
  }
  return new BufferGeometry().setAttribute('position', new BufferAttribute(position, 3));
}

/** The column as the parser declares it. */
function nameOf(column: number): string {
  const { key, bytes } = COLUMNS[column];
  return key === 'text' ? 'source bytes' : `${key} ${bytes === 2 ? 'Uint16Array' : 'Uint32Array'}`;
}

const hex = (byte: number): string => `0x${byte.toString(16).toUpperCase().padStart(2, '0')}`;

/** What one block means: its byte, its column, its value, and the record its row belongs to. */
function factOfBit({ index, file, names }: Field, face: number): IfcFact | null {
  const block = Math.floor(face / 2);
  const cell = CELLS[block % CELLS.length];
  const r = Math.floor(block / CELLS.length);
  if (!cell || r >= ROWS) return null;
  // Before the first record, after the last one, or past the end of the file.
  if (!index.expressIds[r]) return null;
  const value = valueOf(index, cell.column, r);
  const byte = Math.floor(value / 2 ** (cell.byte * 8)) % 256;
  const { key, bytes } = COLUMNS[cell.column];
  const text = key === 'text';
  // A byte of the text belongs to the line it stands in, which is not the record its neighbours in the row describe.
  const row = text ? index.byteOffsets.findLastIndex((offset) => offset <= index.textFirst + r) : r;
  if (row < 0) return null;
  const written = index.typeNames[String(index.typeIndices[row])] ?? '';
  const type = names[written] ?? written;
  const shown = text ? (value === 10 ? 'line feed' : value === 13 ? 'carriage return' : `"${String.fromCharCode(value)}"`)
    : key === 'typeIndices' ? `${value}, ${type}` : key === 'expressIds' ? `#${value}` : String(value);
  const where = text ? `byte ${index.textFirst + r} of ${file}` : `byte ${cell.byte} of ${bytes} in row ${index.first + r}`;
  const property = (label: string, content: string) => ({ set: 'Columnar store', name: label, value: content });
  return {
    expressId: index.expressIds[row], type, name: '', globalId: '',
    properties: [
      // The page shows three of them.
      property(nameOf(cell.column), shown),
      property('Byte', `${hex(byte)}, ${byte.toString(2).padStart(8, '0')}, ${where}`),
      property('Bit', `${cell.bit} is ${bitOf(index, cell, r)}`),
    ],
  };
}

export function dieTexture({ field, own }: Shown): DataTexture {
  const texture = new DataTexture(own?.paint ?? paintDie(field.index), MAP, MAP, RGBAFormat);
  texture.colorSpace = NoColorSpace;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

/** Seconds a block takes to its new height, and until the change has run from the lit bit to the rims. */
const MOVE = 0.5;
const SPREAD = 0.9;

/**
 * While the camera falls, the land on the lit bit turns from gold to night: first its lamps, which then have the strength
 * of those in the site level, and the ground evenly until that level has taken over, see PORTAL in composer.ts.
 */
const DRIFT = { lamps: [0.36, 0.52], ground: [0.34, 0.46], rim: [0.36, 0.47] } as const;

export async function load(context: LevelContext): Promise<Level> {
  const [source, type, land, lamps] = await Promise.all([
    openSource(context), context.texture('point/type.webp', 'data'),
    context.texture('bits/land.webp', 'data'), context.texture('bits/lamps.webp', 'data'),
  ]);
  let { shown } = source;
  let die = dieTexture(shown);
  const uniforms: Record<string, IUniform> = {
    uDie: { value: die as Texture }, uType: { value: type }, uPixel: { value: 0.001 }, uMode: { value: 0 }, uTime: { value: 0 },
    uLand: { value: land }, uLamps: { value: lamps }, uDrift: { value: new Vector3() }, uFit: { value: new Vector2(1, 0) },
  };
  const shader = (vertexShader: string, fragmentShader: string): ShaderMaterial =>
    new ShaderMaterial({ vertexShader, fragmentShader, uniforms });

  const root = new Group();
  const city = new Mesh(cityGeometry(shown.field.index), shader(BLOCK_VERTEX, BLOCK_FRAGMENT));
  const base = new Mesh(new BoxGeometry(SIDE, 149, SIDE), shader(FLOOR_VERTEX, FLOOR_FRAGMENT));
  base.position.set(CENTRE.x, FLOOR - 74.5, CENTRE.z);
  const below = new Mesh(new PlaneGeometry(9000, 9000).rotateX(-Math.PI / 2), base.material);
  below.position.y = FLOOR - 149;
  const labels = new Mesh(labelGeometry(), shader(LABEL_VERTEX, LABEL_FRAGMENT));
  (labels.material as ShaderMaterial).transparent = true;
  (labels.material as ShaderMaterial).depthWrite = false;
  const pick = new Mesh(pickGeometry(shown.field.index), new ShaderMaterial({ visible: false }));
  city.frustumCulled = false;
  root.add(base, below, city, labels, pick);

  // Another file: from the lit bit outwards, every block moves to its new height.
  const blocks = city.geometry.getAttribute('block') as InstancedBufferAttribute;
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  let turned: { from: Float32Array; to: Float32Array; since: number; painted: boolean } | null = null;
  const paint = (): void => {
    die.dispose();
    die = dieTexture(shown);
    uniforms.uDie.value = die;
  };
  const turn = (): void => {
    if (!turned) return;
    const { from, to, since } = turned;
    const now = (performance.now() - since) / 1000;
    const { array } = blocks;
    for (let o = 0; o < to.length; o += 4) {
      const away = Math.hypot(to[o], to[o + 1]) / SIDE;
      const k = MathUtils.smoothstep(now - away * SPREAD, 0, MOVE);
      array[o + 2] = from[o + 2] + (to[o + 2] - from[o + 2]) * k;
      array[o + 3] = from[o + 3] + (to[o + 3] - from[o + 3]) * k;
    }
    blocks.needsUpdate = true;
    if (!turned.painted && now > MOVE) {
      turned.painted = true;
      paint();
    }
    if (now > MOVE + SPREAD) turned = null;
    else context.invalidate();
  };
  const leave = source.follow((next) => {
    shown = next;
    const { index } = next.field;
    pick.geometry.dispose();
    pick.geometry = pickGeometry(index);
    turned = {
      from: Float32Array.from(blocks.array), to: cityBlocks(index),
      since: calm.matches ? -Infinity : performance.now(), painted: false,
    };
  });

  const life = buildPlayhead(uniforms.uDie);
  const viewport = new Vector4();
  base.onBeforeRender = (renderer, _scene, camera) => {
    renderer.getCurrentViewport(viewport);
    const { fov, aspect } = camera as PerspectiveCamera;
    uniforms.uPixel.value = (2 * Math.tan((fov * Math.PI) / 360)) / Math.max(1, viewport.w);
    // A smaller name fits whole on an upright screen.
    const narrow = aspect < 0.8;
    (uniforms.uFit.value as Vector2).set(narrow ? 0.8 : 1, narrow ? -2.1 : 0);
  };
  base.renderOrder = -1;

  return {
    root,
    look: {
      exposure: 1, background: new Color(0x0e0e0c), ink: 'light', bloom: 0.25, paints: ['drawing', 'mesh'], occlusion: 0,
      focus: { distance: 36, strength: 0.35 },
    },
    update({ mode, time, t }: LevelFrame) {
      turn();
      (uniforms.uDrift.value as Vector3).set(MathUtils.smoothstep(t, ...DRIFT.lamps), MathUtils.smoothstep(t, ...DRIFT.ground), MathUtils.smoothstep(t, ...DRIFT.rim));
      uniforms.uMode.value = mode === 'drawing' ? 1 : mode === 'mesh' ? 2 : 0;
      uniforms.uTime.value = time;
    },
    // Full frame before the other blocks shrink to a strip along the horizon.
    portal: { flood: [0.66, 0.82] },
    replaces: new Box3(
      new Vector3(CENTRE.x - SIDE / 2, FLOOR - 150, CENTRE.z - SIDE / 2),
      new Vector3(CENTRE.x + SIDE / 2, 1, CENTRE.z + SIDE / 2),
    ),
    // The plate shows terrace.ifc.
    get still() { return !shown.own && !turned; },
    life,
    pickables: [pick],
    describe: (object, face) => (object === pick ? factOfBit(shown.field, face) : null),
    dispose() {
      leave();
      life.dispose();
      for (const mesh of [city, base, below, labels, pick]) {
        mesh.geometry.dispose();
        (mesh.material as ShaderMaterial).dispose();
      }
      die.dispose();
    },
  };
}
