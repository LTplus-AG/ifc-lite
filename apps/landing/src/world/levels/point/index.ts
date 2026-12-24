/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Stop 8: one vertex of the bolt, the line of the file that made it, and the lines that cite it. */
import {
  BackSide, BufferAttribute, BufferGeometry, Color, DataTexture, Group, LinearFilter, Mesh, NearestFilter,
  RGBAFormat, ShaderMaterial, SphereGeometry, Vector2, Vector4, type IUniform, type PerspectiveCamera, type WebGLRenderer,
} from 'three';
import type { Level, LevelContext, LevelFrame, Quality } from '../../contract.js';
import { dieTexture } from '../bits/index.js';
import { MAX_BANDS } from './common.glsl.js';
import { factOf } from './field.js';
import { compose, type Layout } from './layout.js';
import { buildPulse } from './pulse.js';
import { openSource, type Shown } from './source.js';
import { BACKDROP_FRAGMENT, SPHERE_FRAGMENT, SPHERE_VERTEX, TABLE_FRAGMENT, TABLE_VERTEX } from './table.glsl.js';
import { buildThreads, type Threads } from './threads.js';
import { ADVANCE, BALL, DOT, DOT_ORIGIN, EM, FALL, HERO_Z, PITCH, SPHERE, surface } from './type.js';

const STEPS: Record<Quality, { MARCH_STEPS: number; SHADOW_STEPS: number }> = {
  low: { MARCH_STEPS: 16, SHADOW_STEPS: 3 },
  medium: { MARCH_STEPS: 28, SHADOW_STEPS: 6 },
  high: { MARCH_STEPS: 48, SHADOW_STEPS: 10 },
};

const ramp = (from: number, to: number, t: number): number => {
  const k = Math.min(1, Math.max(0, (t - from) / (to - from)));
  return k * k * (3 - 2 * k);
};

/** Seconds in which the letters of one file sink into the table, and those of the next one rise. */
const SINK = 0.45;
const RISE = 1.9;

/** The table: flat under the line, falling away behind it, wide enough for any frame. */
function tableGeometry(): BufferGeometry {
  const position: number[] = [];
  const along: number[] = [];
  const slope: number[] = [];
  const index: number[] = [];
  const stops: number[] = [];
  for (let v = -14; v < FALL.from; v += 4) stops.push(v);
  for (let v = FALL.from; v < FALL.to; v += 0.5) stops.push(v);
  stops.push(FALL.to, 60, 140, 400);
  stops.forEach((v, i) => {
    const at = surface(v);
    for (const x of [-300, 300]) {
      position.push(x, at.y, at.z);
      along.push(v);
      slope.push(at.slope);
    }
    if (i) index.push(i * 2 - 2, i * 2 - 1, i * 2, i * 2, i * 2 - 1, i * 2 + 1);
  });
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(position), 3));
  geometry.setAttribute('along', new BufferAttribute(new Float32Array(along), 1));
  geometry.setAttribute('slope', new BufferAttribute(new Float32Array(slope), 1));
  geometry.setIndex(index);
  return geometry;
}

/** One rectangle per piece of a line, only for the pointer. */
function pickGeometry(layout: Layout): BufferGeometry {
  const position: number[] = [];
  const index: number[] = [];
  for (const slug of layout.slugs) {
    const band = slug.band;
    const size = EM * band.scale;
    const x = band.left + (slug.column - band.column) * ADVANCE * size;
    const v = band.front + (band.row + band.rows - 1 - slug.row) * PITCH * size;
    const base = position.length / 3;
    for (const [dx, dv] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
      const { y, z } = surface(v + dv * PITCH * size);
      position.push(x + dx * slug.text.length * ADVANCE * size, y + 0.02, z);
    }
    index.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(position), 3));
  geometry.setIndex(index);
  return geometry;
}

