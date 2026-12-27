/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Sun shadows for the quarter: one depth picture from the sun, redrawn only when the sun or the view range moves. */
import {
  type Camera, Color, DoubleSide, Matrix4, NearestFilter, type Object3D, OrthographicCamera, Scene, ShaderMaterial, type Texture, Vector3, type WebGLRenderer, WebGLRenderTarget,
} from 'three';
import { build, type Turn } from '../../building.js';

/** Needs `sunMap`, `sunMatrix`, `sunTexel` and metres. Returns 1 in the sun, 0 in shade. */
export const SHADOW_GLSL = /* glsl */ `
uniform highp sampler2D sunMap;
uniform mat4 sunMatrix;
uniform vec4 sunTexel; // texel in uv, metres per texel, depth range in metres, softness
float unpackSun(vec4 v) { return dot(v, vec4(1.0, 1.0 / 255.0, 1.0 / 65025.0, 1.0 / 16581375.0)); }
float sunShadow(vec3 metres, vec3 normal, float jitter) {
  vec4 at = sunMatrix * vec4(metres + normal * sunTexel.y * 1.2, 1.0);
  vec3 p = at.xyz;
  if (min(p.x, p.y) < 0.002 || max(p.x, p.y) > 0.998) return 1.0;
  float bias = sunTexel.y * 0.9 / sunTexel.z;
  float turn = jitter * 6.2832;
  mat2 spin = mat2(cos(turn), sin(turn), -sin(turn), cos(turn));
  float sum = 0.0;
  for (int i = 0; i < TAPS; i++) {
    float r = sqrt((float(i) + 0.5) / float(TAPS)), a = float(i) * 2.39996;
    vec2 q = p.xy + spin * vec2(cos(a), sin(a)) * r * sunTexel.x * sunTexel.w;
    // Compare against the four texels around the tap and weigh them: soft without stair steps.
    vec2 grid = q / sunTexel.x - 0.5, f = fract(grid), base = (floor(grid) + 0.5) * sunTexel.x;
    float a0 = step(p.z - bias, unpackSun(textureLod(sunMap, base, 0.0)));
    float b0 = step(p.z - bias, unpackSun(textureLod(sunMap, base + vec2(sunTexel.x, 0.0), 0.0)));
    float c0 = step(p.z - bias, unpackSun(textureLod(sunMap, base + vec2(0.0, sunTexel.x), 0.0)));
    float d0 = step(p.z - bias, unpackSun(textureLod(sunMap, base + sunTexel.xx, 0.0)));
    sum += mix(mix(a0, b0, f.x), mix(c0, d0, f.x), f.y);
  }
  return sum / float(TAPS);
}
`;

const PACK = /* glsl */ `
vec4 packSun(float d) {
  vec4 e = fract(d * vec4(1.0, 255.0, 65025.0, 16581375.0));
  return e - e.yzww * vec4(1.0 / 255.0, 1.0 / 255.0, 1.0 / 255.0, 0.0);
}`;

export class SunShadow {
  readonly uniforms: { sunMap: { value: Texture }; sunMatrix: { value: Matrix4 }; sunTexel: { value: [number, number, number, number] } };
  private readonly target: WebGLRenderTarget;
  private readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly last = new Vector3();
  private lastHalf = 0;
  /** From level units to the sun picture: x and y in -1..1, z 0 at the sun to 1 below the ground. */
  private readonly clip = { value: new Matrix4() };

  /** `scale` turns level units into metres. */
  constructor(readonly scene: Scene, private readonly size: number, private readonly scale: number, private readonly reversed: boolean) {
    this.target = new WebGLRenderTarget(size, size, { minFilter: NearestFilter, magFilter: NearestFilter });
    this.uniforms = { sunMap: { value: this.target.texture }, sunMatrix: { value: new Matrix4() }, sunTexel: { value: [1 / size, 1, 1, 1.5] } };
  }

  /**
   * Material for something that casts. `place` may redefine `vec3 place()` (world position in level units),
   * `cut` may redefine `void cut()` to discard, for leaves.
   */
  caster(uniforms: Record<string, { value: unknown }> = {}, place = 'vec3 place() { return (modelMatrix * vec4(position, 1.0)).xyz; }', cut = 'void cut() {}'): ShaderMaterial {
    return new ShaderMaterial({
      name: 'sun caster',
      side: DoubleSide,
      uniforms: { ...uniforms, sunClip: this.clip },
      defines: this.reversed ? { REVERSED: '' } : {},
      vertexShader: `uniform mat4 sunClip;\nvarying float vDepth;\n${place}
void main() {
  vec4 at = sunClip * vec4(place(), 1.0);
  vDepth = at.z;
#ifdef REVERSED
  gl_Position = vec4(at.xy, 1.0 - at.z, 1.0);
#else
  gl_Position = vec4(at.xy, at.z * 2.0 - 1.0, 1.0);
#endif
}`,
      fragmentShader: `varying float vDepth;\n${PACK}\n${cut}\nvoid main() { cut(); gl_FragColor = packSun(clamp(vDepth, 0.0, 0.99999)); }`,
    });
  }

  /** Builds the shaders of everything that casts in the background. The streamer builds those of the level's own scene only. */
  prepare(renderer: WebGLRenderer, turn?: Turn): Promise<unknown> {
    return build(renderer, this.scene, this.camera, this.target, turn);
  }

  /** `half` is the half width in metres to cover around the origin, `moved` says that something that casts has changed. */
  draw(renderer: WebGLRenderer, toSun: Vector3, half: number, softness: number, moved = false): void {
    // Steps of a quarter octave keep the texel grid still while the camera zooms.
    const stepped = 2 ** (Math.ceil(Math.log2(half) * 4) / 4);
    this.uniforms.sunTexel.value[3] = softness;
    if (!moved && this.last.distanceToSquared(toSun) < 4e-7 && this.lastHalf === stepped) return;
    this.last.copy(toSun);
    this.lastHalf = stepped;
    const { camera } = this;
    const reach = stepped / this.scale;
    const far = (stepped * 2 + 260) / this.scale;
    camera.position.copy(toSun).multiplyScalar(far);
    camera.up.set(0, 1, 0);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    const depth = far * 2;
    this.clip.value.set(1 / reach, 0, 0, 0, 0, 1 / reach, 0, 0, 0, 0, -1 / depth, 0, 0, 0, 0, 1).multiply(camera.matrixWorldInverse);
    // For the shading side: metres in, x and y in 0..1 as well.
    this.uniforms.sunMatrix.value.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 1, 0, 0, 0, 0, 1).multiply(this.clip.value)
      .multiply(new Matrix4().makeScale(1 / this.scale, 1 / this.scale, 1 / this.scale));
    this.uniforms.sunTexel.value[1] = (2 * stepped) / this.size;
    this.uniforms.sunTexel.value[2] = depth * this.scale;
    const [target, colour, alpha] = [renderer.getRenderTarget(), renderer.getClearColor(new Color()), renderer.getClearAlpha()];
    renderer.setRenderTarget(this.target);
    renderer.setClearColor(0xffffff, 1);
    renderer.clear();
    renderer.render(this.scene, camera as Camera);
    renderer.setRenderTarget(target);
    renderer.setClearColor(colour, alpha);
  }

  dispose(): void {
    this.target.dispose();
    this.scene.traverse((object: Object3D) => {
      const material = (object as { material?: ShaderMaterial }).material;
      material?.dispose();
    });
  }
}
