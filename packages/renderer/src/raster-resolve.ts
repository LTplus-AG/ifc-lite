/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { RasterReflections } from './raster-reflections.js';
import { RasterTemporalPass } from './raster-temporal-pass.js';
import type { ResolvedEnvironment } from './environment.js';
import { TEMPORAL_JITTER_SEQUENCE, type TemporalRasterFrame } from './raster-temporal-history.js';
import type { RelativeToEyeFrame } from './relative-to-eye.js';
import type { RenderOptions } from './types.js';
import { colorTransferWgsl } from './shaders/color-transfer.wgsl.js';

/**
 * Opt-in HDR resolve pass for the WebGPU raster viewer (#12435).
 *
 * Resolves the single-sample `rgba16float` scene colour target onto the SDR
 * canvas. The input is scene-linear. By default, the resolve applies the SDR
 * highlight roll-off and sRGB encoding at 0 EV. ACES and AgX replace the
 * highlight roll-off when explicitly selected.
 */

export type RasterToneMapping = 'none' | 'aces' | 'agx';

export interface RasterResolveOptions {
  toneMapping?: RasterToneMapping;
  /** Accumulate subpixel samples in the opt-in HDR target. */
  temporalAA?: boolean;
  /** Approximate dielectric reflections from visible HDR colour and depth, before temporal accumulation. */
  reflections?: boolean;
  /** Exposure adjustment in photographic stops (`2^exposureEv`), clamped to [-8, 8]. */
  exposureEv?: number;
}

/** Convert the public display-encoded clear colour for the linear scene attachment. */
function linearRasterClearColor(color: GPUColorDict): GPUColorDict {
  const linear = (v: number) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  return { r: linear(color.r), g: linear(color.g), b: linear(color.b), a: color.a };
}

const TONE_MAP_MODE: Readonly<Record<RasterToneMapping, number>> = {
  none: 0,
  aces: 1,
  agx: 2,
};

function clampExposureEv(ev: number | undefined): number {
  if (ev === undefined || !Number.isFinite(ev)) return 0;
  return Math.max(-8, Math.min(8, ev));
}

function srgbChannel(linear: number): number {
  return linear <= 0.0031308 ? linear * 12.92 : 1.055 * linear ** (1 / 2.4) - 0.055;
}

function neutralCompress(r: number, g: number, b: number): [number, number, number] {
  const rgb = [Math.max(0, r), Math.max(0, g), Math.max(0, b)] as const;
  const peak = Math.max(...rgb);
  const start = 0.76;
  if (peak < start) return [...rgb];
  const shoulder = 1 - start;
  const newPeak = 1 - shoulder ** 2 / (peak + shoulder - start);
  const saturation = 1 / (1 + 0.15 * (peak - newPeak));
  const rollOff = (channel: number) => channel * (newPeak / peak) * saturation + newPeak * (1 - saturation);
  return [rollOff(rgb[0]), rollOff(rgb[1]), rollOff(rgb[2])];
}

function acesChannel(x: number): number {
  const c = Math.max(0, x);
  const a = 2.51, b = 0.03, cc = 2.43, d = 0.59, e = 0.14;
  return Math.max(0, Math.min(1, (c * (a * c + b)) / (c * (cc * c + d) + e)));
}

function agxDefaultContrastApprox(x: number): number {
  const x2 = x * x;
  const x4 = x2 * x2;
  return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
}