export async function load(context: LevelContext): Promise<Level> {
  const [source, type] = await Promise.all([openSource(context), context.texture('point/type.webp', 'data')]);
  let { shown } = source;
  type.generateMipmaps = false;
  type.minFilter = LinearFilter;
  type.needsUpdate = true;

  let die = dieTexture(shown);
  const uniforms: Record<string, IUniform> = {
    uGrid: { value: null },
    uType: { value: type },
    uBands: { value: Array.from({ length: MAX_BANDS }, () => new Vector4()) },
    uLeft: { value: Array.from({ length: MAX_BANDS }, () => new Vector2()) },
    uFlank: { value: new Vector4() },
    uBandCount: { value: 0 },
    uRaise: { value: new Vector4(1, 1, 1, 1) },
    uAwake: { value: 1 },
    uPixel: { value: 0.001 },
    uFocus: { value: new Vector2(14, 0.030) },
    uMode: { value: 0 },
    uPaper: { value: 0 },
    uHeroZ: { value: HERO_Z },
    uDie: { value: die },
    uDot: { value: new Vector4(DOT_ORIGIN[0], HERO_Z - DOT_ORIGIN[2], DOT.side * EM, 0) },
  };
  const shader = (vertexShader: string, fragmentShader: string): ShaderMaterial =>
    new ShaderMaterial({ vertexShader, fragmentShader, uniforms, defines: { ...STEPS[context.quality] } });

  const root = new Group();
  const table = new Mesh(tableGeometry(), shader(TABLE_VERTEX, TABLE_FRAGMENT));
  const ball = new Mesh(new SphereGeometry(SPHERE, 128, 64), shader(SPHERE_VERTEX, SPHERE_FRAGMENT));
  ball.position.set(...BALL);
  const backdrop = new Mesh(new SphereGeometry(900, 48, 24), shader(SPHERE_VERTEX, BACKDROP_FRAGMENT));
  (backdrop.material as ShaderMaterial).side = BackSide;
  (backdrop.material as ShaderMaterial).depthWrite = false;
  backdrop.renderOrder = -1;
  const pick = new Mesh(new BufferGeometry(), new ShaderMaterial({ visible: false }));
  table.frustumCulled = backdrop.frustumCulled = false;
  root.add(backdrop, table, ball, pick);

  let layout: Layout | null = null;
  let threads: Threads | null = null;
  let narrow: boolean | null = null;
  const pulse = buildPulse(uniforms.uPixel as { value: number });
  let threadAmount = 1;
  let threadStrength = 1;
  const arrange = (next: boolean): void => {
    if (narrow === next) return;
    narrow = next;
    layout = compose(shown.field, next);
    const grid = new DataTexture(layout.grid, layout.columns, layout.rows, RGBAFormat);
    grid.minFilter = grid.magFilter = NearestFilter;
    grid.needsUpdate = true;
    (uniforms.uGrid.value as DataTexture | null)?.dispose();
    uniforms.uGrid.value = grid;
    uniforms.uBandCount.value = layout.bands.length;
    layout.bands.slice(0, MAX_BANDS).forEach((band, i) => {
      (uniforms.uBands.value as Vector4[])[i].set(band.front, band.scale, band.row, band.rows);
      (uniforms.uLeft.value as Vector2[])[i].set(band.left, band.right);
    });
    (uniforms.uFlank.value as Vector4).set(layout.flank.left, layout.flank.front, layout.flank.column, layout.flank.rows);
    pick.geometry.dispose();
    pick.geometry = pickGeometry(layout);
    if (threads) {
      root.remove(...threads.meshes);
      threads.dispose();
    }
    threads = buildThreads(shown.field, layout);
    root.add(...threads.meshes);
    pulse.along(threads.meshes[1].geometry, threads.meshes[0].geometry);
  };

  const viewport = new Vector4();
  const measure = (renderer: WebGLRenderer, camera: PerspectiveCamera): void => {
    renderer.getCurrentViewport(viewport);
    const pixel = (2 * Math.tan((camera.fov * Math.PI) / 360)) / Math.max(1, viewport.w);
    uniforms.uPixel.value = pixel;
    const [x, y, z] = DOT_ORIGIN;
    (uniforms.uFocus.value as Vector2).x = Math.hypot(camera.position.x - x, camera.position.y - y, camera.position.z - z);
    threads?.draw(threadAmount, threadStrength, pixel);
  };
  backdrop.onBeforeRender = (renderer, _scene, camera) => measure(renderer, camera as PerspectiveCamera);

  // Another file: its letters rise where the old ones sank.
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  let turned: { next: Shown | null; since: number } | null = null;
  const show = (next: Shown): void => {
    shown = next;
    die.dispose();
    die = dieTexture(next);
    uniforms.uDie.value = die;
    narrow = null;
  };
  /** Seconds since the letters began to rise, negative while the old ones sink. */
  const turn = (): number => {
    if (!turned) return RISE;
    const now = performance.now();
    let since = (now - turned.since) / 1000 - SINK;
    if (since >= 0 && turned.next) {
      show(turned.next);
      // Setting the new lines may have taken a while. They start from there.
      turned = { next: null, since: performance.now() - SINK * 1000 };
      since = 0;
    }
    if (since >= RISE) turned = null;
    else context.invalidate();
    return since;
  };
  const leave = source.follow((next) => {
    if (calm.matches) show(next);
    else turned = { next, since: turned?.next ? turned.since : performance.now() };
  });

  const size = new Vector2();
  const update = ({ t, mode }: LevelFrame): void => {
    const since = turn();
    const risen = (from: number, to: number): number => (since < 0 ? 1 - ramp(-SINK, -0.05, since) : ramp(from, to, since));
    context.renderer.getSize(size);
    arrange(size.x / Math.max(1, size.y) < 0.8);
    uniforms.uMode.value = mode === 'drawing' ? 1 : mode === 'mesh' ? 2 : 0;
    const raise = uniforms.uRaise.value as Vector4;
    raise.w = ramp(-0.55, -0.32, t) * risen(0, 0.5);
    raise.z = ramp(-0.38, -0.14, t) * risen(0.15, 0.7);
    raise.y = ramp(-0.3, -0.05, t) * risen(0.4, 1);
    raise.x = ramp(-0.42, -0.1, t) * risen(0.3, 1.1);
    uniforms.uAwake.value = 0.12 + 0.88 * ramp(-0.7, -0.1, t);
    // The mesh level's white ball until that one has gone (its `fade.out`), then steel.
    uniforms.uPaper.value = 1 - ramp(-0.26, -0.04, t);
    threadAmount = ramp(-0.32, 0, t) * (since < 0 ? 1 : ramp(0.7, RISE, since));
    threadStrength = (1 - ramp(0.04, 0.22, t)) * (since < 0 ? risen(0, 0) : 1);
    threads?.show(threadAmount, threadStrength, uniforms.uMode.value as number);
    (uniforms.uFocus.value as Vector2).y = 0.030 * (1 - ramp(0.05, 0.3, t));
    (uniforms.uDot.value as Vector4).w = ramp(0.06, 0.42, t);
  };
  update({ t: 0, time: 0, dt: 0, pointer: { x: 0, y: 0 }, mode: 'render', lap: 0 });

  return {
    root,
    look: { exposure: 1, background: new Color(0x0e0e0c), ink: 'light', paints: ['drawing', 'mesh'], occlusion: 0 },
    update,
    // The plate shows terrace.ifc.
    get still() { return !shown.own && !turned; },
    life: pulse.life,
    pickables: [pick],
    describe(object, face) {
      if (object !== pick || !layout) return null;
      const slug = layout.slugs[Math.floor(face / 2)];
      return slug ? factOf(slug.line, shown.field.names) : null;
    },
    dispose() {
      leave();
      pulse.life.dispose();
      for (const mesh of [table, ball, backdrop, pick]) {
        mesh.geometry.dispose();
        (mesh.material as ShaderMaterial).dispose();
      }
      (uniforms.uGrid.value as DataTexture | null)?.dispose();
      threads?.dispose();
      die.dispose();
    },
  };
}
