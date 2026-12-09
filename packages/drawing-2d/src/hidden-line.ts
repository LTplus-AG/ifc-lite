/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Hidden Line Classifier - Determine visibility of lines via depth testing
 *
 * Uses software rasterization (hidden-line-raster.ts) to build a min-depth
 * buffer of the KEPT half of the section, then classifies each line segment
 * as visible, hidden, or partially visible.
 *
 * # Depth convention (issue #2639, see projection-bands.ts)
 * Both the buffer and `DrawingLine.depth` / `depthEnd` carry the VIEW DEPTH
 * `-d` (the negated flip-adjusted signed depth): 0 at the cut plane,
 * increasing into the kept half, smaller means nearer the viewer. A line
 * sample is visible where `lineDepth <= bufferDepth + depthBias`.
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { Point2D, DrawingLine, Bounds2D, VisibilityState, SectionPlaneConfig } from './types.js';
import { point2DLerp, point2DDistance, EPSILON } from './math.js';
import { buildDepthRaster, createDepthRaster, ownerKey, rasterizeOccluders, type DepthRaster } from './hidden-line-raster.js';

export interface VisibilitySegment {
  start: Point2D;
  end: Point2D;
  visible: boolean;
  /**
   * Affine parameters of `start`/`end` along the parent line (0..1), the
   * same parameterisation the classifier sampled visibility with. Callers
   * carrying per-endpoint metadata (view depth) over onto split segments
   * must lerp with these so the metadata and the visibility decision
   * cannot disagree.
   */
  tStart: number;
  tEnd: number;
}

export interface VisibilityResult {
  line: DrawingLine;
  segments: VisibilitySegment[];
  overallVisibility: VisibilityState;
}

export interface HiddenLineOptions {
  /**
   * Minimum depth-buffer pixels on the longest axis. Also acts as the
   * longest-axis floor, so a caller-supplied `resolution` overrides
   * `maxPixels` when `resolution` itself exceeds the added-pixel cap.
   */
  resolution: number;
  /**
   * Optional opt-in bound on depth-buffer pixel size, in model units (metres
   * for ifc-lite meshes). Defaults to `0` (disabled) so the default 1024 px
   * performance bar is retained. When positive, a drawing longer than
   * `resolution * maxPixelSize` gets more pixels than `resolution`, up to
   * `maxPixels` (e.g. `0.03` for 30 mm).
   */
  maxPixelSize?: number;
  /**
   * Cap on depth-buffer pixels (width x height) that `maxPixelSize` may add.
   * `0` disables the cap. Never reduces the longest axis below `resolution`.
   */
  maxPixels?: number;
  /** Number of samples along each line for visibility testing */
  samplesPerLine: number;
  /** Depth bias to avoid z-fighting */
  depthBias: number;
}

const DEFAULT_OPTIONS: Required<HiddenLineOptions> = {
  resolution: 1024,
  // Opt-in (0 = disabled by default): retains the fixed 1024 px default
  // performance bar. Callers needing finer boundary fidelity on long drawings
  // pass `maxPixelSize` explicitly (e.g. 0.03 m / 30 mm, measured in #12711).
  maxPixelSize: 0,
  maxPixels: 2 * 1024 * 1024,
  samplesPerLine: 10,
  depthBias: 0.001,
};

/**
 * Halvings used to locate where a line's visibility flips between two
 * neighbouring samples. Bisection runs at least the minimum (2^-7 of a sample
 * spacing, enough to refine a sloped line's depth crossing inside one pixel),
 * then continues while the interval still spans more than one depth-raster
 * pixel, so a long line's split is not left where sample spacing put it. The
 * maximum is a termination cap for a degenerate raster.
 */
const MIN_TRANSITION_BISECTION_STEPS = 7;
const MAX_TRANSITION_BISECTION_STEPS = 32;

/**
 * View depth along a line as an affine function of the line parameter t
 * (0 = start, 1 = end). An absent `depthEnd` means constant depth - `??`,
 * never `||`: `depthEnd: 0` is a real value, an endpoint exactly ON the cut
 * plane. Single source for sampling (classifySingleLine) and for re-deriving
 * split-segment depths (applyVisibility), so the two cannot disagree.
 */
