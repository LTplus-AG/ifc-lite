// SPDX-License-Identifier: MPL-2.0
import { totalYupOffset, type RenderFrameInfo } from '@ifc-lite/geometry/world-frame';
import { captureAxisMatrix, DEFAULT_CAPTURE_UP_AXIS, type CaptureUpAxis } from './pointCloudFrame.js';

export const IDENTITY_CAPTURE_PLACEMENT: readonly number[] = Object.freeze([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

/** T(-shared render offset) · caller placement · source axes. Column vectors.
 * Explicit matrices historically supply their own axis mapping; absent an
 * override they retain that mapping. PLY and .splat declare no standard up-axis.
 * Unplaced captures use the same Z-up default as point-cloud ingest.
 */
export function appliedGaussianUpAxis(placement?: readonly number[], upAxis?: CaptureUpAxis): CaptureUpAxis {
  return upAxis ?? (placement ? 'y' : DEFAULT_CAPTURE_UP_AXIS);
}

export function gaussianCaptureFrame(placement?: readonly number[], upAxis?: CaptureUpAxis, frame?: RenderFrameInfo | null): {
  placement: number[]; sourcePlacement: number[]; upAxis: CaptureUpAxis;
  frameOffset: { x: number; y: number; z: number };
} {
  const sourcePlacement = placement ?? IDENTITY_CAPTURE_PLACEMENT;
  if (sourcePlacement.length !== 16 || !sourcePlacement.every(Number.isFinite)) throw new Error('A capture placement needs 16 finite matrix values.');
  const axis = appliedGaussianUpAxis(placement, upAxis);
  const basis = captureAxisMatrix(axis);
  const matrix = Array.from({ length: 16 }, (_, i) => {
    const row = i % 4, col = Math.floor(i / 4);
    return sourcePlacement[row] * basis[col * 4] + sourcePlacement[row + 4] * basis[col * 4 + 1]
      + sourcePlacement[row + 8] * basis[col * 4 + 2] + sourcePlacement[row + 12] * basis[col * 4 + 3];
  });
  const offset = totalYupOffset(frame);
  matrix[12] -= offset.x;
  matrix[13] -= offset.y;
  matrix[14] -= offset.z;
  return { placement: matrix, sourcePlacement: [...sourcePlacement], upAxis: axis, frameOffset: offset };
}

/** What a decoded capture adds below its placement: its source transform and CPU rebase origin. */
export interface GaussianSourceFrame {
  readonly decodeOrigin?: readonly number[];
  /** A glTF node's global transform (column-major), between the source axes and the rebased rows. */
  readonly sourceTransform?: readonly number[];
}

/** placement · source transform · T(decode origin), in f64, after source axes and before upload.
 * Undoing the CPU position rebase here keeps the renderer anchor near the placed
 * capture instead of at -IFC RTC.
 */
export function gaussianUploadPlacement(placement: readonly number[], source?: GaussianSourceFrame): readonly number[] {
  const transform = source?.sourceTransform;
  const origin = source?.decodeOrigin;
  if (!transform && !origin) return placement;
  const matrix = transform ? Array.from({ length: 16 }, (_, i) => {
    const row = i % 4, col = Math.floor(i / 4);
    return placement[row] * transform[col * 4] + placement[4 + row] * transform[col * 4 + 1]
      + placement[8 + row] * transform[col * 4 + 2] + placement[12 + row] * transform[col * 4 + 3];
  }) : [...placement];
  if (origin) for (let row = 0; row < 3; row++) {
    matrix[12 + row] += matrix[row] * origin[0] + matrix[4 + row] * origin[1] + matrix[8 + row] * origin[2];
  }
  return matrix;
}
