/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { describe, it } from 'node:test';
import type { ExtraClipPlane } from './clip-types.js';
import { DEFAULT_OVERLAY_THEME, type RoadsColors } from './overlay-theme.js';
import { OverlayThemeApplier } from './overlay-theme-uniforms.js';
import { CASED_LINE_CORE_PX, CASED_LINE_EDGE_PX } from './section-2d-cased-line.js';
import { LINE_OVERLAY_CHANNELS, Section2DOverlayRenderer } from './section-2d-overlay.js';
import { casedLineShaderWgsl } from './shaders/cased-line.wgsl.js';
import {
  ORTHOGRAPHIC_DEPTH_NUDGE_PER_LEVEL, ORTHOGRAPHIC_MAX_DEPTH_NUDGE_METRES, PERSPECTIVE_MAX_PAINTED_DEPTH_NUDGE_RELATIVE,
  orthographicOverlayLiftLevels,
} from './shaders/depth-nudge.wgsl.js';
import { SECTION_2D_UNIFORM_FLOATS, SECTION_2D_UNIFORM_SLOTS } from './shaders/section-2d-overlay.wgsl.js';

// The package types only its CommonJS entry, whose names Node cannot import.
const { WgslExec, WgslParser } = createRequire(import.meta.url)('wgsl_reflect') as typeof import('wgsl_reflect');

(globalThis as Record<string, unknown>).GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
(globalThis as Record<string, unknown>).GPUBufferUsage = { COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64 };

const ROADS = { line: [1, 0.8, 0, 1], casing: [0.1, 0.1, 0.1, 1] } satisfies RoadsColors;
const INK = [0.5, 0.5, 0.75, 1];
const VIEWPORT = [800, 600] as const;
const SEGMENTS = new Float32Array([0, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 1]);
const CLIP: ExtraClipPlane[] = [{ normal: [0, 1, 0], distance: 5, flipped: false }];

interface Draw { pipeline: GPURenderPipelineDescriptor; args: number[]; uniforms: Float32Array; clipped: boolean }

function setup() {
  const slots = new Map<string, Float32Array>();
  const pipelines: GPURenderPipelineDescriptor[] = [];
  const buffer = (size: number) => ({ size, destroy() { /* nothing to free */ } });
  const device = {
    limits: { minUniformBufferOffsetAlignment: 256, maxBufferSize: 1 << 28 },
    createBindGroupLayout: () => ({}),
    createPipelineLayout: (d: GPUPipelineLayoutDescriptor) => ({ groups: [...d.bindGroupLayouts].length }),
    createShaderModule: () => ({}),
    createRenderPipeline: (d: GPURenderPipelineDescriptor) => { pipelines.push(d); return d; },
    createBindGroup: () => ({}),
    createBuffer: (d: GPUBufferDescriptor) => buffer(d.size),
    queue: { writeBuffer: (_: unknown, offset: number, data: Float32Array) => { if (data.length === SECTION_2D_UNIFORM_FLOATS) slots.set(String(offset), data.slice()); } },
  } as unknown as GPUDevice;
  const overlay = new Section2DOverlayRenderer(device, 'bgra8unorm');
  const draws: Draw[] = [];
  let pipeline: GPURenderPipelineDescriptor | null = null, slot = 0, clipped = false;
  const pass = {
    setPipeline: (p: GPURenderPipelineDescriptor) => { pipeline = p; clipped = false; },
    setBindGroup: (group: number, _: unknown, [offset]: number[]) => { if (group === 0) slot = offset; else clipped = true; },
    setVertexBuffer: () => { /* one buffer per channel */ },
    draw: (...args: number[]) => {
      assert.ok(pipeline, 'a pipeline is set before a draw');
      draws.push({ pipeline, args, uniforms: slots.get(String(slot)) ?? new Float32Array(), clipped });
    },
  } as unknown as GPURenderPassEncoder;
  const drawn = (channel: (typeof LINE_OVERLAY_CHANNELS)[number], clippedBy: readonly ExtraClipPlane[] = []) => {
    draws.length = 0;
    overlay.setLineOverlay(channel, SEGMENTS);
    overlay.drawLineOverlay(pass, new Float32Array(16), channel, undefined, undefined, clippedBy, VIEWPORT);
    return [...draws];
  };
  return { overlay, drawn, pipelines };
}

const colorOf = (draw: Draw, slot: 'lineColor' | 'capStrokeColor') => [...draw.uniforms.subarray(SECTION_2D_UNIFORM_SLOTS[slot], SECTION_2D_UNIFORM_SLOTS[slot] + 4)].map(v => Math.round(v * 100) / 100);
const theme = (roads?: RoadsColors) => ({ ...DEFAULT_OVERLAY_THEME, overlayLine: INK as [number, number, number, number], ...(roads && { roads }) });

