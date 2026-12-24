/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The house rises out of its plot while the camera comes down to it: a horizontal cut climbs through the finished
 * building, storey by storey, and the red of the plot rides on it as a closed slab. It follows the scroll position
 * alone, so it sinks again on the way back.
 */
import { BoxGeometry, Mesh, ShaderMaterial, type Vector3 } from 'three';
import anchors from '../../../../world/anchors.json';
import { EVERYWHERE } from './materials.js';

/** In the t of level `building`: nothing stands before `from`, everything from `to` on. */
const RISE = { from: -0.64, to: -0.31 } as const;
/** From here on garden, lake and hills replace the city's, from the house outwards; at `to` they reach the horizon. */
const SPREAD = { from: -0.26, to: -0.12, start: 15, end: 9000 } as const;

const { footprint, storeys, roof, slab } = anchors.building;
/** What stands on the roof is part of the last step. */
const TOP = 19.5;
/** The cut comes to rest half way through each floor slab. */
const steps = [0, ...storeys.slice(1).map((storey) => storey.elevation - slab / 2), roof - slab / 2, TOP];

/** Metres above the ground floor up to which the house stands at t; Infinity once it is finished. */
export function heightAt(t: number, still = false): number {
  if (t >= RISE.to) return Infinity;
  if (still) return t >= RISE.from ? Infinity : 0;
  const climbed = Math.max(0, (t - RISE.from) / (RISE.to - RISE.from)) * (steps.length - 1);
  const step = Math.min(steps.length - 2, Math.floor(climbed));
  // Each storey starts quickly and settles before the next one follows.
  const share = 1 - (1 - (climbed - step)) ** 2.4;
  return steps[step] + (steps[step + 1] - steps[step]) * share;
}

/** Metres: thickness of the red slab at rest, and how far it stands out from the walls and off the cut. */
const THICK = 0.25;
const OUT = 0.03;

export interface RedSlab {
  mesh: Mesh<BoxGeometry, ShaderMaterial>;
  /** Lays the slab on the cut; before and after the rise there is none. */
  lay(height: number): void;
  dispose(): void;
}

/** The plot's own red on its way up. `origin` is where the level stands in building axes (IFC metres, Y up). */
export function redSlab(origin: Vector3): RedSlab {
  const uniforms = { thick: { value: THICK }, least: { value: 3 }, grown: { value: 0 }, screen: { value: 900 } };
  const material = new ShaderMaterial({
    name: 'red slab', uniforms,
    vertexShader: /* glsl */ `
uniform float thick, least, grown, screen;
varying float vLight;
void main() {
  // The sun of anchors.json, and the sky.
  vLight = max(0.0, dot(normal, vec3(-0.366, 0.5, 0.785))) * 0.86 + 0.045 * (1.0 + normal.y) + 0.05;
  vec4 at = viewMatrix * modelMatrix * vec4(position.x, 0.0, position.z, 1.0);
  // From far off its edge keeps least pixels.
  float pixel = -at.z * 2.0 / (projectionMatrix[1][1] * screen);
  at.xyz += mat3(viewMatrix) * vec3(0.0, position.y * max(thick, least * pixel) * grown, 0.0);
  gl_Position = projectionMatrix * at;
}`,
    // As bright as the plot on the lawn of level `city`, divided by the exposure of this one.
    fragmentShader: /* glsl */ `
varying float vLight;
void main() { gl_FragColor = vec4(vec3(0.95, 0.045, 0.026) * vLight, 1.0); }`,
  });
  const geometry = new BoxGeometry(1, 1, 1).translate(0.5, 0.5, 0.5);
  const mesh = new Mesh(geometry, material);
  const [west = 0] = footprint.x;
  const [south = 0, north = 0] = footprint.y;
  mesh.frustumCulled = false;
  mesh.onBeforeRender = (renderer) => {
    uniforms.screen.value = (renderer.getRenderTarget()?.height ?? renderer.domElement.height) / renderer.getPixelRatio();
  };
  return {
    mesh,
    lay(height) {
      // It comes out of the ground, and on the roof there is nothing left to cut.
      const grown = Math.min(1, height / THICK, (roof + slab / 2 - height) / slab);
      mesh.visible = grown > 0;
      if (!mesh.visible) return;
      uniforms.grown.value = grown;
      const step = Math.max(0, steps.findLastIndex((rest) => height >= rest));
      const left = ((steps[step + 1] ?? TOP) - height) / ((steps[step + 1] ?? TOP) - (steps[step] ?? 0));
      uniforms.least.value = 4 + 2 * Math.min(1, left * 2);
      const { eastEdge } = storeys.findLast((storey) => height >= storey.elevation) ?? { eastEdge: footprint.x[1] ?? 0 };
      mesh.position.set(west - OUT, height + OUT / 3, -north - OUT).sub(origin);
      mesh.scale.set(eastEdge - west + 2 * OUT, 1, north - south + 2 * OUT);
    },
    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };
}

/** Metres around the house that already show this level's own surroundings. */
export function spreadAt(t: number): number {
  const share = (t - SPREAD.from) / (SPREAD.to - SPREAD.from);
  if (share >= 1) return EVERYWHERE;
  return share <= 0 ? 0 : SPREAD.start * (SPREAD.end / SPREAD.start) ** share;
}
