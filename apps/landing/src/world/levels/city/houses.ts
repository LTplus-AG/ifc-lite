/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Houses: roofs wear the aerial photograph, walls a sheet of real window bays, every house its own render colour. */
import { BufferAttribute, BufferGeometry, DoubleSide, Mesh, type Object3D, ShaderMaterial, type Texture } from 'three';
import { COMMON_GLSL, ROOF, ROOF_VERTEX } from './shading.js';

type Uniforms = Record<string, { value: unknown }>;

const WALL_VERTEX = /* glsl */ `
uniform float toKm;
attribute vec4 color;
varying vec3 vMetres;
varying vec2 vBay;
varying vec4 vHouse;
void main() {
  vec4 at = modelMatrix * vec4(position, 1.0);
  vMetres = at.xyz * toKm * 1000.0;
  vBay = uv * 64.0;
  vHouse = color;
  gl_Position = projectionMatrix * viewMatrix * at;
}`;

const WALL = /* glsl */ `
${COMMON_GLSL}
uniform sampler2D facadeMap;
varying vec2 vBay;
varying vec4 vHouse;

/** Render colours of a Swiss lakeside quarter: whites, warm greys, pale yellows, ochres, a little rose, green and brick. */
vec3 render(float dice) {
  float own = fract(dice * 37.0);
  if (dice < 0.26) return mix(vec3(0.58, 0.56, 0.52), vec3(0.68, 0.67, 0.64), own);
  if (dice < 0.44) return mix(vec3(0.60, 0.50, 0.32), vec3(0.62, 0.56, 0.43), own);
  if (dice < 0.62) return mix(vec3(0.31, 0.295, 0.27), vec3(0.45, 0.43, 0.39), own);
  if (dice < 0.77) return mix(vec3(0.46, 0.31, 0.15), vec3(0.54, 0.41, 0.24), own);
  if (dice < 0.86) return mix(vec3(0.47, 0.30, 0.23), vec3(0.55, 0.42, 0.35), own);
  if (dice < 0.93) return mix(vec3(0.33, 0.36, 0.29), vec3(0.44, 0.46, 0.40), own);
  // On the way in brick turns grey-beige: red walls next door would draw the eye from our house. As in
  // houses() in world/blender/building_context.py.
  return mix(mix(vec3(0.205, 0.110, 0.082), vec3(0.275, 0.170, 0.128), own), vec3(0.30, 0.275, 0.24), afternoon);
}

/** The same as the building level shows it: a little greyer, and the whitest ones near our house warm with age. */
vec3 aged(vec3 wall) {
  float pale = clamp((max(wall.r, max(wall.g, wall.b)) - 0.5) / 0.1, 0.0, 1.0) * clamp((420.0 - length(vMetres.xz)) / 200.0, 0.0, 1.0);
  return mix(vec3(dot(wall, vec3(1.0 / 3.0))), wall, 0.75) * mix(vec3(1.0), vec3(0.66, 0.60, 0.50), pale);
}

/** Half texels keep neighbours out; the sheet counts storeys from the bottom, the picture from the top. */
vec4 sheetAt(vec2 bay, vec2 slot, vec2 dx, vec2 dy) {
  vec2 sheet = fract(bay / 4.0);
  return textureGrad(facadeMap, (slot + clamp(vec2(sheet.x, 1.0 - sheet.y), 0.001, 0.999)) * 0.5, dx, dy);
}

void main() {
  vec3 eye = cameraPosition * toKm * 1000.0;
  vec3 ray = normalize(vMetres - eye);
  // A wall that shows no slope is seen edge on: it stands across the view.
  vec3 normal = facet(vMetres, headed(vec3(-ray.x, 0.0, -ray.z), vec3(0.0, 0.0, 1.0)));
  if (dot(normal, ray) > 0.0) normal = -normal;
  float kind = floor(vHouse.g * 255.0 / 60.0);
  vec2 slot = vec2(mod(kind, 2.0), floor(kind / 2.0));
  vec2 dx = dFdx(vBay) * vec2(0.125, -0.125), dy = dFdy(vBay) * vec2(0.125, -0.125);
  vec4 bay = sheetAt(vBay, slot, dx, dy);
  // Panes lie a hand and a half behind the render: look through the opening at them, and let its edge shade them.
  vec3 along = headed(cross(vec3(0.0, 1.0, 0.0), normal), vec3(1.0, 0.0, 0.0));
  float way = sign(dot(dFdx(vMetres), along) * dFdx(vBay.x) + dot(dFdy(vMetres), along) * dFdy(vBay.x));
  vec2 perMetre = vec2(way / 3.0, 1.0 / 2.95);
  float drawn = 1.0 - smoothstep(0.10, 0.34, max(fwidth(vBay.x), fwidth(vBay.y)));
  float recess = 0.30 * drawn, lit = 1.0;
  if (bay.a > 0.72 && drawn > 0.0) {
    vec2 back = vBay + vec2(dot(ray, along), ray.y) / max(0.22, -dot(ray, normal)) * recess * perMetre;
    vec4 pane = sheetAt(back, slot, dx, dy);
    float facing = dot(toSun, normal);
    vec2 before = back + vec2(dot(toSun, along), toSun.y) / max(0.18, facing) * recess * perMetre;
    lit = facing > 0.0 ? smoothstep(0.55, 0.80, sheetAt(before, slot, dx, dy).a) : 1.0;
    // The reveal itself: render in deep shade.
    bay = mix(vec4(0.30, 0.29, 0.27, 0.0), pane, smoothstep(0.55, 0.78, pane.a));
  }
  float glass = smoothstep(0.75, 0.95, bay.a);
  vec3 wall = render(vHouse.r);
  vec3 colour = bay.rgb * mix(mix(wall, aged(wall), afternoon) / 0.61, vec3(1.0), smoothstep(0.05, 0.45, bay.a));
  // Where a window is smaller than a pixel its row still reads darker than the wall.
  colour *= 1.0 - 0.38 * smoothstep(0.25, 0.75, bay.a);
  float dirt = texture2D(noiseMap, vec2(vMetres.x + vMetres.z, vMetres.y) * 0.05).r;
  colour *= 0.80 + 0.30 * dirt;
  // Far houses share the tone of their roofs and gardens, as a lens sees them.
  float away = smoothstep(420.0, 900.0, length(vMetres.xz));
  colour = mix(colour, photo(vMetres.xz, 2.0) + colour * 0.16, 0.74 * away);
  float foot = vHouse.b * 12.0;
  float sky = 0.52 + 0.42 * smoothstep(0.0, 7.0, foot);
  float shade = sunShadow(vMetres, normal, jitter(gl_FragCoord.xy)) * lit;
  vec3 light = colour * daylightOn(normal, sky, shade);
  // The byte the house came with. Interpolation leaves a trace of rounding, which would roll the dice anew for every pixel.
  vec3 cell = vec3(floor(vBay), floor(vHouse.r * 255.0 + 0.5) / 255.0 * 91.0);
  float dice = fract(sin(dot(cell, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
  // Panes hang a little crooked, so a wall of windows never mirrors as one sheet.
  vec3 tilt = normalize(normal + (vec3(dice, fract(dice * 7.3), fract(dice * 13.7)) - 0.5) * 0.045);
  vec3 up = reflect(ray, tilt);
  float fresnel = 0.05 + 0.95 * pow(1.0 - clamp(dot(-ray, tilt), 0.0, 1.0), 5.0);
  // Looking down, a pane mirrors the street and gardens opposite; half of them show a pale curtain.
  vec3 below = (ambient + sunLight * 0.22) * vec3(0.30, 0.32, 0.25);
  vec3 seen = mix(below, skyColour(vec3(up.x, max(up.y, 0.02), up.z)), smoothstep(-0.05, 0.16, up.y));
  light += glass * step(0.45, fract(dice * 5.1)) * 0.035 * (ambient + sunLight * shade * 0.35);
  float spark = pow(max(0.0, dot(up, toSun)), 1800.0) * shade;
  light = mix(light, light * 0.7 + seen * fresnel * 1.4 + sunLight * spark * 3.0, glass);
  light += glass * step(0.90, dice) * lampLight * vec3(1.0, 0.62, 0.30) * 0.8;
  gl_FragColor = finish(light);
}`;