describe('the roads’ own colours', () => {
  it('draws every edge before the lines, both from the same segments', () => {
    const { overlay, drawn } = setup();
    new OverlayThemeApplier().set(theme(ROADS), null, overlay);
    const draws = drawn('roads');
    assert.deepEqual(draws.map(draw => draw.args), [[6, 2], [6, 2, 6]]);
    for (const draw of draws) {
      assert.equal(draw.pipeline.primitive?.topology, 'triangle-list');
      assert.deepEqual(colorOf(draw, 'lineColor'), ROADS.line);
      assert.deepEqual(colorOf(draw, 'capStrokeColor'), ROADS.casing);
    }
  });

  it('leaves every other channel a plain line in the overlay colour', () => {
    const { overlay, drawn } = setup();
    new OverlayThemeApplier().set(theme(ROADS), null, overlay);
    for (const channel of LINE_OVERLAY_CHANNELS.filter(name => name !== 'roads')) {
      const draws = drawn(channel);
      assert.deepEqual(draws.map(draw => draw.args), [[4]], channel);
      assert.equal(draws[0].pipeline.primitive?.topology, 'line-list', channel);
      assert.deepEqual(colorOf(draws[0], 'lineColor'), INK, channel);
    }
  });

  it('draws the roads in the overlay colour without an edge when the theme names no colours for them', () => {
    const { overlay, drawn } = setup();
    const applier = new OverlayThemeApplier();
    applier.set(theme(ROADS), null, overlay);
    applier.set(theme(), null, overlay);
    const draws = drawn('roads');
    assert.deepEqual(draws.map(draw => [draw.args, colorOf(draw, 'lineColor')]), [[[6, 2, 6], INK]]);
  });

  it('draws the line alone when the theme names no colour for its edge', () => {
    const { overlay, drawn } = setup();
    new OverlayThemeApplier().set(theme({ line: ROADS.line }), null, overlay);
    assert.deepEqual(drawn('roads').map(draw => [draw.args, colorOf(draw, 'lineColor')]), [[[6, 2, 6], ROADS.line]]);
  });

  it('gives them to a renderer that is created later', () => {
    const applier = new OverlayThemeApplier();
    applier.set(theme(ROADS), null, null);
    const { overlay, drawn } = setup();
    applier.reapply(null, overlay);
    assert.deepEqual(colorOf(drawn('roads')[0], 'lineColor'), ROADS.line);
  });

  it('cuts them with the section, by the clip block of the frame', () => {
    const { overlay, drawn } = setup();
    new OverlayThemeApplier().set(theme(ROADS), null, overlay);
    const draws = drawn('roads', CLIP);
    assert.equal(draws.length, 2);
    for (const draw of draws) {
      assert.ok(draw.clipped, 'the clip block is bound');
      assert.equal((draw.pipeline.layout as unknown as { groups: number }).groups, 2);
    }
    assert.ok(!drawn('roads')[0].clipped, 'and not without a section');
  });

  it('builds its pipelines at the first draw only, and anew after a disposal', () => {
    const { overlay, drawn, pipelines } = setup();
    new OverlayThemeApplier().set(theme(ROADS), null, overlay);
    const cased = () => pipelines.filter(pipeline => pipeline.label?.startsWith('cased-line')).length;
    drawn('grid');
    assert.equal(cased(), 0, 'no roads, no pipeline');
    drawn('roads');
    drawn('roads');
    assert.equal(cased(), 1);
    overlay.dispose();
    drawn('roads');
    assert.equal(cased(), 2);
  });
});

type Vec4 = [number, number, number, number];

/** Runs the shipped vertex stage for the 12 vertices of a segment. */
function strip(viewProj: number[], start: number[], end: number[], widths = [CASED_LINE_CORE_PX / 2, CASED_LINE_CORE_PX / 2 + CASED_LINE_EDGE_PX]): { position: Vec4; color: number[] }[] {
  const uniforms = new Float32Array(SECTION_2D_UNIFORM_FLOATS);
  uniforms.set(viewProj, SECTION_2D_UNIFORM_SLOTS.viewProj);
  uniforms.set(ROADS.line, SECTION_2D_UNIFORM_SLOTS.lineColor);
  uniforms.set(ROADS.casing, SECTION_2D_UNIFORM_SLOTS.capStrokeColor);
  uniforms.set([...widths, ...VIEWPORT], SECTION_2D_UNIFORM_SLOTS.params);
  const vec = (v: number[]) => `vec3<f32>(${v.map(n => n.toFixed(6)).join(', ')})`;
  const code = casedLineShaderWgsl(false) + `
    @group(0) @binding(1) var<storage, read_write> result: array<vec4<f32>, 24>;
    @compute @workgroup_size(1) fn main() {
      for (var i = 0u; i < 12u; i++) {
        var input: VertexInput;
        input.start = ${vec(start)};
        input.end = ${vec(end)};
        input.vertex = i;
        let output = vs_main(input);
        result[i * 2u] = output.position;
        result[i * 2u + 1u] = output.color;
      }
    }`;
  const result = new Float32Array(96);
  new WgslExec(new WgslParser().parse(code)).dispatchWorkgroups('main', 1, { 0: { 0: uniforms, 1: result } });
  return Array.from({ length: 12 }, (_, i) => ({
    position: [...result.subarray(i * 8, i * 8 + 4)] as Vec4, color: [...result.subarray(i * 8 + 4, i * 8 + 8)],
  }));
}

