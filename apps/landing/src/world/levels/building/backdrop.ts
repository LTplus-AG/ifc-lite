/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Hills and sky as a dome: a strip of panorama where the view can point, haze below and beside it. Each strip was
 * taken from one place; a camera elsewhere looks at it across the distance the land there has.
 */
import { BackSide, Color, Group, Mesh, ShaderMaterial, SphereGeometry, Vector3 } from 'three';
import type { LevelContext } from '../../contract.js';
import { STOPS } from '../../journey.js';
import { direction } from '../../route.js';
import { originOf } from './house.js';
import { HAZE } from './materials.js';

/**
 * The strips `building.py sky` renders, as VIEWS in world/blender/building_live.py: the place in metres in building
 * axes (null: the visitor at rest by the lake), degrees with headings clockwise from the building's north, and how far
 * away in metres most of what they show stands.
 */
const VIEWS = {
  building: { at: null, west: -68, east: 112, bottom: -9, top: 39, land: 650 },
  storey: { at: [0, 9.5, 0], west: 5, east: 175, bottom: -13, top: 39, land: 400 },
} as const;

const RADIUS = 6000;

export async function backdrop(context: LevelContext, stop: keyof typeof VIEWS, scale: number): Promise<{ root: Group; colour: Color; dispose(): void }> {
  const strip = await context.texture(`${stop}/sky.avif`, 'light');
  const view = VIEWS[stop];
  const rest = STOPS.find(({ id }) => id === 'building');
  if (!rest) throw new Error('no stop building');
  /** Where the picture was taken, in the axes of the level that shows it. */
  const eye = view.at ? new Vector3(...view.at) : new Vector3(...direction(rest.azimuth, rest.elevation)).multiplyScalar(rest.distance).add(originOf('building'));
  eye.sub(originOf(stop));
  const geometry = new SphereGeometry(RADIUS, 48, 24);
  const material = new ShaderMaterial({
    name: 'hills and sky', side: BackSide, depthWrite: false,
    uniforms: {
      strip: { value: strip }, scale: { value: scale }, haze: { value: HAZE }, eye: { value: eye }, land: { value: view.land },
      frame: { value: [view.west, view.east, view.bottom, view.top] },
    },
    vertexShader: /* glsl */ `
varying vec3 vRay;
void main() {
  vRay = position;
  // Rides with the camera: the hills are kilometres away.
  gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
}`,
    fragmentShader: /* glsl */ `
uniform sampler2D strip;
uniform float scale, land;
uniform vec3 haze, eye;
uniform vec4 frame;
varying vec3 vRay;

void main() {
  vec3 ray = normalize(vRay), off = cameraPosition - eye;
  float along = dot(off, ray);
  // From the camera to the sphere of that radius around the place where the picture was taken. The sky has no distance,
  // but nobody sees clouds shift by a degree or two.
  vec3 seen = normalize(off + ray * (sqrt(max(0.0, along * along - dot(off, off) + land * land)) - along));
  float heading = degrees(atan(seen.x, -seen.z)), rise = degrees(asin(clamp(seen.y, -1.0, 1.0)));
  // The gap in the strip lies behind the visitor; headings count from the strip's middle, so none wraps inside it.
  float middle = 0.5 * (frame.x + frame.y);
  heading = middle + mod(heading - middle + 180.0, 360.0) - 180.0;
  vec2 at = vec2((heading - frame.x) / (frame.y - frame.x), (frame.w - rise) / (frame.w - frame.z));
  vec2 inside = clamp(at, 0.002, 0.998);
  vec2 dx = dFdx(at), dy = dFdy(at);
  // No seam where the heading jumps from one end to the other.
  if (abs(dx.x) + abs(dy.x) > 0.5) { dx = vec2(0.0); dy = vec2(0.0); }
  vec3 hills = textureGrad(strip, inside, dx, dy).rgb;
  float beside = 1.0 - smoothstep(0.0, 9.0, min(heading - frame.x, frame.y - heading));
  if (beside > 0.0) {
    // Where the picture ends, haze in the mean colours of its rows takes over.
    vec3 mean = vec3(0.0);
    for (int i = 0; i < 8; i++) mean += textureLod(strip, vec2((float(i) + 0.5) / 8.0, inside.y), 5.0).rgb;
    hills = mix(hills, mean / 8.0, beside);
  }
  gl_FragColor = vec4(mix(hills * scale, haze, smoothstep(0.86, 0.98, at.y)), 1.0);
}`,
  });
  const dome = new Mesh(geometry, material);
  dome.frustumCulled = false;
  dome.renderOrder = -1;
  const root = new Group();
  root.add(dome);
  return { root, colour: HAZE.clone(), dispose() { geometry.dispose(); material.dispose(); } };
}
