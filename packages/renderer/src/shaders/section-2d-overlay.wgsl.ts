/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * WGSL shaders for the section 2D overlay (cut-cap fills + overlay lines).
 *
 * Two pipelines share this file because they deliberately share ONE 160-byte
 * uniform LAYOUT: the fill shader reads `viewProj … params2` (the first 144 B)
 * and the line shader reads `viewProj`, `planeOffset` and the appended
 * `lineColor` at byte offset 144. They share the layout, not the storage — each
 * draw site gets its own record in one buffer, addressed by a dynamic
 * bind-group offset; see {@link SECTION_2D_UNIFORM_SLOT_INDEX}.
 * The two `struct Uniforms` declarations below
 * must therefore stay field-for-field compatible, and every TypeScript writer
 * must address the buffer through `SECTION_2D_UNIFORM_SLOTS` rather than a
 * hand-written index. `section-2d-uniform-layout.test.ts` parses both structs
 * out of these sources and fails if either drifts from the slot table.
 */

import { colorTransferWgsl } from './color-transfer.wgsl.js';
import { overlayDepthLiftWgsl } from './depth-nudge.wgsl.js';
import { MAX_CAP_CLIP_PLANES, extraClipWgslFor } from '../extra-clip-planes.js';

/** The cap shaders' clip block: every other cutting plane and the section-box faces (#8696). */
const capClipWgsl = extraClipWgslFor(MAX_CAP_CLIP_PLANES);

/**
 * Float32 indices of each field in the shared uniform buffer.
 *
 * WGSL std140-style layout: `mat4x4<f32>` is 64 B (16 floats) and each
 * `vec4<f32>` is 16 B (4 floats), all naturally aligned, so the offsets are a
 * simple running sum. These are FLOAT offsets — multiply by 4 for the byte
 * offsets quoted in the shader comments.
 */
export const SECTION_2D_UNIFORM_SLOTS = {
  /** mat4x4<f32> — floats 0..15 (bytes 0..63) */
  viewProj: 0,
  /** vec4<f32> — floats 16..19 (bytes 64..79) */
  planeOffset: 16,
  /** vec4<f32> — floats 20..23 (bytes 80..95) */
  capFillColor: 20,
  /** vec4<f32> — floats 24..27 (bytes 96..111) */
  capStrokeColor: 24,
  /** vec4<f32> x=patternId, y=spacingPx, z=angleRad, w=widthPx — floats 28..31 */
  params: 28,
  /** vec4<f32> x=secondaryAngleRad, y,z,w reserved — floats 32..35 */
  params2: 32,
  /** vec4<f32> overlay / section-cut line colour — floats 36..39 (bytes 144..159) */
  lineColor: 36,
  /** mat4 camera-relative projection for opt-in anchored overlays. */
  rteViewProj: 40,
  /** split f64-like (origin - eye) delta; w = 1 enables RTE. */
  originDeltaHigh: 56,
  originDeltaLow: 60,
} as const;

/** Total float count of one uniform record (40 floats = 160 bytes). */
export const SECTION_2D_UNIFORM_FLOATS = 64;

/** Total byte size of one uniform record. */
export const SECTION_2D_UNIFORM_BYTES = SECTION_2D_UNIFORM_FLOATS * 4;

/**
 * One uniform slot per draw site.
 *
 * The overlay renderer issues up to seven draw sites into a **single** render pass —
 * the section cut cap plus six world-space line families — and every one of
 * them needs a different `lineColor` (and, for the cap, a different
 * `planeOffset` and the whole cap-style tail). With one record shared between
 * them the last `queue.writeBuffer` before submit is what the GPU sees for all
 * seven: `writeBuffer` is a *queue* operation, so it is applied before the
 * command buffer that references it executes, no matter where in the encoding
 * it was issued. Every earlier draw therefore rendered with the last draw's
 * uniforms — most visibly, the clash box's colour bleeding onto the annotation,
 * alignment, grid and DXF overlays, and the cap losing its fill colour and
 * hatch to the zeroed tail the line draws write.
 *
 * Each site owning a fixed slot, addressed with a dynamic bind-group offset,
 * is what makes the seven draw sites independent while keeping the buffer, the layout
 * and the bind group under the single owner issue #2456 insisted on. A slot per
 * site (rather than a bump allocator) needs no per-frame reset hook: each site
 * draws at most once per pass.
 */
/**
 * Max independently-anchored line partitions per channel in one pass.
 *
 * Spatial batching normally keeps this close to one.  The explicit 256-record
 * ceiling still bounds the shared dynamic-uniform allocation (384 KiB at the
 * WebGPU-guaranteed 256-byte stride) while accepting genuinely disjoint survey
 * features instead of making the old 32-record implementation throw midway
 * through a render submission.
 */
