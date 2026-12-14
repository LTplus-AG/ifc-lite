/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * CPU-side text layout, instance buffer packing, and camera uniform packing
 * for {@link SymbolicTextPipeline}.
 */

import type { AnnotationPickGlyph } from './annotation-picking.js';
import { haloGlyphQuad, type SymbolicTextAtlas } from './symbolic-text-atlas.js';
import type { WorldPoint } from './relative-to-eye.js';
import { parseBoxAlignment } from './symbolic-overlay-geometry.js';

export const TEXT_INSTANCE_FLOATS = 3 + 3 + 3 + 4 + 4 + 3 + 1 + 1 + 4 + 1;
export const TEXT_INSTANCE_STRIDE_BYTES = TEXT_INSTANCE_FLOATS * 4;
// Static glyph fields: origin, axes, UV/color, label anchor, cap height,
// billboard, glyph offset/size and target override (108 B/glyph). A separate
// dynamic RTE delta stream updates only 32 B/glyph per camera frame; low.w marks anchor-local legacy origins.
// Uniform: global viewProj (64 B) + RTE viewProj (64 B) + viewport/target
// (16 B) + camera basis (32 B) + f64 camera split (32 B) = 208 B. Keeping
// both projections is deliberate: a mixed legacy/anchored upload must keep
// legacy world-f32 labels on the original matrix while anchored labels use the
// eye-relative matrix selected by their instance record.
export const TEXT_UNIFORM_BYTES = 208;
// Default target glyph cap height in physical pixels. Roughly matches a
// 13–14px body font at 1× DPR — readable at any zoom without dominating
// the model. Authored IFC text height is ignored in screen space, but the
// authored cap height still feeds the scale ratio so glyph metrics keep
// their relative proportions.
export const DEFAULT_TEXT_TARGET_PX = 14;

export interface SymbolicTextInput {
  /** Scene owner id for annotation picking; omitted reference layers remain unpickable. */
  ownerId?: number;
  worldPos: [number, number, number];
  /**
   * Opt-in canonical f64 label anchor. When supplied, `worldPos` is a small
   * local offset from this origin; legacy callers omit it and retain their
   * world-f32 projection path without a fabricated precision claim.
   */
  origin?: [number, number, number];
  /** Baseline direction (X axis in 3D world space). */
  dirX: number;
  dirZ: number;
  /** Glyph height in world units. */
  height: number;
  content: string;
  /** IFC BoxAlignment ("bottom-left", "center", "top-right", …). */
  alignment: string;
  color?: [number, number, number, number];
  /**
   * When true, the shader rebuilds the glyph quad in screen-aligned
   * (cameraRight, cameraUp) basis so the text always faces the camera.
   * Used for IfcGridAxis bubble tags — they must stay readable in
   * top-down/ground views where the authored world-Y up axis collapses.
   * Defaults to false (authored, in-plane text).
   */
  billboard?: boolean;
  /**
   * Per-instance target cap height in screen pixels. 0 / undefined falls
   * back to the renderer's global default (~14 px). Grid bubble fills +
   * outlines emit at ~32 px so the bubble stays proportional to the
   * inscribed tag at every zoom level — without this override they'd
   * collapse to the same screen size as the tag and the bubble would
   * disappear behind the character.
   */
  targetPx?: number;
  /** Does this label DEFINE the model's extent? Default true; see `uploadTexts` (#3359). */
  definesExtent?: boolean;
  /**
   * Hide this label while the section plane, an extra cutting plane or the clip box removes its
   * anchor, as the model is clipped (#8767). The label goes whole with its anchor; it is never cut
   * through. Default false.
   */
  sectionClipped?: boolean;
}

export interface PackedSymbolicTextInstances {
  data: Float32Array;
  instanceCount: number;
  pickGlyphs: AnnotationPickGlyph[];
  instanceAnchors: Array<WorldPoint | null>;
  instanceClipAnchors: Array<WorldPoint | null>;
  hasClippedGlyphs: boolean;
}

interface GlyphLayoutRecord {
  origin: [number, number, number];
  rightAxis: [number, number, number];
  upAxis: [number, number, number];
  uvBounds: [number, number, number, number];
  color: [number, number, number, number];
  anchor: [number, number, number];
  capHeight: number;
  billboard: number;
  // (offsetX, offsetY, width, height) in world units — only consumed by
  // the shader on the billboard branch. World units = atlas px × wScale.
  glyphOffsetSize: [number, number, number, number];
  // 0 → use renderer global default; otherwise override (in screen px).
  targetPxOverride: number;
  rteAnchor: WorldPoint | null;
  clipAnchor: WorldPoint | null;
}

/**
 * Lay out text labels into glyph quads and pack static instance records plus
 * picking and RTE/clip anchor metadata.
 */
