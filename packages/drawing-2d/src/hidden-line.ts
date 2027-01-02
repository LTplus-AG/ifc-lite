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
import { EPSILON } from './math.js';
import { ownSurfaceHides } from './smooth-silhouette.js';
import { buildDepthRaster, createDepthRaster, isDepthSampleVisible, ownerKey, rasterizeOccluders, type DepthRaster } from './hidden-line-raster.js';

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

export class HiddenLineClassifier {
  private options: Required<HiddenLineOptions>;

  /** Null after build when no occluder rasterized: everything is visible. */
  private raster: DepthRaster | null = null;
  private built = false;
  /** Reused scratch point for `ownSurfaceHides` (reads `.x`/`.y` synchronously, never retains). */
  private readonly ownProbePoint: Point2D = { x: 0, y: 0 };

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
    const results: VisibilityResult[] = new Array(lines.length);
    for (let i = 0; i < lines.length; i++) {
      results[i] = this.classifySingleLine(lines[i]);
    }
    return results;
  }

  /**
   * Update lines with visibility classification
   * Returns new array with visibility set
   */
  applyVisibility(lines: DrawingLine[]): DrawingLine[] {
    if (!this.built) throw new Error('Depth buffer not built. Call buildDepthBuffer first.');

    const output: DrawingLine[] = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!this.raster && !line.ownOccluders) {
        output.push({ ...line, visibility: 'visible' });
        continue;
      }

      const result = this.classifySingleLine(line);
      if (result.overallVisibility === 'visible') {
        output.push({ ...result.line, visibility: 'visible' });
      } else if (result.overallVisibility === 'hidden') {
        output.push({ ...result.line, visibility: 'hidden' });
      } else {
        // Partial visibility - split into segments, re-deriving each split
        // segment's depth/depthEnd AT ITS OWN ENDPOINTS via the same affine
        // parameterisation the classifier sampled with.
        const depthStart = result.line.depth;
        const depthDelta = (result.line.depthEnd ?? depthStart) - depthStart;
        const segs = result.segments;
        for (let s = 0; s < segs.length; s++) {
          const seg = segs[s];
          const depth = depthStart + depthDelta * seg.tStart;
          const depthEnd = depthStart + depthDelta * seg.tEnd;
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
    const start = line.line.start;
    const end = line.line.end;
    const own = line.ownOccluders;

    // Fast path: no occluders rasterized and no own curved surface occluders.
    if (!this.raster && !own) {
      return {
        line,
        segments: [{ start, end, visible: true, tStart: 0, tEnd: 1 }],
        overallVisibility: 'visible',
      };
    }

    const { samplesPerLine, depthBias } = this.options;
    // A nearest-extent line (#12711) and a curved outline are never hidden by their own element in the raster.
    const owner = line.nearestExtent || own ? ownerKey(line.modelIndex, line.entityId) : undefined;
    const sx = start.x;
    const sy = start.y;
    const dx = end.x - sx;
    const dy = end.y - sy;
    const lineLength = Math.sqrt(dx * dx + dy * dy);

    // View depth varies along the line when the producer supplied a
    // per-endpoint `depthEnd` (e.g. a sloped edge); lerp it per sample.
    const depthStart = line.depth;
    const depthDelta = (line.depthEnd ?? depthStart) - depthStart;

    // A degenerate line gets one sample interval (both endpoints).
    const numSamples = lineLength < EPSILON ? 1 : Math.max(2, samplesPerLine);
    let bisectionSteps = -1;

    const segments: VisibilitySegment[] = [];
    let currentStart = start;
    let currentT = 0;
    let currentVisible = this.isSampleVisibleXY(sx, sy, depthStart, depthBias, owner, own);
    let visibleCount = currentVisible ? 1 : 0;

    for (let i = 1; i <= numSamples; i++) {
      const t = i / numSamples;
      // The final sample is the EXACT endpoint: a lerp at t = 1 can
      // overshoot it by one ulp on sign-straddling coordinates.
      const px = i === numSamples ? end.x : sx + t * dx;
      const py = i === numSamples ? end.y : sy + t * dy;
      const depth = depthStart + depthDelta * t;
      const isVisible = this.isSampleVisibleXY(px, py, depth, depthBias, owner, own);

      if (isVisible) visibleCount++;

      // Open a transition on any visibility change - INCLUDING one at the final sample.
      if (isVisible !== currentVisible) {
        if (bisectionSteps < 0) {
          bisectionSteps = this.transitionBisectionSteps(line, numSamples);
        }
        // Bisect between the two disagreeing samples so the split lands on
        // the occluder's edge, not half a sample spacing away from it.
        let lo = (i - 1) / numSamples;
        let hi = t;
        for (let step = 0; step < bisectionSteps; step++) {
          const mid = (lo + hi) / 2;
          const midVisible = this.isSampleVisibleXY(
            sx + mid * dx,
            sy + mid * dy,
            depthStart + depthDelta * mid,
            depthBias,
            owner,
            own,
          );
          if (midVisible === currentVisible) lo = mid;
          else hi = mid;
        }
        const transitionT = (lo + hi) / 2;
        const transitionPoint: Point2D = { x: sx + transitionT * dx, y: sy + transitionT * dy };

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
      end,
      visible: currentVisible,
      tStart: currentT,
      tEnd: 1,
    });

    const overallVisibility: VisibilityState = visibleCount === numSamples + 1
      ? 'visible'
      : visibleCount === 0 ? 'hidden' : 'partial';

    return { line, segments, overallVisibility };
  }

  private isSampleVisibleXY(
    x: number,
    y: number,
    depth: number,
    depthBias: number,
    owner: number | undefined,
    own: readonly number[] | undefined,
  ): boolean {
    if (own) {
      this.ownProbePoint.x = x;
      this.ownProbePoint.y = y;
      if (ownSurfaceHides(own, this.ownProbePoint, depth, depthBias)) return false;
    }
    return this.sampleVisibilityXY(x, y, depth, depthBias, owner);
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

  private sampleVisibilityXY(
    x: number,
    y: number,
    lineDepth: number,
    depthBias: number,
    owner: number | undefined,
  ): boolean {
    const raster = this.raster;
    if (!raster) return true;

    const { bounds, width, height } = raster;
    const minX = bounds.min.x;
    const maxX = bounds.max.x;
    const minY = bounds.min.y;
    const maxY = bounds.max.y;

    if (x < minX || x > maxX || y < minY || y > maxY) {
      return true;
    }

    // Convert to pixel coordinates
    const px = ((x - minX) / (maxX - minX)) * (width - 1);
    const py = ((y - minY) / (maxY - minY)) * (height - 1);
    if (!Number.isFinite(px) || !Number.isFinite(py)) return true;

    // Clamp to guard the floating-point edge at bounds.max.
    const ix = Math.max(0, Math.min(width - 1, Math.floor(px)));
    const iy = Math.max(0, Math.min(height - 1, Math.floor(py)));

    return isDepthSampleVisible(raster, iy * width + ix, px - (ix + 0.5), py - (iy + 0.5), lineDepth, depthBias, owner);
  }
}