export const SECTION_2D_MAX_LINE_PARTITIONS = 256;

export const SECTION_2D_UNIFORM_SLOT_INDEX = {
  /** The section cut cap: fill + outline, which share one record by design. */
  sectionCut: 0,
  annotation: 1,
  alignment: 1 + SECTION_2D_MAX_LINE_PARTITIONS,
  grid: 1 + SECTION_2D_MAX_LINE_PARTITIONS * 2,
  dxf: 1 + SECTION_2D_MAX_LINE_PARTITIONS * 3,
  terrain: 1 + SECTION_2D_MAX_LINE_PARTITIONS * 4,
  centreline: 1 + SECTION_2D_MAX_LINE_PARTITIONS * 5,
  clashBox: 1 + SECTION_2D_MAX_LINE_PARTITIONS * 6,
  streetscape: 1 + SECTION_2D_MAX_LINE_PARTITIONS * 7,
  /** The cut caps of the cutting planes beyond the first (#7545): one record per plane, after every line range. */
  extraCap: 1 + SECTION_2D_MAX_LINE_PARTITIONS * 8,
} as const;

/** Caps beyond the first: one per extra plane (`MAX_EXTRA_CLIP_PLANES`) and one per section-box face (#8696). */
export const SECTION_2D_MAX_EXTRA_CAPS = 7 + 6;

/** One cap record, a partition range for every line family, and a cap record per extra plane. */
export const SECTION_2D_UNIFORM_SLOT_COUNT = 1 + SECTION_2D_MAX_LINE_PARTITIONS * 8 + SECTION_2D_MAX_EXTRA_CAPS;

/**
 * Byte stride between uniform slots for `device`.
 *
 * A dynamic offset must be a multiple of `minUniformBufferOffsetAlignment`,
 * which a device reports for itself (256 is the guaranteed-supported default,
 * but a device may allow less). Round the 160-byte record up to that alignment
 * rather than assuming either number.
 */
export function sectionUniformSlotStride(device: GPUDevice): number {
  const alignment = device.limits?.minUniformBufferOffsetAlignment ?? 256;
  const safe = Number.isFinite(alignment) && alignment > 0 ? alignment : 256;
  return Math.ceil(SECTION_2D_UNIFORM_BYTES / safe) * safe;
}

/**
 * Fill shader for the cut cap.
 *
 * Applies the user-defined cap style (fill colour + screen-space hatch) on top
 * of the EXACT 2D section polygons produced by SectionCutter. Per-vertex colour
 * DRIVES the fill when a polygon opts in (alpha >= 0): a material-layer
 * wall/slab fills each layer with its own IfcMaterial colour, matching the 3D
 * build-up. Polygons that pass the sentinel alpha -1 fall back to the uniform
 * cap style, so single-material cuts read as one architectural section exactly
 * as before. Hatch + stroke apply over either base; a polygon's own hatch
 * fields (`CutPolygon2D.hatch`, flagged per field in the override mask) replace
 * the uniform ones, so each material layer can carry its own cut pattern.
 */