export function packSymbolicTextInstances(
  texts: readonly SymbolicTextInput[],
  atlas: SymbolicTextAtlas,
): PackedSymbolicTextInstances {
  const layouts: GlyphLayoutRecord[] = [];
  const pickGlyphs: AnnotationPickGlyph[] = [];

  for (const text of texts) {
    const layout = atlas.layoutString(text.content);
    if (layout.glyphs.length === 0) continue;

    const tint: [number, number, number, number] =
      text.color ?? [0.05, 0.05, 0.05, 1.0];

    const heightWorld = text.height;
    const heightAtlas = atlas.glyphPx;
    const dirLen = Math.hypot(text.dirX, text.dirZ) || 1;
    const ux = text.dirX / dirLen;
    const uz = text.dirZ / dirLen;

    // Alignment offsets in atlas pixels along the baseline + vertical axes.
    const align = parseBoxAlignment(text.alignment);
    const baselineOffset = align.vertical * atlas.glyphPx;
    const horizontalOffset = align.horizontal * layout.totalAdvancePx;

    const isCenterH = align.horizontal === -0.5;
    const isCenterV = align.vertical === -0.5;

    let visualWidthPx = layout.totalAdvancePx;
    if (isCenterH && layout.glyphs.length > 0) {
      const first = layout.glyphs[0];
      const last = layout.glyphs[layout.glyphs.length - 1];
      const left = first.xOffsetPx;
      const right = last.xOffsetPx + last.glyph.widthPx;
      visualWidthPx = right - left;
    }

    for (const entry of layout.glyphs) {
      const glyph = entry.glyph;
      // Glyph quad's bottom-left in atlas pixels relative to the text anchor.
      const px0 = isCenterH
        ? entry.xOffsetPx - visualWidthPx * 0.5
        : entry.xOffsetPx + horizontalOffset;
      const pyBottom = isCenterV
        ? -glyph.heightPx * 0.5
        : -baselineOffset - (glyph.heightPx - glyph.baselinePx);
      // Quad widened by the halo margin on every side (#5388).
      const { qx0, qyBottom, widthAtlas, heightGlyphAtlas, uvBounds } = haloGlyphQuad(glyph, px0, pyBottom, atlas.atlasSize);

      // Convert atlas-pixel local coords to world-space offsets:
      //   right axis in world = (ux, 0, uz) * (widthAtlas * heightWorld / heightAtlas)
      //   up axis    in world = (0, 1, 0)   * (heightGlyphAtlas * heightWorld / heightAtlas)
      const wScale = heightWorld / heightAtlas;
      const widthWorld = widthAtlas * wScale;
      const heightGlyphWorld = heightGlyphAtlas * wScale;

      // Bottom-left origin of the glyph quad in world space.
      const origin = text.origin;
      const anchored = origin !== undefined;
      const ax = anchored ? origin[0] + text.worldPos[0] : text.worldPos[0];
      const ay = anchored ? origin[1] + text.worldPos[1] : text.worldPos[1];
      const az = anchored ? origin[2] + text.worldPos[2] : text.worldPos[2];
      const ox = anchored ? ux * qx0 * wScale : ax + ux * qx0 * wScale;
      const oy = anchored ? qyBottom * wScale : ay + qyBottom * wScale;
      const oz = anchored ? uz * qx0 * wScale : az + uz * qx0 * wScale;
      if (text.ownerId && tint[3] > 0 && text.content.trim()) {
        pickGlyphs.push({
          ownerId: text.ownerId,
          anchor: [ax, ay, az],
          right: [ux, 0, uz],
          offsetSize: [qx0 * wScale, qyBottom * wScale, widthWorld, heightGlyphWorld],
          capHeight: heightWorld,
          targetPx: text.targetPx && text.targetPx > 0 ? text.targetPx : DEFAULT_TEXT_TARGET_PX,
          anchored,
          billboard: text.billboard === true,
          sectionClipped: text.sectionClipped === true,
        });
      }
      layouts.push({
        origin: [ox, oy, oz],
        rightAxis: [ux * widthWorld, 0, uz * widthWorld],
        upAxis: [0, heightGlyphWorld, 0],
        uvBounds,
        color: tint,
        // Shared per-label anchor (text.worldPos) lets the shader compute
        // one screen-space scale and apply it uniformly across all glyphs.
        // Retain a world-f32 anchor for the legacy projection. The dynamic
        // RTE draw rewrites the final two lanes from rteAnchor below.
        anchor: [ax, ay, az],
        capHeight: heightWorld,
        billboard: text.billboard ? 1.0 : 0.0,
        // Per-glyph offset + size in world units. The shader uses these
        // (via cameraRight/cameraUp) when billboard=1 so the glyph quad
        // tracks the screen instead of the floor plane.
        glyphOffsetSize: [
          qx0 * wScale,         // offsetX from anchor along baseline
          qyBottom * wScale,    // offsetY (ascender / descender / baseline)
          widthAtlas * wScale,  // glyph width
          heightGlyphAtlas * wScale, // glyph height
        ],
        targetPxOverride: text.targetPx ?? 0,
        rteAnchor: anchored ? [ax, ay, az] : null,
        clipAnchor: text.sectionClipped === true ? [ax, ay, az] : null,
      });
    }
  }

  if (layouts.length === 0) {
    return {
      data: new Float32Array(0),
      instanceCount: 0,
      pickGlyphs: [],
      instanceAnchors: [],
      instanceClipAnchors: [],
      hasClippedGlyphs: false,
    };
  }

  const stride = TEXT_INSTANCE_FLOATS;
  const data = new Float32Array(layouts.length * stride);
  const instanceAnchors: Array<WorldPoint | null> = [];
  const instanceClipAnchors: Array<WorldPoint | null> = [];
  let hasClippedGlyphs = false;
  let off = 0;

  for (const l of layouts) {
    data[off + 0]  = l.origin[0];    data[off + 1]  = l.origin[1];    data[off + 2]  = l.origin[2];
    data[off + 3]  = l.rightAxis[0]; data[off + 4]  = l.rightAxis[1]; data[off + 5]  = l.rightAxis[2];
    data[off + 6]  = l.upAxis[0];    data[off + 7]  = l.upAxis[1];    data[off + 8]  = l.upAxis[2];
    data[off + 9]  = l.uvBounds[0];  data[off + 10] = l.uvBounds[1];
    data[off + 11] = l.uvBounds[2];  data[off + 12] = l.uvBounds[3];
    data[off + 13] = l.color[0];     data[off + 14] = l.color[1];
    data[off + 15] = l.color[2];     data[off + 16] = l.color[3];
    data[off + 17] = l.anchor[0];    data[off + 18] = l.anchor[1];    data[off + 19] = l.anchor[2];
    data[off + 20] = l.capHeight;
    data[off + 21] = l.billboard;
    data[off + 22] = l.glyphOffsetSize[0]; data[off + 23] = l.glyphOffsetSize[1];
    data[off + 24] = l.glyphOffsetSize[2]; data[off + 25] = l.glyphOffsetSize[3];
    data[off + 26] = l.targetPxOverride;
    instanceAnchors.push(l.rteAnchor);
    instanceClipAnchors.push(l.clipAnchor);
    if (l.clipAnchor) hasClippedGlyphs = true;
    off += stride;
  }

  return {
    data,
    instanceCount: layouts.length,
    pickGlyphs,
    instanceAnchors,
    instanceClipAnchors,
    hasClippedGlyphs,
  };
}

