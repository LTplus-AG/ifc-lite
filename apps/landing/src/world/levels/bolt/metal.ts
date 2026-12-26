/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Materials for the bolt and the steel it holds, shared by the stops `bolt` and `mesh`. */
import {
  Color,
  DataTexture,
  DataUtils,
  DirectionalLight,
  EquirectangularReflectionMapping,
  HalfFloatType,
  LinearFilter,
  LinearSRGBColorSpace,
  Matrix4,
  MeshStandardMaterial,
  PMREMGenerator,
  RGBAFormat,
  ShaderChunk,
  Texture,
  Vector3,
  Vector4,
  WebGLCubeRenderTarget,
  type WebGLRenderer,
  WebGLRenderTarget,
} from 'three';
import { yieldForPaint } from '@ifc-lite/data/yield';
import { fetchFile } from '../../again.js';
import { buildSteps, rehearse as rehearseDraw } from '../../building.js';
import type { LevelContext } from '../../contract.js';
import { RANK } from '../../ready.js';
import type { Mood } from './mood.js';
import { studioPixel } from './studio.js';
import { SURFACE_ENVIRONMENT, SURFACE_LIGHT, SURFACE_NORMAL, SURFACE_PARS, SURFACE_VERTEX, SURFACE_VERTEX_PARS } from './surface.js';

/** Equirectangular sizes: the room comes as a file (env.bin), the studio is drawn here. */
const ROOM_WIDTH = 128;
const STUDIO_WIDTH = 256;

const SUN_COLOUR = new Color(1, 0.86, 0.68);

/** The sun thrown up by the lake: the same side as the sun, from just under the horizon. Y up. */
export function glint(): DirectionalLight {
  const light = new DirectionalLight(SUN_COLOUR, 0);
  light.position.set(-0.366, -0.12, 0.785);
  return light;
}

export type Kind = 'head' | 'marks' | 'washer' | 'zinc' | 'paint' | 'chalk';

/** World axes of the bolt's own frame, Y up: X is the hexagon corner the camera falls to, Z points out of the plate. */
export const BOLT_FRAME = new Matrix4().set(
  0, 0, -1, 0.625,
  0.615661475, 0.788010754, 0, 0,
  0.788010754, -0.615661475, 0, 0,
  0, 0, 0, 1,
);

