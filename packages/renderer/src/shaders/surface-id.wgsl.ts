/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The object-id attachment's texel (rgba8unorm): the 24-bit entity id in rgb,
 * and in alpha the surface's roughness (HDR only, 1 otherwise) or the mark of
 * a smooth surface.
 *
 * A mesh with `smoothNormals` is one piece of a continuous surface, such as a
 * tile of a terrain. Its tiles are entities of their own (picking, selection),
 * but the cut between two of them is not an edge of anything, so the edge pass
 * (`edges.wgsl.ts`) must not draw the id change there. The mark tells it.
 */

/** Alpha level (of 255) that marks a smooth surface; a roughness never takes it. */
const SMOOTH_SURFACE_LEVEL = 254;

/** Reflections stop at this roughness (`raster-reflections.ts`), so the mark, 0.996, reads as matte. */
const MATTE_ROUGHNESS = 0.55;

/** Main pass: the alpha to write next to the entity id. */
export const surfaceIdWriteWgsl = `
        fn surfaceIdAlpha(roughness: f32, smoothSurface: bool) -> f32 {
          // A polished smooth surface keeps its roughness: reflections need it.
          if (smoothSurface && roughness >= ${MATTE_ROUGHNESS}) { return ${SMOOTH_SURFACE_LEVEL}.0 / 255.0; }
          if (round(roughness * 255.0) == ${SMOOTH_SURFACE_LEVEL}.0) { return 1.0; }
          return roughness;
        }
`;

/** Edge pass: whether two id texels are two entities with an edge between them. */
export const surfaceIdReadWgsl = `
        fn decodeId24(encoded: vec4<f32>) -> u32 {
          let r = u32(round(encoded.r * 255.0)) & 255u;
          let g = u32(round(encoded.g * 255.0)) & 255u;
          let b = u32(round(encoded.b * 255.0)) & 255u;
          return (r << 16u) | (g << 8u) | b;
        }

        fn isSmoothSurface(encoded: vec4<f32>) -> bool {
          return round(encoded.a * 255.0) == ${SMOOTH_SURFACE_LEVEL}.0;
        }

        // Id 0 is no entity (sky, overlays). Two smooth surfaces are tiles of
        // one: the id change is no edge there. The depth and crease tests still
        // apply, as they do inside a tile: a step under about 1% of the view
        // distance between parallel faces gets no line in either place.
        fn entitiesDiffer(a: vec4<f32>, b: vec4<f32>) -> bool {
          let idA = decodeId24(a);
          let idB = decodeId24(b);
          return idA != idB && idA != 0u && idB != 0u && !(isSmoothSurface(a) && isSmoothSurface(b));
        }
`;