/**
 * Pack the 208-byte per-frame uniform buffer consumed by the symbolic text shader.
 */
export function packSymbolicTextUniform(
  viewProj: Float32Array,
  viewportPxWidth: number,
  viewportPxHeight: number,
  cameraRight: readonly [number, number, number],
  cameraUp: readonly [number, number, number],
  targetGlyphPx: number,
  rteViewProj?: Float32Array,
  rteCamera?: readonly [number, number, number],
): Float32Array {
  // Pack the uniform:
  //   [0..15]  legacy world-f32 viewProj
  //   [16..31] anchored RTE viewProj
  //   [32..35] (viewportW, viewportH, targetPx, pad)
  //   [36..39] cameraRight.xyz + pad
  //   [40..43] cameraUp.xyz + pad
  //   [44..47] camera high.xyz + pad
  //   [48..51] camera low.xyz + pad
  const uniformData = new Float32Array(TEXT_UNIFORM_BYTES / 4);
  uniformData.set(viewProj, 0);
  uniformData.set(rteViewProj ?? viewProj, 16);
  uniformData[32] = viewportPxWidth;
  uniformData[33] = viewportPxHeight;
  uniformData[34] = targetGlyphPx;
  uniformData[35] = 0;
  uniformData[36] = cameraRight[0];
  uniformData[37] = cameraRight[1];
  uniformData[38] = cameraRight[2];
  uniformData[39] = 0;
  uniformData[40] = cameraUp[0];
  uniformData[41] = cameraUp[1];
  uniformData[42] = cameraUp[2];
  uniformData[43] = 0;
  if (rteCamera) {
    for (let axis = 0; axis < 3; axis++) {
      const high = Math.fround(rteCamera[axis]);
      uniformData[44 + axis] = high;
      uniformData[48 + axis] = Math.fround(rteCamera[axis] - high);
    }
  }
  return uniformData;
}