function equirect(width: number, fill: (into: Uint16Array) => void): DataTexture {
  const data = new Uint16Array(width * (width / 2) * 4);
  fill(data);
  const texture = new DataTexture(data, width, width / 2, RGBAFormat, HalfFloatType, EquirectangularReflectionMapping);
  texture.colorSpace = LinearSRGBColorSpace;
  texture.minFilter = texture.magFilter = LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

function prefilter(generator: PMREMGenerator, source: DataTexture): WebGLRenderTarget {
  const target = generator.fromEquirectangular(source);
  source.dispose();
  return target;
}

interface Surroundings { room: WebGLRenderTarget; studio: WebGLRenderTarget }

/** What the steel mirrors, once per renderer: `bolt` and `mesh` see the same two pictures, and filtering them holds the page up. */
const surroundings = new WeakMap<WebGLRenderer, Promise<Surroundings>>();

/**
 * Has the filter's shaders built in the background. three offers that for the first of them only and would build the
 * others while the page waits, so this goes through a whole filtering with a renderer that builds where it should draw.
 * What it returns must be kept until the real filtering is done: with it the shaders would go.
 */
export async function rehearse(renderer: WebGLRenderer): Promise<PMREMGenerator> {
  let rehearsal: PMREMGenerator | undefined;
  const steps = rehearseDraw(renderer, (stand) => {
    rehearsal = new PMREMGenerator(stand);
    prefilter(rehearsal, equirect(4, () => undefined)).dispose();
  });
  if (!rehearsal) throw new Error('Nothing was rehearsed.');
  // The targets of the rehearsal are gone by now. One of the same kind will do.
  const blank = new WebGLCubeRenderTarget(1, { type: HalfFloatType });
  try {
    // Both stops need this, so it does not leave with the one that asked first.
    await buildSteps(renderer, rehearsal, steps.map((step) => ({ ...step, target: blank })), { rank: () => RANK.near });
  } catch (error) {
    rehearsal.dispose();
    throw error;
  } finally {
    blank.dispose();
  }
  return rehearsal;
}

async function filter(renderer: WebGLRenderer, raw: Uint16Array): Promise<Surroundings> {
  const one = DataUtils.toHalfFloat(1);
  const rehearsal = await rehearse(renderer);
  // One generator for both, so its shaders are built once.
  const generator = new PMREMGenerator(renderer);
  let room: WebGLRenderTarget | undefined;
  try {
    room = prefilter(generator, equirect(ROOM_WIDTH, (into) => {
      for (let i = 0, j = 0; i < into.length; i += 4, j += 3) {
        into[i] = raw[j];
        into[i + 1] = raw[j + 1];
        into[i + 2] = raw[j + 2];
        into[i + 3] = one;
      }
    }));
    // The page goes on between the two, and may lose the graphics card.
    await yieldForPaint();
    if (renderer.getContext().isContextLost()) throw new Error('The graphics context was lost.');
    const studio = prefilter(generator, equirect(STUDIO_WIDTH, (into) => {
      for (let y = 0; y < STUDIO_WIDTH / 2; y += 1) {
        for (let x = 0; x < STUDIO_WIDTH; x += 1) {
          const at = (y * STUDIO_WIDTH + x) * 4;
          studioPixel((x + 0.5) / STUDIO_WIDTH, (y + 0.5) / (STUDIO_WIDTH / 2)).forEach((v, c) => { into[at + c] = DataUtils.toHalfFloat(v); });
          into[at + 3] = one;
        }
      }
    }));
    return { room, studio };
  } catch (error) {
    room?.dispose();
    throw error;
  } finally {
    generator.dispose();
    rehearsal.dispose();
  }
}

/** They stay as long as the renderer does. A lost context takes their contents along, so the next visit makes them anew. */
export function surroundingsFor(renderer: WebGLRenderer, raw: Uint16Array): Promise<Surroundings> {
  const kept = surroundings.get(renderer);
  if (kept) return kept;
  const made = filter(renderer, raw);
  surroundings.set(renderer, made);
  const forget = (): void => {
    if (surroundings.get(renderer) === made) surroundings.delete(renderer);
  };
  renderer.domElement.addEventListener('webglcontextlost', forget, { once: true });
  made.catch(forget);
  return made;
}

type Rgb = readonly [number, number, number];
/** The share of red, green and blue that is left, another share for the top of a head, and what is added in light and shade alike. */
export interface Early { tint: Rgb; top?: Rgb; lift?: Rgb }

export interface Making {
  light?: { map: Texture; scale: number };
  /** While the connection stop gives way, so both show one colour. */
  early?: Early;
  /** A bolt beside the hero: centimetres above it, and its turn in radians. */
  beside?: { up: number; turn: number };
}

export interface Steel {
  make(kind: Kind, how?: Making): MeshStandardMaterial;
  set(mood: Mood): void;
  dispose(): void;
}

/**
 * `unit` is how many bolt centimetres one level unit is, `shift` the bolt's anchor in level units: the shader works
 * in centimetres about the anchor whichever level draws.
 */
export async function loadSteel(context: LevelContext, unit: number, shift: [number, number, number]): Promise<Steel> {
  const [micro, grain, wrench, seal, finish, paint, relief, env] = await Promise.all([
    context.texture('bolt/micro.avif', 'data'),
    context.texture('bolt/grain.avif', 'data'),
    context.texture('bolt/wrench.avif', 'data'),
    context.texture('bolt/seal.avif', 'data'),
    context.texture('bolt/finish.avif', 'data'),
    context.texture('bolt/paint.avif', 'data'),
    context.texture('bolt/relief.avif', 'data'),
    fetchFile(context.asset('bolt/env.bin'), context),
  ]);
  const raw = new Uint16Array(await env.arrayBuffer());
  context.signal.throwIfAborted();
  const { room, studio } = await surroundingsFor(context.renderer, raw);
  const shared = {
    toBolt: { value: new Vector4(-shift[0] * unit, -shift[1] * unit, -shift[2] * unit, unit) },
    microMap: { value: micro },
    grainMap: { value: grain },
    wrenchMap: { value: wrench },
    sealMap: { value: seal },
    finishMap: { value: finish },
    paintMap: { value: paint },
    reliefMap: { value: relief },
    studioMap: { value: studio.texture },
    studio: { value: 0 },
    room: { value: 1 },
    closeness: { value: 0 },
    reach: { value: 0 },
    dusk: { value: 0 },
    aside: { value: 0 },
    open: { value: 0 },
    sink: { value: 0 },
    sunlight: { value: new Color() },
  };
  const made: MeshStandardMaterial[] = [];
  const tints: Array<{ now: Color; early: Color; late: Color }> = [];

  const make: Steel['make'] = (kind, { light, early, beside } = {}) => {
    const onHead = kind === 'head' || kind === 'marks';
    const material = new MeshStandardMaterial();
    material.name = `bolt ${kind}`;
    material.envMap = room.texture;
    material.metalness = 1;
    const defines: Record<string, unknown> = { ...material.defines };
    if (kind === 'paint' || kind === 'chalk') defines[kind.toUpperCase()] = '';
    else defines.ZINC = '';
    if (onHead) defines.HEAD = defines.NEAR_PLATE = '';
    else defines.HAS_MM = '';
    if (kind === 'washer') defines.BY_HEAD = '';
    if (beside) defines.OTHER = '';
    material.defines = defines;
    if (light) {
      light.map.channel = 1;
      material.lightMap = light.map;
      // The bake is reflected light for a white surface; three wants irradiance, pi times that.
      material.lightMapIntensity = light.scale * Math.PI;
    }
    const own = { tint: { value: new Color(1, 1, 1) }, tintTop: { value: new Color(1, 1, 1) }, lift: { value: new Color(0, 0, 0) }, other: { value: beside ? new Vector3(beside.up, Math.cos(beside.turn), Math.sin(beside.turn)) : null } };
    if (early) {
      tints.push({ now: own.tint.value, early: new Color(...early.tint), late: new Color(1, 1, 1) });
      tints.push({ now: own.tintTop.value, early: new Color(...(early.top ?? early.tint)), late: new Color(1, 1, 1) });
      tints.push({ now: own.lift.value, early: new Color(...(early.lift ?? [0, 0, 0])), late: new Color(0, 0, 0) });
    }
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, shared, { tint: own.tint, tintTop: own.tintTop, lift: own.lift }, beside ? { other: own.other } : {});
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\n${SURFACE_VERTEX_PARS}`)
        .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>\n${SURFACE_VERTEX}`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\n${SURFACE_PARS}`)
        .replace('#include <envmap_physical_pars_fragment>', SURFACE_ENVIRONMENT)
        .replace('#include <normal_fragment_maps>', SURFACE_NORMAL)
        .replace('#include <lights_fragment_begin>', ShaderChunk.lights_fragment_begin.replace(
          'getDirectionalLightInfo( directionalLight, directLight );',
          'getDirectionalLightInfo( directionalLight, directLight );\n\t\tdirectLight.color *= lightBand();',
        ))
        .replace('#include <opaque_fragment>', `${SURFACE_LIGHT}\n#include <opaque_fragment>`);
    };
    material.customProgramCacheKey = () => `bolt-${kind}${beside ? '-beside' : ''}`;
    made.push(material);
    return material;
  };

  return {
    make,
    set(mood) {
      shared.studio.value = mood.studio;
      shared.room.value = mood.room;
      shared.closeness.value = mood.closeness;
      shared.reach.value = mood.reach;
      shared.dusk.value = mood.dusk;
      shared.aside.value = mood.aside;
      shared.open.value = mood.open;
      shared.sink.value = mood.sink;
      shared.sunlight.value.copy(SUN_COLOUR).multiplyScalar(mood.sun);
      for (const { now, early, late } of tints) now.lerpColors(late, early, mood.early);
    },
    dispose() {
      for (const material of made) material.dispose();
    },
  };
}
