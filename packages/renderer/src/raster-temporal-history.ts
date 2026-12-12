/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { MathUtils } from './math.js';
import type { Mat4 } from './types.js';

/** Subpixel jitter offsets in pixels; history accumulates one sample per offset, then stops. */
export const TEMPORAL_JITTER_SEQUENCE = [[-0.25, -0.125], [0.25, 0.125], [-0.375, 0.375], [0.375, -0.375],
  [-0.125, -0.25], [0.125, 0.25], [-0.375, -0.375], [0.375, 0.375]] as const;

export const TEMPORAL_SAMPLE_COUNT = TEMPORAL_JITTER_SEQUENCE.length;

export interface TemporalRasterFrame {
  readonly width: number;
  readonly height: number;
  readonly visibilityVersion: number;
  readonly geometryVersion: number;
  readonly appearanceKey?: string;
  /** Clip from eye-relative world coordinates, including projection jitter. */
  readonly viewProjection: Mat4;
  readonly eye: readonly [number, number, number];
}

/**
 * History metadata belongs to the submitted frame, never a frame abandoned
 * during pipeline preparation. A hide/isolate edit can leave both camera and
 * scene geometry unchanged, so its epoch participates independently.
 */
export class RasterTemporalHistory {
  private previous: TemporalRasterFrame | null = null;
  private samples = 0;

  reproject(frame: TemporalRasterFrame): Float32Array | null {
    const previous = this.previous;
    if (!previous || frame.width !== previous.width || frame.height !== previous.height
      || frame.visibilityVersion !== previous.visibilityVersion || frame.geometryVersion !== previous.geometryVersion
      || frame.appearanceKey !== previous.appearanceKey) {
      return null;
    }

    const inverse = MathUtils.invert(frame.viewProjection);
    if (!inverse) return null;
    // Previous eye-relative position = current eye-relative position +
    // (current eye - previous eye). Subtract before narrowing to float32.
    const shifted = new Float32Array(previous.viewProjection.m);
    const [x, y, z] = frame.eye.map((axis, i) => axis - previous.eye[i]);
    for (let row = 0; row < 4; row++) {
      shifted[12 + row] += shifted[row] * x + shifted[4 + row] * y + shifted[8 + row] * z;
    }
    const reprojection = MathUtils.multiply({ m: shifted }, inverse).m;
    return reprojection.every(Number.isFinite) ? reprojection : null;
  }

  submitted(frame: TemporalRasterFrame, reusedHistory = false): boolean {
    this.samples = reusedHistory ? Math.min(this.samples + 1, TEMPORAL_SAMPLE_COUNT) : 1;
    this.previous = {
      ...frame,
      viewProjection: { m: new Float32Array(frame.viewProjection.m) },
      eye: [...frame.eye],
    };
    return this.samples < TEMPORAL_SAMPLE_COUNT;
  }

  reset(): void {
    this.previous = null;
    this.samples = 0;
  }
}
