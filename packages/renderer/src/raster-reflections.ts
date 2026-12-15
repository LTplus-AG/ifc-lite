/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { MathUtils } from './math.js';
import type { Mat4 } from './types.js';

/** Single-bounce screen-space reflection in the jittered, linear HDR frame.
 * Reverse-Z depth supplies geometric normals. Scene colour includes blended
 * glass, which may leave the underlying surface depth unchanged.
 * Rays that miss keep the existing environment lighting. */
export function reflectionShader(samples: number): string {
  return `
struct Camera { clip: mat4x4f, inverseClip: mat4x4f }
@group(0) @binding(0) var scene: texture_2d<f32>;
@group(0) @binding(1) var zBuffer: ${samples > 1 ? 'texture_depth_multisampled_2d' : 'texture_depth_2d'};
@group(0) @binding(2) var<uniform> camera: Camera;
@group(0) @binding(3) var surface: ${samples > 1 ? 'texture_multisampled_2d<f32>' : 'texture_2d<f32>'};

@vertex fn vertex(@builtin(vertex_index) id: u32) -> @builtin(position) vec4f {
  return vec4f(vec2f(f32(id & 1u), f32(id >> 1u)) * 4.0 - 1.0, 0.0, 1.0);
}

struct DepthSample { value: f32, index: i32 }

fn depthAt(p: vec2i) -> DepthSample {
  var d = DepthSample(textureLoad(zBuffer, p, 0), 0);
  ${samples > 1 ? `for (var i = 1; i < ${samples}; i++) {
    let candidate = textureLoad(zBuffer, p, i);
    if (candidate > d.value) { d = DepthSample(candidate, i); }
  }` : ''}
  return d;
}

fn unproject(ndc: vec3f) -> vec3f {
  let h = camera.inverseClip * vec4f(ndc, 1.0);
  return h.xyz / h.w;
}

// Use the more continuous neighbour to avoid normals spanning silhouettes.
fn tangent(p: vec2i, axis: vec2i, ndc: vec3f, origin: vec3f, scale: vec2f) -> vec3f {
  let a = depthAt(p - axis).value;
  let b = depthAt(p + axis).value;
  let forward = a == 0.0 || (b > 0.0 && abs(b - ndc.z) <= abs(a - ndc.z));
  let d = select(a, b, forward);
  if (d == 0.0) { return vec3f(0.0); }
  let signAxis = select(-1.0, 1.0, forward);
  return signAxis * (unproject(vec3f(ndc.xy + signAxis * vec2f(axis) * scale, d)) - origin);
}

@fragment fn fragment(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let p = vec2i(pos.xy);
  let dims = vec2i(textureDimensions(scene));
  let base = textureLoad(scene, p, 0);
  // A point sample approximates a polished reflection only. Reject matte
  // surfaces before the ray march and fade toward the environment lobe.
  let nearest = depthAt(p);
  let roughness = textureLoad(surface, p, nearest.index).a;
  if (roughness >= 0.55) { return base; }
  let gloss = 1.0 - smoothstep(0.12, 0.55, roughness);
  let depth = nearest.value;
  if (depth == 0.0 || any(p < vec2i(1)) || any(p >= dims - 1)) { return base; }
  let scale = vec2f(2.0, -2.0) / vec2f(dims);
  let ndc = vec3f(pos.xy * scale + vec2f(-1.0, 1.0), depth);
  let origin = unproject(ndc);
  let dx = tangent(p, vec2i(1, 0), ndc, origin, scale);
  let dy = tangent(p, vec2i(0, 1), ndc, origin, scale);
  let n = cross(dx, dy);
  if (dot(n, n) < 1e-30) { return base; }
  let normal = normalize(n);
  // Two finite depths give the incident direction for perspective and ortho.
  let incident = normalize(unproject(vec3f(ndc.xy, 0.5)) - unproject(vec3f(ndc.xy, 1.0)));
  let ray = camera.clip * vec4f(reflect(incident, normal), 0.0);
  // A projected line is straight in NDC. Its depth varies linearly in pixels.
  let delta = ray.xyz - ndc * ray.w;
  let speed = length(delta.xy / scale);
  if (speed < 1e-7) { return base; }
  // Walk the pixel grid in boundary order. A resolution-scaled stride
  // skips thin foreground surfaces, even on the very first step.
  let direction = vec3f(delta.xy / scale, delta.z) / speed;
  let advance = vec2i(sign(direction.xy));
  let interval = 1.0 / max(abs(direction.xy), vec2f(1e-8));
  var next = 0.5 * interval;
  var q = p;
  var inFront = false;
  for (var i = 1; i <= 48; i++) {
    // At an exact corner only the diagonal cell has a nonzero ray span.
    let crossed = next <= next.yx;
    let enter = min(next.x, next.y);
    q += select(vec2i(0), advance, crossed);
    if (any(q < vec2i(0)) || any(q >= dims)) { break; }
    next += select(vec2f(0.0), interval, crossed);
    let midpoint = 0.5 * (enter + min(next.x, next.y));
    let samplePos = vec3f(pos.xy, depth) + midpoint * direction;
    if (samplePos.z <= 0.0 || samplePos.z > 1.0) { break; }
    let d = depthAt(q).value;
    if (d == 0.0 || samplePos.z > d) { inFront = true; continue; }
    // A foreground discontinuity blocks even the first step. Only a
    // thickness-sized self-hit may be skipped before the ray clears its origin.
    if (d - samplePos.z > abs(direction.z) * 1.5 + 0.002 * d) { break; }
    if (!inFront) { continue; }
    let uv = samplePos.xy / vec2f(dims);
    let border = min(uv, 1.0 - uv);
    let fade = smoothstep(0.0, 0.08, min(border.x, border.y)) *
               (1.0 - smoothstep(36.0, 48.0, f32(i)));
    let facing = clamp(abs(dot(incident, normal)), 0.0, 1.0);
    let fresnel = 0.04 + 0.96 * pow(1.0 - facing, 5.0);
    return vec4f(mix(base.rgb, textureLoad(scene, q, 0).rgb, fade * fresnel * gloss), base.a);
  }
  return base;
}
`;
}

