/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { colorTransferWgsl } from './color-transfer.wgsl.js';
import { groundDepthLiftWgsl } from './depth-nudge.wgsl.js';
import { capClipWgsl, lineUniformsWgsl } from './section-2d-overlay.wgsl.js';

/** Vertices of one strip. The casings of a buffer are drawn first, then the cores: vertices 6 to 11. */
export const CASED_LINE_STRIP_VERTICES = 6;

/**
 * A line some pixels wide with an edge in a second colour, for ground no single colour is legible
 * on. A line primitive is always one pixel wide, so each segment is an instanced strip of two
 * triangles, read from the same vertex buffer as a plain line's two ends. `params` holds half the
 * width of the core and of the casing, and the viewport, in CSS pixels.
 */
export function casedLineShaderWgsl(clipped: boolean): string {
  return /* wgsl */ `
${colorTransferWgsl}
        ${lineUniformsWgsl}
        ${clipped ? `${capClipWgsl}
        @binding(0) @group(1) var<uniform> extraClip: ExtraClip;` : ''}
        ${groundDepthLiftWgsl}

        struct VertexInput {
          @location(0) start: vec3<f32>,
          @location(1) end: vec3<f32>,
          @builtin(vertex_index) vertex: u32,
        }

        struct VertexOutput {
          @builtin(position) position: vec4<f32>,
          @location(0) @interpolate(flat) color: vec4<f32>,${clipped ? `
          @location(1) clipPos: vec3<f32>,` : ''}
        }

        // Whatever is nearer than this to the eye's plane is cut off a segment before it is widened.
        const NEAR_W: f32 = 0.01;
        const STEEPEST_GROUND: f32 = 0.6;

        // Where the ray of the pixel \`offset\` away from a point meets the level \`rise\` metres above
        // it: xy the way there along the ground (x and z), z whether there is such a place.
        fn onLevel(clip: vec4<f32>, offset: vec2<f32>, rise: f32, viewProj: mat4x4<f32>) -> vec3<f32> {
          let to = clip.xy / clip.w + offset;
          let raised = clip + viewProj[1] * rise;
          let miss = to * raised.w - raised.xy;
          let x = viewProj[0].xy - to * viewProj[0].w;
          let z = viewProj[2].xy - to * viewProj[2].w;
          let det = x.x * z.y - x.y * z.x;
          if (abs(det) < 1e-12) { return vec3<f32>(0.0); }
          return vec3<f32>((miss.x * z.y - miss.y * z.x) / det, (x.x * miss.y - x.y * miss.x) / det, 1.0);
        }

        // Moves a point of the line sideways on the screen, along the ground: with the depth of
        // the line itself, the half of the strip nearer to the eye would sink into it. The
        // ground may slope, so the strip lies above it by as much as a slope can rise on the way,
        // but by no more than its own width on the screen: under a flat view the way is long, and
        // the road would show through the foot of a building in front of it.
        fn widened(clip: vec4<f32>, offset: vec2<f32>, viewProj: mat4x4<f32>) -> vec4<f32> {
          let upright = vec4<f32>(clip.xy + offset * clip.w, clip.zw);
          let flat = onLevel(clip, offset, 0.0, viewProj);
          let right = vec3<f32>(viewProj[0].x, viewProj[1].x, viewProj[2].x);
          let up = vec3<f32>(viewProj[0].y, viewProj[1].y, viewProj[2].y);
          let onScreen = length(offset * clip.w / vec2<f32>(length(right), length(up)));
          let rise = min(STEEPEST_GROUND * length(flat.xy), onScreen);
          let way = onLevel(clip, offset, rise, viewProj);
          let level = clip + viewProj[0] * way.x + viewProj[1] * rise + viewProj[2] * way.y;
          // Near the horizon the ground of the next pixel is far away.
          if (way.z == 0.0 || level.w < 0.8 * clip.w || level.w > 1.25 * clip.w) { return upright; }
          return level;
        }

        @vertex
        fn vs_main(input: VertexInput) -> VertexOutput {
          let corner = input.vertex % ${CASED_LINE_STRIP_VERTICES}u;
          let isCasing = input.vertex < ${CASED_LINE_STRIP_VERTICES}u;
          let atEnd = corner == 1u || corner == 2u || corner == 4u;
          let side = select(-1.0, 1.0, corner == 2u || corner == 4u || corner == 5u);

          let rte = uniforms.originDeltaHigh.w == 1.0;
          let toEye = uniforms.originDeltaHigh.xyz;
          var viewProj = uniforms.viewProj;
          if (rte) { viewProj = uniforms.rteViewProj; }
          var a = input.start + uniforms.planeOffset.xyz;
          var b = input.end + uniforms.planeOffset.xyz;
          let relativeA = (a + toEye) + uniforms.originDeltaLow.xyz;
          let relativeB = (b + toEye) + uniforms.originDeltaLow.xyz;
          a = select(a, relativeA, rte);
          b = select(b, relativeB, rte);
          let clipA = viewProj * vec4<f32>(a, 1.0);
          let clipB = viewProj * vec4<f32>(b, 1.0);

          var output: VertexOutput;
          output.color = select(uniforms.lineColor, uniforms.capStrokeColor, isCasing);
          if (clipA.w < NEAR_W && clipB.w < NEAR_W) {
            output.position = vec4<f32>(0.0, 0.0, -2.0, 1.0);
            return output;
          }
          let entry = select(0.0, (NEAR_W - clipA.w) / (clipB.w - clipA.w), clipA.w < NEAR_W);
          let exit = select(1.0, (NEAR_W - clipA.w) / (clipB.w - clipA.w), clipB.w < NEAR_W);
          let first = mix(clipA, clipB, entry);
          let last = mix(clipA, clipB, exit);

          let pixels = 0.5 * uniforms.params.zw;
          let run = (last.xy / last.w - first.xy / first.w) * pixels;
          let length = length(run);
          var along = vec2<f32>(1.0, 0.0);
          if (length > 1e-3) { along = run / length; }
          // Past the ends as well, so that the strips of a bend leave no gap.
          let halfWidth = select(uniforms.params.x, uniforms.params.y, isCasing);
          let offset = (along * select(-1.0, 1.0, atEnd) + vec2<f32>(-along.y, along.x) * side) * halfWidth;
          let clip = widened(select(first, last, atEnd), offset / pixels, viewProj);
          output.position = vec4<f32>(clip.x, clip.y, groundLiftedClipZ(clip, uniforms.viewProj), clip.w);${clipped ? `
          output.clipPos = mix(relativeA, relativeB, select(entry, exit, atEnd));` : ''}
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
          out.color    = vec4f(rasterDisplayColor(input.color.rgb), input.color.a);
          out.objectId = vec4<f32>(0.0, 0.0, 0.0, 0.0);
          return out;
        }
      `;
}