export const SECTION_2D_CAP_FILL_WGSL = /* wgsl */ `
${colorTransferWgsl}
        ${capClipWgsl}
        struct Uniforms {
          viewProj:       mat4x4<f32>,
          planeOffset:    vec4<f32>,    // Small offset to render slightly in front of section plane
          capFillColor:   vec4<f32>,
          capStrokeColor: vec4<f32>,
          // x=patternId, y=spacingPx, z=angleRad, w=widthPx
          params:         vec4<f32>,
          // x=secondaryAngleRad, y,z,w reserved
          params2:        vec4<f32>,
          lineColor:       vec4<f32>,
          rteViewProj:     mat4x4<f32>,
          originDeltaHigh: vec4<f32>,
          originDeltaLow:  vec4<f32>,
        }
        @binding(0) @group(0) var<uniform> uniforms: Uniforms;
        // The cutting planes that remove this cap's fragments (#7545): every other plane,
        // in the frame clipPos is expressed in. Count 0 = nothing to clip against.
        @binding(0) @group(1) var<uniform> extraClip: ExtraClip;

        // Mirrors CAP_FILL_VERTEX_ATTRIBUTES (section-2d-lift.ts).
        struct VertexInput {
          @location(0) position:    vec3<f32>,
          @location(1) color:       vec4<f32>,
          // Per-polygon hatch: x=patternId, y=spacingPx, z=angleRad, w=widthPx
          @location(2) hatchA:      vec4<f32>,
          // x=secondaryAngleRad, y=override mask (CAP_HATCH_OVERRIDE), z,w unused
          @location(3) hatchB:      vec4<f32>,
          @location(4) hatchStroke: vec4<f32>,
        }

        struct VertexOutput {
          @builtin(position) position: vec4<f32>,
          @location(0)       color:    vec4<f32>,
          @location(1)       clipPos:  vec3<f32>,
          @location(2) @interpolate(flat) hatchA:      vec4<f32>,
          @location(3) @interpolate(flat) hatchB:      vec4<f32>,
          @location(4) @interpolate(flat) hatchStroke: vec4<f32>,
        }

        @vertex
        fn vs_main(input: VertexInput) -> VertexOutput {
          var output: VertexOutput;
          let offsetPos = input.position + uniforms.planeOffset.xyz;
          let global = uniforms.viewProj * vec4<f32>(offsetPos, 1.0);
          let relative = (offsetPos + uniforms.originDeltaHigh.xyz) + uniforms.originDeltaLow.xyz;
          output.position = select(global, uniforms.rteViewProj * vec4<f32>(relative, 1.0), uniforms.originDeltaHigh.w == 1.0);
          output.color = input.color;
          output.clipPos = relative;
          output.hatchA = input.hatchA;
          output.hatchB = input.hatchB;
          output.hatchStroke = input.hatchStroke;
          return output;
        }

        // Screen-space hatch pattern helpers (ported from section-cap.wgsl).
        fn lineMask(u: f32, s: f32, w: f32) -> f32 {
          let f = fract(u / s) * s;
          let d = min(f, s - f);
          return 1.0 - smoothstep(w * 0.5, w * 0.5 + 1.0, d);
        }
        fn rotate(p: vec2<f32>, a: f32) -> vec2<f32> {
          let c = cos(a);
          let s = sin(a);
          return vec2<f32>(c * p.x - s * p.y, s * p.x + c * p.y);
        }
        fn hatchIntensity(fragCoord: vec2<f32>, patternId: u32, spacing: f32, angle: f32, width: f32, angle2: f32) -> f32 {
          let p = fragCoord;
          if (patternId == 0u) { return 0.0; }          // solid
          if (patternId == 1u) {                         // diagonal
            let r = rotate(p, angle);
            return lineMask(r.x, spacing, width);
          }
          if (patternId == 2u) {                         // cross-hatch
            let r  = rotate(p, angle);
            let r2 = rotate(p, angle2);
            return max(lineMask(r.x, spacing, width), lineMask(r2.x, spacing, width));
          }
          if (patternId == 3u) { return lineMask(p.y, spacing, width); }    // horizontal
          if (patternId == 4u) { return lineMask(p.x, spacing, width); }    // vertical
          if (patternId == 5u) {
            // Concrete (ISO 128-50): clean regular dot grid. The previous
            // version layered dashes on top which looked noisy and broken.
            // Dots sit at every grid intersection; radius scales with
            // stroke width so the user's width slider works consistently.
            let gx = p.x - round(p.x / spacing) * spacing;
            let gy = p.y - round(p.y / spacing) * spacing;
            let d = sqrt(gx * gx + gy * gy);
            let radius = max(1.0, width * 1.2);
            return 1.0 - smoothstep(radius, radius + 1.0, d);
          }
          if (patternId == 6u) {                         // brick
            let bandH = spacing;
            let band = floor(p.y / bandH);
            // Signed parity. p is @builtin(position) today, so it is a
            // framebuffer coordinate and never negative — but u32() of a
            // negative float is an out-of-range conversion in WGSL, and the
            // moment this hatch is fed anything but fragCoord (a world- or
            // drawing-space variant) the running bond would break across
            // y = 0 in a backend-dependent way. i32(-1) & 1 is 1, so the
            // parity alternates correctly in both directions.
            let offset = select(0.0, bandH, (i32(band) & 1) == 1);
            let horiz = lineMask(p.y, bandH, width);
            let vertPos = p.x + offset * 0.5;
            let vert = step(fract(vertPos / (bandH * 2.0)), 0.02);
            return max(horiz, vert);
          }
          if (patternId == 7u) {                         // insulation
            let y = spacing * 0.5 * sin(p.x * 6.2831853 / spacing) + p.y;
            return lineMask(y, spacing, width);
          }
          return 0.0;
        }

        struct FragOut {
          @location(0) color:    vec4<f32>,
          @location(1) objectId: vec4<f32>,
        }

        @fragment
        fn fs_main(input: VertexOutput) -> FragOut {
          if (extraClipClipped(extraClip, input.clipPos)) { discard; }
          // Per-polygon hatch (CutPolygon2D.hatch): each field whose override
          // bit is set replaces the uniform cap style; mask 0 (no hatch) keeps
          // the uniform values exactly.
          let mask      = u32(input.hatchB.y + 0.5);
          let params    = select(uniforms.params, input.hatchA, (vec4<u32>(mask) & vec4<u32>(1u, 2u, 4u, 8u)) != vec4<u32>(0u));
          let stroke    = select(uniforms.capStrokeColor, input.hatchStroke, (mask & 32u) != 0u);
          let patternId = u32(params.x + 0.5);
          let spacing   = max(2.0, params.y);
          let angle     = params.z;
          let width     = max(1.0, params.w);
          let angle2    = select(uniforms.params2.x, input.hatchB.x, (mask & 16u) != 0u);

          let h = hatchIntensity(input.position.xy, patternId, spacing, angle, width, angle2);
          // Per-polygon colour (a material-layer slab fills with its own
          // IfcMaterial RGBA) overrides the uniform cap fill when present.
          // Polygons without a colour carry the sentinel alpha -1 and fall back
          // to the user's cap style, byte-identically. Hatch + stroke apply over
          // whichever base is chosen, so the architectural hatch still works.
          let useVertex = input.color.a >= 0.0;
          let baseFill = select(uniforms.capFillColor, input.color, useVertex);
          let rgb = mix(rasterDisplayColor(baseFill.rgb), rasterDisplayColor(stroke.rgb), h * stroke.a);
          let a   = max(baseFill.a, h * stroke.a);

          var out: FragOut;
          out.color    = vec4<f32>(rgb, a);
          out.objectId = vec4<f32>(0.0, 0.0, 0.0, 0.0);
          return out;
        }
      `;

