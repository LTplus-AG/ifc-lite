/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The main-thread half of a Render video (#12438): whether the browser can
 * encode one, and the sampled presentation cameras as the worker reads them.
 */

import type { VideoCodec } from 'mediabunny';
import type { CameraViewpoint } from '@/store/types';
import type { ViewerCameraSnapshot } from './photoreal-camera.js';
import type { PhotorealExportSize } from './photoreal-export-size.js';

/** H.264 first, since it plays everywhere; then MP4's other video codecs. */
export const PHOTOREAL_VIDEO_CODECS: VideoCodec[] = ['avc', 'hevc', 'vp9', 'av1'];

/** Why this browser cannot encode a video at `size`, or null when it can, to refuse before tracing. Loads Mediabunny. */
export async function photorealVideoRefusal(size: PhotorealExportSize, fps: number): Promise<'webcodecs' | 'codec' | null> {
  if (typeof VideoEncoder === 'undefined') return 'webcodecs';
  const { getFirstEncodableVideoCodec, QUALITY_HIGH } = await import('mediabunny');
  const codec = await getFirstEncodableVideoCodec(PHOTOREAL_VIDEO_CODECS, { ...size, quality: QUALITY_HIGH, frameRate: fps });
  return codec ? null : 'codec';
}

/** Video encoders take even sizes: an odd side loses one pixel. A fraction stays, to be refused like a still's. */
export function photorealVideoSize({ width, height }: PhotorealExportSize): PhotorealExportSize {
  const even = (n: number) => (Number.isInteger(n) ? n - (n % 2) : n);
  return { width: even(width), height: even(height) };
}

/**
 * Sampled presentation cameras in the worker's camera shape. Playback leaves
 * the viewer's lens shift alone, so every perspective frame keeps it. The
 * worker sets each frame's aspect from the export size.
 */
export function photorealVideoCameras(frames: readonly CameraViewpoint[], lensShift: { x: number; y: number }): ViewerCameraSnapshot[] {
  return frames.map(({ position, target, up, fov, projectionMode, orthoSize }) => {
    const orthographic = projectionMode === 'orthographic';
    return {
      key: '', p: { ...position }, t: { ...target }, u: { ...up }, fovDeg: (fov * 180) / Math.PI, orthographic,
      orthoSize: orthoSize ?? 1, aspect: 1, shiftX: orthographic ? 0 : lensShift.x, shiftY: orthographic ? 0 : lensShift.y,
    };
  });
}