function agxRgb(r: number, g: number, b: number): [number, number, number] {
  const cr = Math.max(0, r), cg = Math.max(0, g), cb = Math.max(0, b);
  // AgX inset matrix (column-major in WGSL, row-major dot products here)
  const ir = 0.842479062253094 * cr + 0.0784335999999992 * cg + 0.0792237451477643 * cb;
  const ig = 0.0423282422610123 * cr + 0.878468636469772 * cg + 0.0791661274605434 * cb;
  const ib = 0.0423756549057051 * cr + 0.0784336 * cg + 0.879142973793104 * cb;
  const minEv = -12.47393;
  const maxEv = 4.026069;
  const encode = (v: number): number => {
    const clamped = Math.max(1e-10, v);
    const log2 = Math.max(minEv, Math.min(maxEv, Math.log2(clamped)));
    const norm = (log2 - minEv) / (maxEv - minEv);
    return agxDefaultContrastApprox(norm);
  };
  const er = encode(ir), eg = encode(ig), eb = encode(ib);
  // AgX outset matrix
  const or = 1.19687900512017 * er - 0.0980208811401368 * eg - 0.0990297440797205 * eb;
  const og = -0.0528968517574562 * er + 1.15190312990417 * eg - 0.0989611768448433 * eb;
  const ob = -0.0529716355144438 * er - 0.0980434501171241 * eg + 1.15107367264116 * eb;
  return [
    Math.max(0, Math.min(1, or)) ** 2.2,
    Math.max(0, Math.min(1, og)) ** 2.2,
    Math.max(0, Math.min(1, ob)) ** 2.2,
  ];
}

/**
 * Pure CPU mirror of the WGSL resolve tone-mapping shader, used to verify
 * the final display-encoded RGB values.
 */
export function resolveToneMapRgb(
  r: number,
  g: number,
  b: number,
  toneMapping: RasterToneMapping = 'none',
  exposureEv = 0,
): [number, number, number] {
  const ev = clampExposureEv(exposureEv);
  const scale = ev === 0 ? 1 : Math.pow(2, ev);
  const sr = r * scale;
  const sg = g * scale;
  const sb = b * scale;
  const mapped = toneMapping === 'none' ? neutralCompress(sr, sg, sb)
    : toneMapping === 'aces' ? [acesChannel(sr), acesChannel(sg), acesChannel(sb)] : agxRgb(sr, sg, sb);
  return [srgbChannel(mapped[0]), srgbChannel(mapped[1]), srgbChannel(mapped[2])];
}

/** Pack resolve shader uniforms: `[mode, exposureScale, 0, 0]` (16 bytes). */
export function packRasterResolveUniforms(options: RasterResolveOptions = {}): Float32Array {
  const mode = TONE_MAP_MODE[options.toneMapping ?? 'none'] ?? 0;
  const ev = clampExposureEv(options.exposureEv);
  const exposure = ev === 0 ? 1 : Math.pow(2, ev);
  return new Float32Array([mode, exposure, 0, 0]);
}

export const RASTER_RESOLVE_SHADER = `
  ${colorTransferWgsl}
  struct ResolveParams {
    mode: f32,
    exposure: f32,
    _pad0: f32,
    _pad1: f32,
  };

  @vertex fn vertex(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
    return vec4f(vec2f(f32(index & 1u), f32(index >> 1u)) * 4.0 - 1.0, 0.0, 1.0);
  }

  @group(0) @binding(0) var scene: texture_2d<f32>;
  @group(0) @binding(1) var<uniform> params: ResolveParams;

  fn aces(c: vec3f) -> vec3f {
    let x = max(c, vec3f(0.0));
    return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3f(0.0), vec3f(1.0));
  }

  fn agxContrast(x: vec3f) -> vec3f {
    let x2 = x * x;
    let x4 = x2 * x2;
    return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
  }

  fn agx(c: vec3f) -> vec3f {
    let x = max(c, vec3f(0.0));
    let inset = mat3x3f(
      vec3f(0.842479062253094, 0.0423282422610123, 0.0423756549057051),
      vec3f(0.0784335999999992, 0.878468636469772, 0.0784336),
      vec3f(0.0792237451477643, 0.0791661274605434, 0.879142973793104),
    );
    let outset = mat3x3f(
      vec3f(1.19687900512017, -0.0528968517574562, -0.0529716355144438),
      vec3f(-0.0980208811401368, 1.15190312990417, -0.0980434501171241),
      vec3f(-0.0990297440797205, -0.0989611768448433, 1.15107367264116),
    );
    let minEv = -12.47393;
    let maxEv = 4.026069;
    let val = clamp((log2(max(inset * x, vec3f(1e-10))) - minEv) / (maxEv - minEv), vec3f(0.0), vec3f(1.0));
    // The AgX contrast fit returns gamma-encoded values. Decode before sRGB output.
    return pow(clamp(outset * agxContrast(val), vec3f(0.0), vec3f(1.0)), vec3f(2.2));
  }

  @fragment fn fragment(@builtin(position) pixel: vec4f) -> @location(0) vec4f {
    let texel = textureLoad(scene, vec2i(pixel.xy), 0);
    let exposed = texel.rgb * params.exposure;
    if (params.mode < 0.5) {
      return vec4f(linearToSrgb(clamp(neutralCompress(exposed), vec3f(0.0), vec3f(1.0))), texel.a);
    }
    if (params.mode < 1.5) {
      return vec4f(linearToSrgb(aces(exposed)), texel.a);
    }
    return vec4f(linearToSrgb(agx(exposed)), texel.a);
  }
`;

