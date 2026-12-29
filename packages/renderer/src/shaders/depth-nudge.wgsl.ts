/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The two reverse-Z depth offsets that order coincident surfaces, and the one
 * place that sizes them per projection.
 *
 * Mesh nudge (`depthNudgeWgsl`). Every vertex entry of the main shader
 * (`vs_main`, `vs_main_quantized`, `vs_instanced`), and so every pass that
 * reuses them (the selection highlight, the `'equal'` overlay, the selection
 * mask), moves a fragment toward the camera by a deterministic per-entity hash
 * (0-255, from the entity lane: see `main.wgsl.ts`), so coplanar faces of
 * different entities resolve the same way every frame. A pass that drew the
 * same mesh with a different nudge would no longer match the depth its batch
 * wrote.
 *
 * Overlay lift (`overlayDepthLiftWgsl`). Annotation lines and text that lie
 * on a model face (#812) are raised above it by a constant NDC offset. It has
 * to beat the largest mesh nudge, or a label disappears under any surface
 * whose hash happens to be high.
 *
 * The two projections map distance to depth differently:
 *
 * - Perspective (reverse-Z, infinite far): clip z is the constant `near` and
 *   NDC depth is `near / d`. Scaling clip z by `1 + k` divides the distance by
 *   `1 + k`, so the nudge is relative to the fragment's distance. Scaling is
 *   exact under interpolation, so the depth stays fixed-function: per MSAA
 *   sample, with early depth rejection.
 *
 *   Ranking all 256 hashes one `1e-6` apart moved the highest hash
 *   `2.55e-4 * d` toward the camera: 25 mm at 100 m, enough to draw a wall
 *   over facade panels a centimetre in front of it (#7955). The hash is now
 *   ranked into `PERSPECTIVE_DEPTH_NUDGE_LEVELS` levels instead, so no surface
 *   moves more than `PERSPECTIVE_MAX_DEPTH_NUDGE_RELATIVE * d`: 1.6 mm at
 *   100 m, 2.3 mm at 150 m. Depth is float, so the noise between two
 *   triangulations of one plane is relative too (about 2e-7 on NVIDIA up to 70
 *   degrees), and a level of `PERSPECTIVE_DEPTH_NUDGE_PER_LEVEL`, half the old
 *   step, ranks coplanar faces at any distance. Two entities on the same level
 *   (1 coplanar pair in 32) are left to draw order and depth noise, as two with
 *   the same hash were before. 16 levels of the old step move surfaces as far
 *   and tie twice as often.
 *
 *   Bounding the shift per fragment instead (`frag_depth`) wrote one depth per
 *   pixel and aliased MSAA creases, or, per sample, shaded every sample: 1.5x
 *   to 7x main-pass cost. A bound in the vertex stage is not exact under
 *   interpolation; levels are.
 * - Orthographic: NDC depth is linear over the scene's bounding range
 *   (`computeOrthoNearFar`). Scaling clip z would shift a fragment by
 *   `k * z * range`: on a 1.5 km range about 20 cm mid-scene and nearly 40 cm
 *   near the camera, enough to draw a rod in front of the beam it runs through
 *   (#6729). So the orthographic nudge is a physical bound instead: no surface
 *   moves more than `ORTHOGRAPHIC_MAX_DEPTH_NUDGE_METRES` toward the camera.
 *
 *   The hash is ranked into levels one `ORTHOGRAPHIC_DEPTH_NUDGE_PER_LEVEL`
 *   apart. A level has to exceed the depth noise between two triangulations of
 *   one plane, or coplanar faces still z-fight, and that noise grows with how
 *   obliquely the face is seen. On the tested SwiftShader backend, steep views
 *   of overlapping coplanar plates z-fought at one to three 24-bit units per
 *   level; eight units, about what the old nudge gave mid-scene, keeps oblique
 *   and grazing views of ordinary sites as good as before. Within the metre
 *   bound that leaves `bound / (range * level)` levels: all 256 up to about a
 *   205 m depth range, about 52 at 1 km. Past that, coplanar entities a level
 *   or two apart can swap at grazing angles, and two on one level are left to
 *   draw order. That is the price of keeping hidden surfaces hidden: the old
 *   nudge ranked them only because it moved every surface by decimetres.
 *
 *   The range comes from the view-projection itself: its z row is the view's
 *   unit backward axis scaled by `1 / (far - near)`. Every draw of one frame
 *   sees the same matrix, so they all rank alike. The range is the bounding
 *   sphere's, so it does not change as the camera orbits.
 *
 *   The nudge, and the orthographic overlay lift, only move a vertex that is
 *   strictly inside the depth range, and never past the near plane. A vertex beyond either plane, or exactly on the
 *   far plane (which the reverse-Z clear to 0 and `'greater'` never write), is
 *   left where it is, so nothing changes which side of a clip plane it is on.
 */

/** Orthographic: NDC depth between adjacent hash levels, eight units of a 24-bit depth buffer. */
export const ORTHOGRAPHIC_DEPTH_NUDGE_PER_LEVEL = 8 * 2 ** -24;

/**
 * Orthographic: the furthest an unpainted surface moves toward the camera, in
 * metres. A painted one (`PAINTED_DEPTH_NUDGE_BIT`) may move up to a quarter
 * further: its levels sit above these, so it wins a tie with any of them.
 */
export const ORTHOGRAPHIC_MAX_DEPTH_NUDGE_METRES = 0.025;

/** Largest mesh hash (`zHash` is masked to 8 bits). */
export const MAX_DEPTH_NUDGE_HASH = 255;

/** Perspective: relative distance shift per hash level. */
export const PERSPECTIVE_DEPTH_NUDGE_PER_LEVEL = 5e-7;

/** Perspective: the 8-bit hash keeps its top bits, `256 >> shift` levels. */
export const PERSPECTIVE_DEPTH_NUDGE_LEVEL_SHIFT = 3;

/** Perspective: number of nudge levels. */
export const PERSPECTIVE_DEPTH_NUDGE_LEVELS = (MAX_DEPTH_NUDGE_HASH + 1) >> PERSPECTIVE_DEPTH_NUDGE_LEVEL_SHIFT;

/** Perspective: the furthest any surface moves toward the camera, relative to its distance. */
export const PERSPECTIVE_MAX_DEPTH_NUDGE_RELATIVE = (PERSPECTIVE_DEPTH_NUDGE_LEVELS - 1) * PERSPECTIVE_DEPTH_NUDGE_PER_LEVEL;

/** Perspective: NDC lift for annotation lines and text; also the orthographic minimum. */
export const PERSPECTIVE_OVERLAY_DEPTH_LIFT = 5e-5;

/**
 * Painted (colour-overridden) surfaces rank above every other level (#11405).
 * Two coincident copies of one element on the same level, such as a
 * federated revision of a model, are otherwise left to draw order, so a
 * colour override showed or hid depending on the camera. The vertex stage
 * sets `PAINTED_DEPTH_NUDGE_BIT` in the hash for an entity in the colour
 * table: its level becomes `levels + (hash * paintedLevels >> 8)`, every
 * unpainted level below it. Painted surfaces keep a coarser hash among
 * themselves (`PERSPECTIVE_PAINTED_DEPTH_NUDGE_LEVELS`, a quarter of the
 * orthographic levels) so coplanar painted entities still rank. They move
 * at most `PERSPECTIVE_MAX_PAINTED_DEPTH_NUDGE_RELATIVE` (1.95 mm at 100 m)
 * and orthographically 1.25 times the metre bound: `(levels - 1) >> 2` painted
 * levels above the `levels - 1 <= bound / level` unpainted steps. With fewer
 * than five levels (depth ranges beyond about 4 km) the one painted level a
 * tie needs can exceed that by up to one level. Unpainted surfaces do not
 * move at all differently, so a scene without overrides is unchanged.
 */
export const PAINTED_DEPTH_NUDGE_BIT = 256;

/** Orthographic: levels painted surfaces rank on, above the `levels` unpainted ones (WGSL `orthographicPaintedLevels`). */
export function orthographicPaintedLevels(levels: number): number {
  return Math.max((levels - 1) >> 2, 1);
}

/** Orthographic: levels the overlay lift clears, painted levels included (WGSL `overlayLiftedClipZ`; CPU picking). */
export function orthographicOverlayLiftLevels(levels: number): number {
  return levels + orthographicPaintedLevels(levels) + 1;
}

/** Perspective: levels painted surfaces rank on, above `PERSPECTIVE_DEPTH_NUDGE_LEVELS`. */
export const PERSPECTIVE_PAINTED_DEPTH_NUDGE_LEVELS = PERSPECTIVE_DEPTH_NUDGE_LEVELS >> 2;

/** Perspective: the furthest a painted surface moves toward the camera, relative to its distance. */
export const PERSPECTIVE_MAX_PAINTED_DEPTH_NUDGE_RELATIVE =
  (PERSPECTIVE_DEPTH_NUDGE_LEVELS + PERSPECTIVE_PAINTED_DEPTH_NUDGE_LEVELS - 1) * PERSPECTIVE_DEPTH_NUDGE_PER_LEVEL;

/**
 * Perspective: lift of the roads on a terrain, relative to their distance: 10 cm at 1 km. The NDC
 * lift above is worth `PERSPECTIVE_OVERLAY_DEPTH_LIFT * d / near` of the distance `d`, and `near`
 * follows the distance to the camera's target (`camera-matrices.ts`): about 5 % at the target and
 * more beyond it. That is little for a drawing on a floor, but 30 m at 600 m, and roads showed
 * through the buildings of a city. This one only clears the furthest a surface is nudged.
 */
export const PERSPECTIVE_GROUND_DEPTH_LIFT_RELATIVE = 1e-4;

/** Keep explanations above, outside the shipped WGSL literals (#7918). */
const projectionWgsl = `
        const ORTHOGRAPHIC_DEPTH_NUDGE_PER_LEVEL: f32 = ${ORTHOGRAPHIC_DEPTH_NUDGE_PER_LEVEL};
        const ORTHOGRAPHIC_MAX_DEPTH_NUDGE_METRES: f32 = ${ORTHOGRAPHIC_MAX_DEPTH_NUDGE_METRES};
        const MAX_DEPTH_NUDGE_HASH: f32 = ${MAX_DEPTH_NUDGE_HASH}.0;

        fn isOrthographicProjection(viewProj: mat4x4<f32>) -> bool {
          return viewProj[0][3] == 0.0 && viewProj[1][3] == 0.0 && viewProj[2][3] == 0.0 && viewProj[3][3] == 1.0;
        }

        fn orthographicNudgeLevels(viewProj: mat4x4<f32>) -> u32 {
          let depthRange = 1.0 / length(vec3<f32>(viewProj[0][2], viewProj[1][2], viewProj[2][2]));
          let steps = ORTHOGRAPHIC_MAX_DEPTH_NUDGE_METRES / (depthRange * ORTHOGRAPHIC_DEPTH_NUDGE_PER_LEVEL);
          return u32(clamp(floor(steps), 0.0, MAX_DEPTH_NUDGE_HASH)) + 1u;
        }

        // Levels above the unpainted ones for painted surfaces: a quarter of the unpainted steps, at least one.
        fn orthographicPaintedLevels(levels: u32) -> u32 {
          return max((levels - 1u) >> 2u, 1u);
        }

        fn orthographicOffsetInsideDepthRange(clip: vec4<f32>, ndcOffset: f32) -> f32 {
          if (!(clip.z > 0.0 && clip.z < clip.w)) { return clip.z; }
          return min(clip.z + ndcOffset * clip.w, clip.w);
        }
`;

export const depthNudgeWgsl = `
        ${projectionWgsl}
        const PERSPECTIVE_DEPTH_NUDGE_PER_LEVEL: f32 = ${PERSPECTIVE_DEPTH_NUDGE_PER_LEVEL};
        const PERSPECTIVE_DEPTH_NUDGE_LEVEL_SHIFT: u32 = ${PERSPECTIVE_DEPTH_NUDGE_LEVEL_SHIFT}u;
        const PERSPECTIVE_DEPTH_NUDGE_LEVELS: u32 = ${PERSPECTIVE_DEPTH_NUDGE_LEVELS}u;
        const PERSPECTIVE_PAINTED_DEPTH_NUDGE_LEVELS: u32 = ${PERSPECTIVE_PAINTED_DEPTH_NUDGE_LEVELS}u;

        // zHash: the 8-bit entity hash, plus PAINTED_DEPTH_NUDGE_BIT for a colour-overridden entity.
        fn nudgedClipZ(clip: vec4<f32>, zHash: u32, viewProj: mat4x4<f32>) -> f32 {
          let hash = zHash & 255u;
          let painted = (zHash & PAINTED_DEPTH_NUDGE_BIT) != 0u;
          if (isOrthographicProjection(viewProj)) {
            let levels = orthographicNudgeLevels(viewProj);
            let level = select((hash * levels) >> 8u, levels + ((hash * orthographicPaintedLevels(levels)) >> 8u), painted);
            return orthographicOffsetInsideDepthRange(clip, f32(level) * ORTHOGRAPHIC_DEPTH_NUDGE_PER_LEVEL);
          }
          let level = select(hash >> PERSPECTIVE_DEPTH_NUDGE_LEVEL_SHIFT,
            PERSPECTIVE_DEPTH_NUDGE_LEVELS + ((hash * PERSPECTIVE_PAINTED_DEPTH_NUDGE_LEVELS) >> 8u), painted);
          return clip.z * (1.0 + f32(level) * PERSPECTIVE_DEPTH_NUDGE_PER_LEVEL);
        }
`;

export const overlayDepthLiftWgsl = `
        ${projectionWgsl}
        const PERSPECTIVE_OVERLAY_DEPTH_LIFT: f32 = ${PERSPECTIVE_OVERLAY_DEPTH_LIFT};

        fn overlayLiftedClipZ(clip: vec4<f32>, viewProj: mat4x4<f32>) -> f32 {
          if (isOrthographicProjection(viewProj)) {
            let levels = orthographicNudgeLevels(viewProj);
            let levelsLift = f32(levels + orthographicPaintedLevels(levels) + 1u) * ORTHOGRAPHIC_DEPTH_NUDGE_PER_LEVEL;
            return orthographicOffsetInsideDepthRange(clip, max(PERSPECTIVE_OVERLAY_DEPTH_LIFT, levelsLift));
          }
          return clip.z + PERSPECTIVE_OVERLAY_DEPTH_LIFT * clip.w;
        }
`;

export const groundDepthLiftWgsl = `
        ${projectionWgsl}
        fn groundLiftedClipZ(clip: vec4<f32>, viewProj: mat4x4<f32>) -> f32 {
          if (isOrthographicProjection(viewProj)) {
            let levels = orthographicNudgeLevels(viewProj);
            return orthographicOffsetInsideDepthRange(clip,
              f32(levels + orthographicPaintedLevels(levels) + 1u) * ORTHOGRAPHIC_DEPTH_NUDGE_PER_LEVEL);
          }
          return clip.z * (1.0 + ${PERSPECTIVE_GROUND_DEPTH_LIFT_RELATIVE});
        }
`;