function lineDepthAt(line: DrawingLine): (t: number) => number {
  const depthStart = line.depth;
  const depthEnd = line.depthEnd ?? line.depth;
  return (t: number) => depthStart + (depthEnd - depthStart) * t;
}

export class HiddenLineClassifier {
  private options: Required<HiddenLineOptions>;

  /** Null after build when no occluder rasterized: everything is visible. */
  private raster: DepthRaster | null = null;
  private built = false;

  constructor(options: Partial<HiddenLineOptions> = {}) {
    this.options = {
      ...DEFAULT_OPTIONS,
      ...options,
      maxPixelSize: options.maxPixelSize ?? DEFAULT_OPTIONS.maxPixelSize,
      maxPixels: options.maxPixels ?? DEFAULT_OPTIONS.maxPixels,
    };
  }

  /**
   * Build the occluder depth buffer for the KEPT half of the section
   * (flip-adjusted depth in `[-occluderDepth, 0]`), storing view depths.
   *
   * Takes the FULL plane config (issue #2639): a custom (face-picked) plane
   * is honoured via the same `signedDepth` / `projectPointForPlane` helpers
   * the line producers use, so buffer and lines agree by construction. For
   * cardinal planes the projection is numerically identical to the old
   * axis/position/flipped path (same axis mapping, same `flipped ? -u : u`).
   *
   * @param meshes Source meshes (world = per-mesh origin + local positions)
   * @param plane Section plane (cardinal fields, plus optional customPlane)
   * @param occluderDepth How far into the kept half occluders rasterize
   * @param bounds Optional pre-computed 2D bounds
   */
  buildDepthBuffer(meshes: MeshData[], plane: SectionPlaneConfig, occluderDepth: number, bounds?: Bounds2D): void {
    this.raster = buildDepthRaster(meshes, plane, occluderDepth, this.options, this.options.depthBias, bounds);
    this.built = true;
  }

  /**
   * Start an empty occluder buffer over `bounds`, to be filled batch by batch
   * with {@link addOccluders} (a streamed drawing source). Same buffer as
   * {@link buildDepthBuffer} over the concatenated batches.
   */
  beginDepthBuffer(bounds: Bounds2D): void {
    this.raster = createDepthRaster(bounds, this.options);
    this.built = true;
  }

  /** Rasterize one batch of occluders into the buffer {@link beginDepthBuffer} started. */
  addOccluders(meshes: readonly MeshData[], plane: SectionPlaneConfig, occluderDepth: number): void {
    if (!this.built) throw new Error('Depth buffer not started. Call beginDepthBuffer first.');
    if (this.raster) rasterizeOccluders(this.raster, meshes, plane, occluderDepth, this.options.depthBias);
  }

  /** Classify lines as visible or hidden based on depth buffer. */
  classifyLines(lines: DrawingLine[]): VisibilityResult[] {
    if (!this.built) throw new Error('Depth buffer not built. Call buildDepthBuffer first.');
    return lines.map((line) => this.classifySingleLine(line));
  }

  /**
   * Update lines with visibility classification
   * Returns new array with visibility set
   */
  applyVisibility(lines: DrawingLine[]): DrawingLine[] {
    const results = this.classifyLines(lines);

    const output: DrawingLine[] = [];

    for (const result of results) {
      if (result.overallVisibility === 'visible') {
        output.push({ ...result.line, visibility: 'visible' });
      } else if (result.overallVisibility === 'hidden') {
        output.push({ ...result.line, visibility: 'hidden' });
      } else {
        // Partial visibility - split into segments, re-deriving each split
        // segment's depth/depthEnd AT ITS OWN ENDPOINTS via the same affine
        // parameterisation the classifier sampled with. Spreading the parent
        // line's original pair onto every split (the pre-fix behaviour)
        // attached depths describing the PARENT's endpoints to segments that
        // start or end elsewhere, and line-merger then faithfully propagated
        // those stale values into merged output (PR #2644 review).
        const depthAt = lineDepthAt(result.line);
        for (const seg of result.segments) {
          const depth = depthAt(seg.tStart);
          const depthEnd = depthAt(seg.tEnd);
          const split: DrawingLine = {
            ...result.line,
            line: { start: seg.start, end: seg.end },
            visibility: seg.visible ? 'visible' : 'hidden',
            depth,
          };
          if (depthEnd !== depth) {
            split.depthEnd = depthEnd;
          } else {
            // "Omitted means constant depth" - don't leak the parent's
            // depthEnd onto a constant-depth split.
            delete split.depthEnd;
          }
          output.push(split);
        }
      }
    }

    return output;
  }