/** History only sees options affecting scene colour before the tone-map resolve. */
const probeIds = new WeakMap<object, number>();
let nextProbeId = 1;

export function rasterTemporalAppearanceKey(version: number, options: RenderOptions, environment: ResolvedEnvironment): string {
  const levels = options.environment?.specularMipmaps;
  if (levels && !probeIds.has(levels)) probeIds.set(levels, nextProbeId++);
  const volume = options.environment?.daylightVolume;
  if (volume && !probeIds.has(volume)) probeIds.set(volume, nextProbeId++);
  return JSON.stringify([version, volume && probeIds.get(volume), levels && probeIds.get(levels), options.sectionPlane, options.extraSectionPlanes, options.clipBox, options.clearColor, environment]);
}

/**
 * Single-sample floating-point scene colour target and SDR resolve pass.
 * Defaults to SDR highlight roll-off at 0 EV, followed by sRGB encoding.
 */
export class RasterResolve {
  clearColor(color: GPUColorDict): GPUColorDict {
    return linearRasterClearColor(color);
  }

  private readonly pipeline: GPURenderPipeline;
  private readonly uniformBuffer: GPUBuffer;
  private target: { texture: GPUTexture; view: GPUTextureView; binding: GPUBindGroup } | null = null;
  private options: Required<RasterResolveOptions> = { toneMapping: 'none', exposureEv: 0, temporalAA: false, reflections: false };
  private reflections: RasterReflections | null = null;
  private temporal: RasterTemporalPass | null = null;
  private temporalIndex = 0;
  private pendingTemporal: TemporalRasterFrame | null = null;
  /** Resolve bind groups for temporal output views; the views are long-lived ping-pong targets. */
  private sourceBindings = new WeakMap<GPUTextureView, GPUBindGroup>();

  jitter(): readonly [number, number] {
    if (!this.options.temporalAA) return [0, 0];
    return TEMPORAL_JITTER_SEQUENCE[this.temporalIndex % TEMPORAL_JITTER_SEQUENCE.length];
  }

  encodeTemporal(encoder: GPUCommandEncoder, frame: RelativeToEyeFrame, depth: GPUTextureView, samples: number,
    visibilityVersion: number, geometryVersion: number, appearanceVersion: number, options: RenderOptions, environment: ResolvedEnvironment, surface: GPUTextureView): GPUTextureView | undefined {
    if (!this.target || (!this.options.temporalAA && !this.options.reflections)) return undefined;
    const { width, height } = this.target.texture;
    let source = this.target.view;
    if (this.options.reflections) {
      if (this.reflections?.samples !== samples) {
        this.reflections?.destroy();
        this.reflections = new RasterReflections(this.device, samples);
      }
      source = this.reflections.encode(encoder, frame.getViewProjection(), source, depth, width, height, surface);
    }
    if (!this.options.temporalAA) return source;
    this.temporal ??= new RasterTemporalPass(this.device, samples);
    const input: TemporalRasterFrame = { width, height, visibilityVersion, geometryVersion,
      viewProjection: frame.getViewProjection(), eye: frame.getCameraWorld(),
      appearanceKey: rasterTemporalAppearanceKey(appearanceVersion, options, environment),
    };
    const view = this.temporal.encode(encoder, input, source, depth);
    this.pendingTemporal = input;
    return view;
  }