export class RasterReflections {
  private readonly pipeline: GPURenderPipeline;
  private readonly camera: GPUBuffer;
  private output?: { texture: GPUTexture; view: GPUTextureView };

  constructor(private readonly device: GPUDevice, readonly samples: number) {
    const module = device.createShaderModule({ label: 'Screen-space reflections', code: reflectionShader(samples) });
    this.pipeline = device.createRenderPipeline({
      label: 'Screen-space reflections', layout: 'auto',
      vertex: { module, entryPoint: 'vertex' },
      fragment: { module, entryPoint: 'fragment', targets: [{ format: 'rgba16float' }] },
    });
    this.camera = device.createBuffer({ size: 128, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }

  encode(encoder: GPUCommandEncoder, matrix: Mat4, scene: GPUTextureView, depth: GPUTextureView,
    width: number, height: number, surface: GPUTextureView): GPUTextureView {
    const inverse = MathUtils.invert(matrix);
    if (!inverse || !inverse.m.every(Number.isFinite)) return scene;
    if (this.output?.texture.width !== width || this.output.texture.height !== height) {
      const texture = this.device.createTexture({
        label: 'Raster reflections', size: { width, height }, format: 'rgba16float',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
      });
      this.output?.texture.destroy();
      this.output = { texture, view: texture.createView() };
    }
    const data = new Float32Array(32);
    data.set(matrix.m);
    data.set(inverse.m, 16);
    this.device.queue.writeBuffer(this.camera, 0, data);
    const binding = this.device.createBindGroup({
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: scene }, { binding: 1, resource: depth },
        { binding: 2, resource: { buffer: this.camera } }, { binding: 3, resource: surface }],
    });
    const pass = encoder.beginRenderPass({
      label: 'Raster reflections',
      colorAttachments: [{ view: this.output.view, loadOp: 'clear', storeOp: 'store' }],
    });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, binding);
    pass.draw(3);
    pass.end();
    return this.output.view;
  }

  renderTargets(): GPUTexture[] { return this.output ? [this.output.texture] : []; }

  destroy(): void {
    this.output?.texture.destroy();
    this.output = undefined;
    this.camera.destroy();
  }
}