  private classifySingleLine(line: DrawingLine): VisibilityResult {
    const { samplesPerLine, depthBias } = this.options;
    // A nearest-extent line is never hidden by its own element (#12711).
    const owner = line.nearestExtent ? ownerKey(line.modelIndex, line.entityId) : undefined;
    const lineLength = point2DDistance(line.line.start, line.line.end);

    // View depth varies along the line when the producer supplied a
    // per-endpoint `depthEnd` (e.g. a sloped edge); lerp it per sample.
    const depthAt = lineDepthAt(line);
    const pointAt = (t: number) => point2DLerp(line.line.start, line.line.end, t);

    // A degenerate line gets one sample interval (both endpoints).
    const numSamples = lineLength < EPSILON ? 1 : Math.max(2, samplesPerLine);
    const bisectionSteps = this.transitionBisectionSteps(line, numSamples);

    const segments: VisibilitySegment[] = [];
    let currentStart = line.line.start;
    let currentT = 0;
    let currentVisible = this.sampleVisibility(line.line.start, depthAt(0), depthBias, owner);
    let visibleCount = currentVisible ? 1 : 0;

    for (let i = 1; i <= numSamples; i++) {
      const t = i / numSamples;
      // The final sample is the EXACT endpoint: a lerp at t = 1 can
      // overshoot it by one ulp on sign-straddling coordinates (e.g.
      // -0.3 + (0.1 - -0.3) > 0.1) and land outside the raster bounds,
      // misreading a fully occluded endpoint as visible (PR #2644 review).
      const point =
        i === numSamples ? line.line.end : pointAt(t);
      const isVisible = this.sampleVisibility(point, depthAt(t), depthBias, owner);

      if (isVisible) visibleCount++;

      // Open a transition on any visibility change - INCLUDING one at the
      // final sample. The previous `i < numSamples` guard swallowed a flip
      // there, so `overallVisibility` (counted over ALL samples) could say
      // 'partial' while the emitted segments were one uniform run; now the
      // two derive from the same transitions and cannot disagree.
      if (isVisible !== currentVisible) {
        // Bisect between the two disagreeing samples so the split lands on
        // the occluder's edge, not half a sample spacing away from it.
        let lo = (i - 1) / numSamples;
        let hi = t;
        for (let step = 0; step < bisectionSteps; step++) {
          const mid = (lo + hi) / 2;
          const midVisible = this.sampleVisibility(pointAt(mid), depthAt(mid), depthBias, owner);
          if (midVisible === currentVisible) lo = mid;
          else hi = mid;
        }
        const transitionT = (lo + hi) / 2;
        const transitionPoint = pointAt(transitionT);

        segments.push({
          start: currentStart,
          end: transitionPoint,
          visible: currentVisible,
          tStart: currentT,
          tEnd: transitionT,
        });

        currentStart = transitionPoint;
        currentT = transitionT;
        currentVisible = isVisible;
      }
    }

    // Final segment
    segments.push({
      start: currentStart,
      end: line.line.end,
      visible: currentVisible,
      tStart: currentT,
      tEnd: 1,
    });

    // Determine overall visibility. With transitions opened on every flip
    // this is equivalent to deriving it from the segments: all samples
    // visible = one visible segment, none visible = one hidden segment,
    // anything else opened at least one transition.
    const overallVisibility: VisibilityState = visibleCount === numSamples + 1
      ? 'visible'
      : visibleCount === 0 ? 'hidden' : 'partial';

    return { line, segments, overallVisibility };
  }