  /**
   * Advance jitter only after GPU submission, so abandoned frames never become
   * history. Nor does a frame that is not `complete` (`Renderer.pendingFrameTables`):
   * the next one shows the same view under the same keys, but not the same picture (#14772).
   */
  submitted(complete = true): boolean {
    if (!this.temporal || !this.pendingTemporal) return false;
    const continueAccumulating = this.temporal.submitted(this.pendingTemporal);
    this.pendingTemporal = null;
    this.temporalIndex++;
    if (!complete) this.temporal.reset();
    return complete && continueAccumulating;
  }

  renderTargets(): GPUTexture[] {
    return [...(this.target ? [this.target.texture] : []), ...(this.reflections?.renderTargets() ?? []), ...(this.temporal?.renderTargets() ?? [])];
  }

  constructor(private readonly device: GPUDevice, canvasFormat: GPUTextureFormat, initialOptions?: RasterResolveOptions) {
    const shader = device.createShaderModule({ code: RASTER_RESOLVE_SHADER, label: 'Raster resolve' });
    this.pipeline = device.createRenderPipeline({
      label: 'Raster resolve', layout: 'auto',
      vertex: { module: shader, entryPoint: 'vertex' },
      fragment: { module: shader, entryPoint: 'fragment', targets: [{ format: canvasFormat }] },
    });
    this.uniformBuffer = device.createBuffer({
      label: 'Raster resolve params',
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.setOptions(initialOptions ?? {});
  }

  get texture(): GPUTexture | null { return this.target?.texture ?? null; }

  getOptions(): Readonly<Required<RasterResolveOptions>> { return this.options; }

  setOptions(next: RasterResolveOptions): void {
    const toneMapping = next.toneMapping ?? this.options.toneMapping;
    const exposureEv = next.exposureEv !== undefined ? clampExposureEv(next.exposureEv) : this.options.exposureEv;
    const temporalAA = next.temporalAA ?? this.options.temporalAA;
    const reflections = next.reflections ?? this.options.reflections;
    if (!reflections && this.reflections) {
      this.reflections.destroy();
      this.reflections = null;
    }
    if ((!temporalAA || reflections !== this.options.reflections) && this.temporal) {
      this.temporal.destroy();
      this.temporal = null;
      this.pendingTemporal = null;
      this.temporalIndex = 0;
    }
    this.options = { toneMapping, exposureEv, temporalAA, reflections };
    const packed = packRasterResolveUniforms(this.options);
    this.device.queue.writeBuffer(this.uniformBuffer, 0, packed.buffer, packed.byteOffset, packed.byteLength);
  }

  sceneView(width: number, height: number): GPUTextureView {
    if (this.target && this.target.texture.width === width && this.target.texture.height === height) {
      return this.target.view;
    }

    const texture = this.device.createTexture({
      label: 'Raster HDR scene', size: { width, height }, format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    try {
      const view = texture.createView();
      const binding = this.device.createBindGroup({
        layout: this.pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: view },
          { binding: 1, resource: { buffer: this.uniformBuffer } },
        ],
      });
      this.destroyTarget();
      this.target = { texture, view, binding };
      return view;
    } catch (error) {
      texture.destroy();
      throw error;
    }
  }

  encode(encoder: GPUCommandEncoder, canvas: GPUTextureView, timestampWrites?: GPURenderPassTimestampWrites, source?: GPUTextureView): void {
    if (!this.target) return;
    const pass = encoder.beginRenderPass({
      label: 'Raster resolve',
      timestampWrites,
      colorAttachments: [{ view: canvas, loadOp: 'clear', storeOp: 'store' }],
    });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, source ? this.sourceBinding(source) : this.target.binding);
    pass.draw(3);
    pass.end();
  }

  private sourceBinding(source: GPUTextureView): GPUBindGroup {
    let binding = this.sourceBindings.get(source);
    if (!binding) {
      binding = this.device.createBindGroup({
        layout: this.pipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: source }, { binding: 1, resource: { buffer: this.uniformBuffer } }],
      });
      this.sourceBindings.set(source, binding);
    }
    return binding;
  }

  private destroyTarget(): void {
    this.target?.texture.destroy();
    this.target = null;
  }

  destroy(): void {
    this.destroyTarget();
    this.reflections?.destroy();
    this.temporal?.destroy();
    this.uniformBuffer.destroy();
  }
}