/** Reverse-Z perspective, near plane at 0.1 m, from 10 m above the ground looking down at 45°, in column order. */
function obliqueView(): number[] {
  const f = 1, near = 0.1, c = Math.SQRT1_2, aspect = VIEWPORT[0] / VIEWPORT[1];
  // Eye at (0, 10, 10), looking at the origin: right +x, up (0, c, -c), back (0, c, c).
  const depth = 10 / c;
  return [
    f / aspect, 0, 0, 0,
    0, f * c, 0, -c,
    0, -f * c, 0, -c,
    0, 0, near, depth,
  ];
}

const pixel = ([x, y, , w]: Vec4) => [x / w * VIEWPORT[0] / 2, y / w * VIEWPORT[1] / 2];

describe('the strip of a line with an edge', () => {
  const view = obliqueView();

  it('is as wide on the screen as it says, whatever its direction', () => {
    for (const end of [[4, 0, 0], [0, 0, 4], [3, 0, -3]]) {
      const corners = strip(view, [0, 0, 0], end);
      for (const [from, width] of [[0, CASED_LINE_CORE_PX + 2 * CASED_LINE_EDGE_PX], [6, CASED_LINE_CORE_PX]]) {
        const [a, b] = [corners[from], corners[from + 5]].map(corner => pixel(corner.position));
        assert.ok(Math.abs(Math.hypot(a[0] - b[0], a[1] - b[1]) - width) < 0.01, `towards ${end}: ${Math.hypot(a[0] - b[0], a[1] - b[1])} px for ${width}`);
      }
    }
  });

  it('is the edge first and then the line', () => {
    const colors = strip(view, [0, 0, 0], [4, 0, 0]).map(corner => corner.color.map(v => Math.round(v * 100) / 100));
    assert.deepEqual(colors, [...Array(6).fill(ROADS.casing), ...Array(6).fill(ROADS.line)]);
  });

  it('lies on level ground, so that neither half sinks into it', () => {
    for (const { position: [x, y, z, w] } of strip(view, [-2, 0, 1], [3, 0, 0])) {
      // Where the pixel's ray meets the ground, in the depth of the reverse-Z view (near / distance).
      const c = Math.SQRT1_2, slope = y / w;
      const distance = 10 / (c - slope * c);
      const ground = 0.1 / distance;
      assert.ok(z / w > ground && z / w - ground < 0.015 * ground, `depth ${z / w} on ground at ${ground}, x ${x / w}`);
    }
  });

  it('fills a bend: each strip reaches past its end by half its width', () => {
    const corners = strip(view, [0, 0, 0], [4, 0, 0]).map(corner => pixel(corner.position));
    const end = pixel(clip(view, [4, 0, 0]));
    assert.ok(Math.abs(corners[7][0] - end[0] - CASED_LINE_CORE_PX / 2) < 0.01, 'line');
    assert.ok(Math.abs(corners[1][0] - end[0] - CASED_LINE_CORE_PX / 2 - CASED_LINE_EDGE_PX) < 0.01, 'edge');
  });

  it('is cut where the segment passes behind the eye, and gone where all of it does', () => {
    for (const [start, end] of [[[0, 0, 0], [0, 0, 200]], [[0, 0, 200], [0, 0, 0]]]) {
      for (const { position } of strip(view, start, end)) assert.ok(position[3] > 0 && position.every(Number.isFinite), `${start} to ${end}: ${position}`);
    }
    for (const { position: [, , z, w] } of strip(view, [0, 0, 100], [0, 0, 200])) assert.ok(z < 0 && w === 1, 'outside the depth range');
  });
});