const firstMesh = (root: Object3D, name: string): Mesh => {
  let found: Mesh | null = null;
  root.traverse((object) => {
    if (object instanceof Mesh && object.name === name) found = object;
  });
  if (!found) throw new Error(`no mesh called ${name}`);
  return found;
};

/** Walls hung from the rims of roofs that came without any: every edge used by one triangle only. */
function curtains(roof: BufferGeometry, drop: number, scale: number): BufferGeometry {
  const position = roof.getAttribute('position');
  const index = roof.getIndex();
  if (!index) throw new Error('roofs must be indexed');
  const uses = new Map<number, [number, number]>();
  for (let i = 0; i < index.count; i += 3) {
    for (let k = 0; k < 3; k += 1) {
      const [a, b] = [index.getX(i + k), index.getX(i + ((k + 1) % 3))];
      const key = Math.min(a, b) * position.count + Math.max(a, b);
      if (uses.has(key)) uses.set(key, [-1, -1]);
      else uses.set(key, [a, b]);
    }
  }
  const points: number[] = [];
  const bays: number[] = [];
  const house: number[] = [];
  for (const [a, b] of uses.values()) {
    if (a < 0) continue;
    const [ax, ay, az] = [position.getX(a), position.getY(a), position.getZ(a)];
    const [bx, by, bz] = [position.getX(b), position.getY(b), position.getZ(b)];
    const bayCount = Math.max(1, Math.round((Math.hypot(bx - ax, bz - az) * scale) / 3));
    const [foot0, foot1] = [ay - drop / scale, by - drop / scale];
    points.push(ax, ay, az, bx, by, bz, ax, foot0, az, bx, by, bz, bx, foot1, bz, ax, foot0, az);
    const storeys = drop / 2.95;
    bays.push(0, storeys, bayCount, storeys, 0, 0, bayCount, storeys, bayCount, 0, 0, 0);
    // A steady dice roll per 12 m of town keeps the walls of one house alike.
    const dice = Math.abs(Math.sin(Math.floor((ax * scale) / 12) * 127.1 + Math.floor((az * scale) / 12) * 311.7) * 43758.5453) % 1;
    const kind = dice < 0.6 ? 0 : dice < 0.8 ? 2 : 1;
    for (let k = 0; k < 6; k += 1) house.push(dice * 255, kind * 60 + 20, 255, 90);
  }
  return new BufferGeometry()
    .setAttribute('position', new BufferAttribute(new Float32Array(points), 3))
    .setAttribute('uv', new BufferAttribute(new Uint16Array(bays.map((v) => (v / 64) * 65535)), 2, true))
    .setAttribute('color', new BufferAttribute(new Uint8Array(house), 4, true));
}