/**
 * Line shader for the section-cut outline and the standalone world-space line
 * overlays (annotation / alignment / grid / DXF / clash box).
 */
function lineShaderWgsl(clipped: boolean): string {
  return /* wgsl */ `
${colorTransferWgsl}
        // Mirrors the fill shader's uniform layout so both pipelines can share
        // one buffer; the line shader only reads viewProj, planeOffset and the
        // appended lineColor (byte offset 144). capFillColor/… are unused here but
        // declared for correct field offsets.
        struct Uniforms {
          viewProj: mat4x4<f32>,
          planeOffset: vec4<f32>,
          capFillColor: vec4<f32>,
          capStrokeColor: vec4<f32>,
          params: vec4<f32>,
          params2: vec4<f32>,
          lineColor: vec4<f32>,
          rteViewProj: mat4x4<f32>,
          originDeltaHigh: vec4<f32>,
          originDeltaLow: vec4<f32>,
        }
        @binding(0) @group(0) var<uniform> uniforms: Uniforms;
        ${clipped ? `${capClipWgsl}
        @binding(0) @group(1) var<uniform> extraClip: ExtraClip;` : ''}
        ${overlayDepthLiftWgsl}

        struct VertexInput {
          @location(0) position: vec3<f32>,
        }

        struct VertexOutput {
          @builtin(position) position: vec4<f32>,${clipped ? `
          @location(0) clipPos: vec3<f32>,` : ''}
        }

        @vertex
        fn vs_main(input: VertexInput) -> VertexOutput {
          var output: VertexOutput;
          let offsetPos = input.position + uniforms.planeOffset.xyz;
          let global = uniforms.viewProj * vec4<f32>(offsetPos, 1.0);
          let relative = (offsetPos + uniforms.originDeltaHigh.xyz) + uniforms.originDeltaLow.xyz;
          let clip = select(global, uniforms.rteViewProj * vec4<f32>(relative, 1.0), uniforms.originDeltaHigh.w == 1.0);
          // Reverse-Z decal lift for lines coplanar with model faces
          // (issue #812). WebGPU forbids depthStencil.depthBias on non-
          // triangle topologies, so we do the equivalent in clip space —
          // enough to beat MSAA jitter and the mesh depth nudge on annotation
          // lines that ride exactly on a wall/floor.
          output.position = vec4<f32>(clip.x, clip.y, overlayLiftedClipZ(clip, uniforms.viewProj), clip.w);${clipped ? `
          output.clipPos = relative;` : ''}
          return output;
        }

        struct FragOutLine {
          @location(0) color:    vec4<f32>,
          @location(1) objectId: vec4<f32>,
        }

        @fragment
        fn fs_main(input: VertexOutput) -> FragOutLine {
          ${clipped ? 'if (extraClipClipped(extraClip, input.clipPos)) { discard; }' : ''}
          var out: FragOutLine;
          out.color    = vec4f(rasterDisplayColor(uniforms.lineColor.rgb), uniforms.lineColor.a);  // consumer-themeable (defaults black)
          out.objectId = vec4<f32>(0.0, 0.0, 0.0, 0.0);
          return out;
        }
      `;
}

export const SECTION_2D_OVERLAY_LINE_WGSL = lineShaderWgsl(false);

/**
 * The section-cut outline's line shader, clipped like the cap fill it rides on:
 * an outline must vanish where another cutting plane (#7545) removes its cap.
 * The world-space line families keep the unclipped shader above.
 */
export const SECTION_2D_CAP_LINE_WGSL = lineShaderWgsl(true);