/** A view of the origin from `distance`, `pitch` degrees above the horizon, as `camera-matrices.ts` sets it up. */
function cityView(distance: number, pitch: number, orthographic = false) {
  const s = Math.sin(pitch * Math.PI / 180), c = Math.cos(pitch * Math.PI / 180);
  const eye = [0, distance * s, distance * c], near = distance * 0.001, f = 1 / Math.tan(Math.PI / 8), aspect = VIEWPORT[0] / VIEWPORT[1];
  const range = 2 * distance, h = distance / f;
  const viewProj = orthographic
    ? [1 / (h * aspect), 0, 0, 0, 0, c / h, s / range, 0, 0, -s / h, c / range, 0, 0, 0, 0.5, 1]
    : [f / aspect, 0, 0, 0, 0, f * c, 0, -s, 0, -f * s, 0, -c, 0, 0, near, distance];
  /** Depth in the buffer of a surface through `point` with the slopes `[east, south]`, at a place on the screen. */
  const surface = (x: number, y: number, point: number[], slope: number[], nudged: boolean): number => {
    const normal = [-slope[0], 1, -slope[1]], dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    // The pixel's ray: right +x, up (0, c, -s), forward (0, -s, -c).
    const [start, ray] = orthographic
      ? [[x * h * aspect, eye[1] + y * h * c, eye[2] - y * h * s], [0, -s, -c]]
      : [eye, [x * aspect / f, -s + y / f * c, -c - y / f * s]];
    const along = dot(point.map((v, i) => v - start[i]), normal) / dot(ray, normal);
    if (!orthographic) return near / along * (nudged ? 1 + PERSPECTIVE_MAX_PAINTED_DEPTH_NUDGE_RELATIVE : 1);
    const steps = Math.min(Math.floor(ORTHOGRAPHIC_MAX_DEPTH_NUDGE_METRES / (range * ORTHOGRAPHIC_DEPTH_NUDGE_PER_LEVEL)), 255) + 1;
    return 0.5 + (distance - along) / range + (nudged ? (orthographicOverlayLiftLevels(steps) - 2) * ORTHOGRAPHIC_DEPTH_NUDGE_PER_LEVEL : 0);
  };
  return { viewProj, surface };
}

/** Slopes to the east and south. Seen from 15° up, a steep one faces away from the eye. */
const GENTLE = [[0, 0], [0.1, 0], [0, 0.08], [0, -0.1]];
const STEEP = [[0.3, 0], [0, 0.3], [0, -0.3], [-0.2, 0.2]];

describe('the depth of the roads in a city', () => {
  for (const orthographic of [false, true]) for (const distance of [30, 600, 5000]) {
    const at = `${distance} m away, ${orthographic ? 'orthographic' : 'perspective'}`;

    it(`lies in front of open terrain, also on a slope (${at})`, () => {
      for (const pitch of [15, 35, 80]) for (const slope of pitch === 15 ? GENTLE : [...GENTLE, ...STEEP]) for (const end of [[8, 0], [0, 8], [5, -5]]) {
        const { viewProj, surface } = cityView(distance, pitch, orthographic);
        const height = ([x, z]: number[]) => slope[0] * x + slope[1] * z;
        for (const { position: [x, y, z, w] } of strip(viewProj, [0, 0, 0], [end[0], height(end), end[1]])) {
          assert.ok(z / w > surface(x / w, y / w, [0, 0, 0], slope, true), `pitch ${pitch}°, slope ${slope}, towards ${end}: ${z / w} against ${surface(x / w, y / w, [0, 0, 0], slope, true)}`);
        }
      }
    });
  }

  for (const orthographic of [false, true]) it(`clears the furthest a surface is nudged by itself, without the height of its strip (${orthographic ? 'orthographic' : 'perspective'})`, () => {
    for (const distance of [30, 600, 5000]) {
      const { viewProj, surface } = cityView(distance, 35, orthographic);
      for (const { position: [x, y, z, w] } of strip(viewProj, [0, 0, 0], [8, 0, 0], [0, 0])) {
        assert.ok(z / w > surface(x / w, y / w, [0, 0, 0], [0, 0], true), `${distance} m away`);
      }
    }
  });

  for (const orthographic of [false, true]) it(`lies behind a roof above it, 600 m away (${orthographic ? 'orthographic' : 'perspective'})`, () => {
    for (const pitch of [15, 35, 80]) for (const end of [[8, 0], [0, 8]]) {
      const { viewProj, surface } = cityView(600, pitch, orthographic);
      for (const { position: [x, y, z, w] } of strip(viewProj, [0, 0, 0], [end[0], 0, end[1]])) {
        assert.ok(z / w < surface(x / w, y / w, [0, 3, 0], [0, 0], false), `pitch ${pitch}°: the road shows through a roof 3 m above it`);
      }
    }
  });
});

function clip(m: number[], [x, y, z]: number[]): Vec4 {
  return [0, 1, 2, 3].map(r => m[r] * x + m[4 + r] * y + m[8 + r] * z + m[12 + r]) as Vec4;
}
