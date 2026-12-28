/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Vertex structs, octahedral normal decoding, and vertex entry points
 * (`vs_main_quantized`, `vs_main`, `vs_instanced`) composed into `main.wgsl.ts`.
 */
import { LOD1_FIRST_INSTANCE, NORMAL_MODES_FIRST_INSTANCE } from '../lod-parts.js';

export const mainVertexWgsl = `        struct VertexInput {
          @location(0) position: vec3<f32>,
          @location(1) normal: vec3<f32>,
          @location(2) entityId: u32,
        }

        struct VertexOutput {
          @invariant @builtin(position) position: vec4<f32>,
          @location(0) worldPos: vec3<f32>,
          @location(1) normal: vec3<f32>,
          @location(2) @interpolate(flat) entityId: u32,
          @location(9) @interpolate(flat) sectionEntityId: u32,
          @location(10) @interpolate(flat) leadNormal: vec4<f32>, // w = 1: the triangle orients by its first vertex's normal; w = 2: a LOD1 face, oriented toward the eye
          // Per-draw albedo carried from the vertex stage so the fragment shader
          // is shared by the flat path (vs_main writes uniforms.baseColor — the
          // per-batch colour) AND the instanced path
          // (vs_instanced writes the per-occurrence colour from the instance
          // buffer). For the flat path this is identical to reading
          // uniforms.baseColor directly (the value is constant across the draw).
          @location(4) color: vec4<f32>,
          // Per-occurrence selection flag for the instanced path (bit 0 = selected).
          // vs_main writes 0 (the flat path selects via uniforms.flags.x instead);
          // vs_instanced writes the per-instance flag from the instance buffer, so a
          // single selected occurrence highlights without re-drawing.
          @location(5) @interpolate(flat) instSelected: u32,
          // Camera-relative position for fragment operations that compare
          // geometry to section/crop boundaries or take derivatives. This is
          // intentionally separate from worldPos: shadow maps still consume
          // their established world-space light matrix until their depth pass
          // is migrated as one transaction.
          @location(8) @interpolate(linear) geometricDepth: f32,
          @location(6) eyePos: vec3<f32>,
        }

        // Per-instance vertex-buffer inputs (slot 1, stepMode 'instance') used by
        // vs_instanced. The mat4 arrives as four COLUMN vec4s (WGSL mat4x4 is
        // column-major), matching composeInstanceMatrix's column-major output +
        // the pipeline's slot-1 attribute offsets (0/16/32/48).
        //
        // Location namespaces: vertex-INPUT @location (this struct + VertexInput)
        // and inter-stage @location (VertexOutput) are INDEPENDENT in WGSL, so
        // InstanceInput.m1 @location(4) does NOT collide with VertexOutput.color
        // @location(4) — exactly as VertexInput.entityId and VertexOutput.entityId
        // already BOTH use @location(2). Within the INPUT namespace the per-vertex
        // inputs (0..2) and per-instance inputs (3..8) stay distinct.
        struct InstanceInput {
          @location(3) m0: vec4<f32>,
          @location(4) m1: vec4<f32>,
          @location(5) m2: vec4<f32>,
          @location(6) m3: vec4<f32>,
          @location(7) instEntityId: u32,
          @location(8) instColor: vec4<f32>,
          @location(9) instSelected: u32,
          @location(10) anchorHigh: vec4<f32>,
          @location(11) anchorLow: vec4<f32>,
        }

        // 12-byte quantized vertex (issue #1682 phase 6): uint16x4 (lattice
        // position xyz + packed octahedral normal in w as (u8x << 8 | u8y))
        // followed by the u32 entityId lane. Dequantization is BIT-EXACT for
        // the 2^-10 lattice: quantMin and q*step are both (integer)·2^-10,
        // so coincident points across batches stay coincident (the shared-
        // origin z-fight guarantee survives quantization).
        struct QuantizedVertexInput {
          @location(0) q: vec4<u32>,     // uint16x4: x, y, z, packedOct
          @location(2) entityId: u32,
        }

        fn octDecodeN(packed: u32) -> vec3<f32> {
          let ox = (f32((packed >> 8u) & 255u) / 255.0) * 2.0 - 1.0;
          let oy = (f32(packed & 255u) / 255.0) * 2.0 - 1.0;
          var n = vec3<f32>(ox, oy, 1.0 - abs(ox) - abs(oy));
          if (n.z < 0.0) {
            let tx = (1.0 - abs(oy)) * select(-1.0, 1.0, ox >= 0.0);
            let ty = (1.0 - abs(ox)) * select(-1.0, 1.0, oy >= 0.0);
            n = vec3<f32>(tx, ty, n.z);
          }
          return normalize(n);
        }

        // Shared flat-path vertex shading — vs_main and vs_main_quantized
        // differ ONLY in how position/normal are sourced.
        fn shadeFlatVertex(localPos: vec3<f32>, localNormal: vec3<f32>, entityId: u32) -> VertexOutput {
          var output: VertexOutput;
          let worldPos = uniforms.model * vec4<f32>(localPos, 1.0);
          let eyePos = rtePosition(localPos).xyz;
          let rte = (uniforms.flags.x & RTE_DRAWABLE_FLAG) != 0u;
          output.position = select(uniforms.viewProj * worldPos, uniforms.rteViewProj * vec4<f32>(eyePos, 1.0), rte);
          // Anti z-fighting depth nudge — see vs_main's comment.
          let zHash = flatNudgeHash(entityId);
          output.geometricDepth = output.position.z / output.position.w;
          output.position.z = nudgedClipZ(output.position, zHash, uniforms.viewProj);
          output.worldPos = worldPos.xyz;
          output.normal = normalize((uniforms.model * vec4<f32>(localNormal, 0.0)).xyz);
          output.entityId = entityId;
          output.sectionEntityId = sectionEntityFromLane(uniforms.overrideParams.x, entityId);
          output.color = uniforms.baseColor;
          output.instSelected = 0u;
          output.eyePos = eyePos;
          return output;
        }

        // At NORMAL_MODES_FIRST_INSTANCE (lod-parts.ts) the oct normal's low bit is COMPACT_FLAT_NORMAL_BIT.
        @vertex
        fn vs_main_quantized(input: QuantizedVertexInput, @builtin(instance_index) firstInstance: u32) -> VertexOutput {
          let p = uniforms.quantParams.xyz
            + vec3<f32>(f32(input.q.x), f32(input.q.y), f32(input.q.z)) * uniforms.quantParams.w;
          var output = shadeFlatVertex(p, octDecodeN(input.q.w), input.entityId);
          if (firstInstance == ${NORMAL_MODES_FIRST_INSTANCE}u && (input.q.w & 1u) == 1u) { output.leadNormal = vec4<f32>(output.normal, 1.0); }
          if (firstInstance == ${LOD1_FIRST_INSTANCE}u) { output.leadNormal = vec4<f32>(0.0, 0.0, 0.0, 2.0); }
          return output;
        }

        @vertex
        fn vs_main(input: VertexInput, @builtin(instance_index) instanceIndex: u32) -> VertexOutput {
          var output: VertexOutput;
          let worldPos = uniforms.model * vec4<f32>(input.position, 1.0);
          let eyePos = rtePosition(input.position).xyz;
          let rte = (uniforms.flags.x & RTE_DRAWABLE_FLAG) != 0u;
          output.position = select(uniforms.viewProj * worldPos, uniforms.rteViewProj * vec4<f32>(eyePos, 1.0), rte);
          // Anti z-fighting: deterministic depth nudge.
          // Knuth multiplicative hash spreads sequential IDs across 0-255 so
          // coplanar faces from different entities always get distinct depths.
          // Material-layer walls slice into one closed solid per layer, all
          // sharing the PARENT wall's expressId, so adjacent layers' coincident
          // interface caps would get the same entity nudge and z-fight into a
          // flickering comb ("see inside the wall"). To separate them we fold in
          // an 8-bit MATERIAL-COLOUR salt that mergeGeometry/interleaveTextured
          // baked into the HIGH 8 bits of the entityId lane (low 24 = picking id,
          // masked off by encodeId24). Crucially the salt comes from the mesh's
          // OWN colour, NOT the per-draw baseColor uniform — so every redraw of
          // the same geometry with a different draw colour (the selection
          // highlight's greater-equal pass) computes the SAME nudge as its
          // batch. The step size per projection is in depth-nudge.wgsl.ts.
          let zHash = flatNudgeHash(input.entityId);
          output.geometricDepth = output.position.z / output.position.w;
          output.position.z = nudgedClipZ(output.position, zHash, uniforms.viewProj);
          output.worldPos = worldPos.xyz;
          output.normal = normalize((uniforms.model * vec4<f32>(input.normal, 0.0)).xyz);
          output.entityId = input.entityId;
          output.sectionEntityId = sectionEntityFromLane(uniforms.overrideParams.x, input.entityId);
          output.color = uniforms.baseColor;
          output.instSelected = 0u;  // flat path selects via uniforms.flags.x
          output.eyePos = eyePos;
          if (instanceIndex == ${LOD1_FIRST_INSTANCE}u) { output.leadNormal = vec4<f32>(0.0, 0.0, 0.0, 2.0); }
          return output;
        }

        // Instanced vertex entry — one template's geometry drawn once per
        // occurrence. The per-instance mat4 already folds SWAP * rel_k * T(origin)
        // (composed CPU-side, see instanced-render.ts), so it maps the template's
        // LOCAL vertex straight to WebGL Y-up world space — no uniforms.model.
        // entityId + colour come per-occurrence from the instance buffer.
        // Normals take the inverse transpose, up to a positive factor: an alignment
        // can scale plan and height differently (instance-normal-matrix.ts, #14909).
        @vertex
        fn vs_instanced(input: VertexInput, inst: InstanceInput) -> VertexOutput {
          var output: VertexOutput;
          let instMat = mat4x4<f32>(inst.m0, inst.m1, inst.m2, inst.m3);
          let worldPos = instMat * vec4<f32>(input.position, 1.0);
          let linearLocal = (instMat * vec4<f32>(input.position, 0.0)).xyz;
          let eyePos = rteInstancePosition(linearLocal, inst.anchorHigh.xyz, inst.anchorLow.xyz).xyz;
          output.position = uniforms.rteViewProj * vec4<f32>(eyePos, 1.0);
          // Same per-entity depth nudge as vs_main. No colour salt here: the
          // instanced path never redraws an occurrence with a second draw
          // colour, so the raw picking id is enough to separate coplanar entities.
          let zHash = instanceNudgeHash(inst.instEntityId);
          output.geometricDepth = output.position.z / output.position.w;
          output.position.z = nudgedClipZ(output.position, zHash, uniforms.viewProj);
          output.worldPos = worldPos.xyz;
          let normalX = cross(inst.m1.xyz, inst.m2.xyz);
          let normalMat = mat3x3<f32>(normalX, cross(inst.m2.xyz, inst.m0.xyz), cross(inst.m0.xyz, inst.m1.xyz));
          output.normal = normalize(select(1.0, -1.0, dot(inst.m0.xyz, normalX) < 0.0) * (normalMat * input.normal));
          output.entityId = inst.instEntityId;
          output.sectionEntityId = inst.instEntityId;
          output.color = inst.instColor;
          output.instSelected = inst.instSelected;
          output.eyePos = eyePos;
          return output;
        }`;
