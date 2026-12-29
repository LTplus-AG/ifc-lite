/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
/**
 * The triangles, one by one. A soft lamp wanders over the head, and because every triangle is flat, each lights up and
 * goes dark as a whole. The one under the pointer is outlined and passes its light to its neighbours over shared edges:
 * the kernel's body is closed, so the light finds a way to every triangle. Left alone, it starts from the hero vertex
 * and runs along the edges.
 */
import { BufferAttribute, type BufferGeometry, DynamicDrawUsage, FrontSide, Mesh, Raycaster, Scene, Vector2, Vector3 } from 'three';
import type { LevelContext } from '../contract.js';
import { BOLT_FRAME } from '../levels/bolt/metal.js';
import { neighbours, stepsFrom } from './neighbours.js';
import { overlay, PICTURE_GLSL } from './overlay.js';
import type { Life } from './types.js';

const VERTEX = /* glsl */ `
attribute vec2 state;
attribute vec3 corner;
varying vec2 vState;
varying vec3 vCorner, vAt;
flat varying vec3 vFlat;
void main() {
  vState = state;
  vCorner = corner;
  vFlat = normal;
  vAt = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const FRAGMENT = /* glsl */ `
${PICTURE_GLSL}
uniform vec3 halfway;
uniform float strength;
varying vec2 vState;
varying vec3 vCorner, vAt;
flat varying vec3 vFlat;
void main() {
  // The head is convex and stands alone: what faces the camera is what the picture shows.
  // The lamp is near, so its mirror image slides across a flat face instead of switching it on.
  float facing = max(dot(vFlat, normalize(halfway + vAt * 0.011)), 0.0);
  // White words stand at the lower left: there the lamp goes out softly, and the lines stay quiet.
  float words = behindHeadline();
  float lamp = (pow(facing, 46.0) + 0.25 * pow(facing, 9.0)) * (1.0 - words);
  // Everything far from the hero vertex stays quiet.
  float near = exp(-dot(vAt, vAt) / 160.0);
  float stays = 1.0 + (0.42 * lamp - 0.13) * near;
  vec3 added = vec3(0.70, 0.80, 0.92) * 0.085 * lamp * near;
  // Light handed from triangle to triangle runs along the edges and only tints the faces.
  added += vec3(0.86, 0.94, 1.0) * 0.055 * vState.x * (1.0 - words);
  stays *= 1.0 + 0.45 * vState.x * (1.0 - words);
  vec3 wide = max(fwidth(vCorner), 1e-6);
  vec3 rim = smoothstep(wide * 1.9, wide * 0.7, vCorner);
  added += vec3(1.0, 1.02, 1.05) * 0.8 * vState.y * max(rim.x, max(rim.y, rim.z)) * (1.0 - 0.7 * words);
  gl_FragColor = vec4(added * strength, mix(1.0, stays, strength));
}`;

/**
 * How far a point of a triangle is from each side, 0 to 1. The curve where prism and cone cut each other is drawn in
 * red by the level and stays red, so the sides that lie on it count as far away.
 */
function sides(head: BufferGeometry, next: readonly number[][]): Float32Array {
  const normal = head.getAttribute('normal');
  const axis = new Vector3().setFromMatrixColumn(BOLT_FRAME, 2).normalize();
  const lean = next.map((_, t) => new Vector3().fromBufferAttribute(normal as BufferAttribute, t * 3).dot(axis));
  const flat = (t: number): boolean => Math.abs(lean[t]) < 0.05;
  const cone = (t: number): boolean => lean[t] > 0.7 && lean[t] < 0.95;
  const result = new Float32Array(next.length * 9);
  next.forEach((others, t) => others.forEach((other, k) => {
    const red = (flat(t) && cone(other)) || (cone(t) && flat(other));
    for (let v = 0; v < 3; v += 1) result[t * 9 + v * 3 + k] = Number(v === k) + (red ? 9 : 0);
  }));
  return result;
}

/** `head`: the level's own triangles, three corners each, about the hero vertex. */
export function meshLife(context: LevelContext, head: BufferGeometry): Life {
  const position = head.getAttribute('position') as BufferAttribute;
  const count = position.count / 3;
  const geometry = head.clone();
  const state = new BufferAttribute(new Float32Array(position.count * 2), 2).setUsage(DynamicDrawUsage);
  geometry.setAttribute('state', state);
  const uniforms = { strength: { value: 0 }, halfway: { value: new Vector3() } };
  const mesh = new Mesh(geometry, overlay({ vertexShader: VERTEX, fragmentShader: FRAGMENT, uniforms, side: FrontSide }));
  mesh.frustumCulled = false;
  const scene = new Scene();
  scene.add(mesh);

  const next = neighbours(position.array);
  geometry.setAttribute('corner', new BufferAttribute(sides(head, next), 3));
  const corner = new Vector3();
  const round = Array.from({ length: count }, (_, t) => t).filter((t) => [0, 1, 2].some((k) => corner.fromBufferAttribute(position, t * 3 + k).length() < 0.01));
  const fromHero = stepsFrom(round, next);
  let [chosen, fromChosen] = [-1, fromHero];
  const light = new Float32Array(count);
  const outline = new Float32Array(count);
  const ray = new Raycaster();
  const at = new Vector2();
  const last = new Vector2(9, 9);
  let before = 0;

  const life: Life = {
    scene,
    update({ time, strength, pointer, camera }) {
      uniforms.strength.value = strength;
      // The mirrored direction wanders over the normals that face the camera: 30 degrees from the axis is the chamfer.
      const round = 0.62 * Math.sin(time * 0.137 + 0.4) + 0.3 * Math.sin(time * 0.083);
      const tilt = 0.72 + 0.46 * Math.sin(time * 0.101 - 0.9) + 0.14 * Math.sin(time * 0.229);
      uniforms.halfway.value.set(Math.sin(tilt) * Math.cos(round), Math.sin(tilt) * Math.sin(round), Math.cos(tilt)).transformDirection(BOLT_FRAME);

      at.set(pointer.x, pointer.y);
      if (pointer.near > 0.02 && at.distanceToSquared(last) > 1e-7) {
        last.copy(at);
        ray.setFromCamera(at, camera);
        const hit = ray.intersectObject(mesh, false)[0]?.faceIndex ?? -1;
        if (hit !== chosen) {
          chosen = hit;
          if (hit >= 0) fromChosen = stepsFrom([hit], next);
        }
      }
      // A wave every 17 seconds, never quite as long as the one before.
      const wave = (time - 1.2) % 17;
      const front = wave * (1.45 + 0.25 * Math.sin(Math.floor(time / 17) * 2.4));
      // It swells at the hero vertex instead of appearing there.
      const rise = Math.min(1, Math.max(0, wave / 1.4)) ** 2;
      const ease = 1 - Math.exp(-Math.abs(time - before) * 7);
      before = time;
      const held = chosen >= 0 ? pointer.near : 0;
      for (let t = 0; t < count; t += 1) {
        const behind = (front - fromHero[t]) / (wave > 0 && front < fromHero[t] ? 0.7 : 2.2);
        const passing = wave > 0 ? 0.36 * rise * Math.exp(-behind * behind) * Math.exp(-fromHero[t] * 0.10) * (1 - held) : 0;
        const given = held * 0.62 * Math.exp(-fromChosen[t] * 0.85);
        light[t] += (Math.max(passing, given) - light[t]) * ease;
        outline[t] += (Math.max(t === chosen ? held : 0, passing * 0.9) - outline[t]) * ease;
        for (let k = 0; k < 3; k += 1) state.setXY(t * 3 + k, light[t], outline[t]);
      }
      state.needsUpdate = true;
    },
    dispose() {
      geometry.dispose();
      mesh.material.dispose();
    },
  };
  context.signal.addEventListener('abort', () => life.dispose(), { once: true });
  return life;
}