export interface Houses {
  meshes: Mesh[];
  /** What throws shadows: near walls and roofs. */
  casters: Mesh[];
  dispose(): void;
}

export function createHouses(quarter: Object3D, suburbs: Object3D, uniforms: Uniforms, facadeMap: Texture): Houses {
  const roofMaterial = new ShaderMaterial({ name: 'roofs', side: DoubleSide, uniforms, vertexShader: ROOF_VERTEX, fragmentShader: ROOF, defines: { TAPS: 6 } });
  const wallMaterial = new ShaderMaterial({
    name: 'walls', side: DoubleSide, vertexShader: WALL_VERTEX, fragmentShader: WALL, defines: { TAPS: 6 },
    uniforms: { ...uniforms, facadeMap: { value: facadeMap } },
  });
  const [walls, roofs, farRoofs] = [firstMesh(quarter, 'walls'), firstMesh(quarter, 'roofs'), firstMesh(suburbs, 'roofs')];
  farRoofs.updateWorldMatrix(true, false);
  const farWalls = new Mesh(curtains(farRoofs.geometry, 8, farRoofs.matrixWorld.getMaxScaleOnAxis()), wallMaterial);
  farRoofs.add(farWalls);
  walls.material = wallMaterial;
  roofs.material = roofMaterial;
  farRoofs.material = roofMaterial;
  const meshes = [walls, roofs, farRoofs, farWalls];
  return {
    meshes,
    casters: [walls, roofs],
    dispose() {
      for (const mesh of meshes) mesh.geometry.dispose();
      roofMaterial.dispose();
      wallMaterial.dispose();
    },
  };
}