  /**
   * Halvings needed to narrow one sample spacing of `line` to under one
   * depth-raster pixel, clamped to the min/max step counts. No raster (so no
   * transitions) or degenerate bounds fall back to the minimum or the cap.
   */
  private transitionBisectionSteps(line: DrawingLine, numSamples: number): number {
    const raster = this.raster;
    if (!raster) return MIN_TRANSITION_BISECTION_STEPS;
    const { bounds, width, height } = raster;
    const dx = Math.abs(line.line.end.x - line.line.start.x);
    const dy = Math.abs(line.line.end.y - line.line.start.y);
    const spacingPixels = Math.max(
      (dx / (bounds.max.x - bounds.min.x)) * (width - 1),
      (dy / (bounds.max.y - bounds.min.y)) * (height - 1),
    ) / numSamples;
    const steps = Math.ceil(Math.log2(spacingPixels));
    if (Number.isNaN(steps)) return MIN_TRANSITION_BISECTION_STEPS;
    return Math.min(MAX_TRANSITION_BISECTION_STEPS, Math.max(MIN_TRANSITION_BISECTION_STEPS, steps));
  }

  private sampleVisibility(
    point: Point2D,
    lineDepth: number,
    depthBias: number,
    owner: number | undefined,
  ): boolean {
    const raster = this.raster;
    // No raster means no occluder rasterized into the kept half: nothing can
    // hide the line (issue #2639 - the previous code indexed the buffer with
    // NaN here and classified everything hidden).
    if (!raster) return true;

    const { bounds, width, height, buffer } = raster;

    // A sample outside the raster bounds has no occluder information: the
    // raster only covers where occluders rasterized (plus margin), so had it
    // extended here the pixels would read Infinity (visible). Clamping onto
    // a border pixel instead can wrongly HIDE a line far from any occluder,
    // e.g. when a straddling occluder's self-computed bounds collapse to a
    // sliver of in-window vertices. Visible is the only safe default: it can
    // at worst under-hide, never erase real geometry.
    if (
      point.x < bounds.min.x ||
      point.x > bounds.max.x ||
      point.y < bounds.min.y ||
      point.y > bounds.max.y
    ) {
      return true;
    }

    // Convert to pixel coordinates
    const px = ((point.x - bounds.min.x) / (bounds.max.x - bounds.min.x)) * (width - 1);
    const py = ((point.y - bounds.min.y) / (bounds.max.y - bounds.min.y)) * (height - 1);
    if (!Number.isFinite(px) || !Number.isFinite(py)) return true;

    // Clamp to guard the floating-point edge at bounds.max.
    const ix = Math.max(0, Math.min(width - 1, Math.floor(px)));
    const iy = Math.max(0, Math.min(height - 1, Math.floor(py)));

    const idx = iy * width + ix;
    // A surface's depth is read at the sample, not only at the pixel's centre: a line lying on a surface seen at a
    // glancing angle is not behind it, though the centre of its pixel is nearer. Only ever to show more: the
    // surface carried toward the viewer would hide what the centre does not.
    const ox = px - (ix + 0.5), oy = py - (iy + 0.5);
    const runnerUp = depthAtSample(raster.other[idx], raster.otherGradX[idx], raster.otherGradY[idx], ox, oy);
    // An element's own nearest surface does not hide its nearest-extent lines.
    if (owner !== undefined && raster.owner[idx] === owner) return lineDepth <= runnerUp + depthBias;
    // The nearest surface carried to the sample, never past the runner-up of another element there, which may still
    // cover the sample where the nearest has moved away. Not for a nearest-extent line: the runner-up may be its own
    // element, which never hides it.
    const nearest = depthAtSample(buffer[idx], raster.gradX[idx], raster.gradY[idx], ox, oy);
    const bufferDepth = owner !== undefined ? nearest : Math.min(runnerUp, nearest);

    // Line is visible if it's at or in front of the depth buffer
    return lineDepth <= bufferDepth + depthBias;
  }
}

/** A pixel's surface depth `d` (gradients `gx`, `gy` per pixel) carried to an offset `ox`, `oy` from its centre, never nearer. */
function depthAtSample(d: number, gx: number, gy: number, ox: number, oy: number): number {
  return Math.max(d, d + gx * ox + gy * oy);
}
