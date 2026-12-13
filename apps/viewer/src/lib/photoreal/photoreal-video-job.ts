/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A Render video (#12438), in the Render worker: each frame is traced and
 * denoised like a still, then encoded at once, so only the file being written
 * grows with the video's length. Mediabunny loads with the first video.
 */

import type { Engine } from '@meimu/mutracer';
import type { PhotorealSceneData } from './photoreal-scene.js';
import { drawFrame, tracePhotorealFrames } from './photoreal-export-job.js';
import type { PhotorealExportProgress, PhotorealExportRequest } from './photoreal-worker-protocol.js';
import { PHOTOREAL_VIDEO_CODECS } from './photoreal-video.js';

export async function renderPhotorealVideo(
  engine: Engine,
  scene: Pick<PhotorealSceneData, 'anchor' | 'bounds'>,
  { view, backdrop, animation }: PhotorealExportRequest,
  signal: AbortSignal,
  onProgress: (progress: PhotorealExportProgress) => void,
): Promise<Blob> {
  if (!animation?.cameras.length) throw new Error('Render video export needs a camera per frame.');
  const { cameras, fps } = animation;
  const { BufferTarget, CanvasSource, Mp4OutputFormat, Output, QUALITY_HIGH, getFirstEncodableVideoCodec } = await import('mediabunny');
  // The dialog refused on the main thread's answer; this worker encodes, so it picks the codec, before tracing a frame.
  const codec = typeof VideoEncoder === 'undefined' ? null
    : await getFirstEncodableVideoCodec(PHOTOREAL_VIDEO_CODECS, { width: view.width, height: view.height, quality: QUALITY_HIGH, frameRate: fps });
  if (!codec) throw new Error(`The Render worker cannot encode MP4 video at ${view.width} × ${view.height}.`);
  const canvas = new OffscreenCanvas(view.width, view.height);
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target: new BufferTarget() });
  const source = new CanvasSource(canvas, { codec, quality: QUALITY_HIGH });
  output.addVideoTrack(source, { frameRate: fps });
  try {
    await output.start();
    let frame = 0;
    const frames = cameras.length;
    for await (const traced of tracePhotorealFrames(engine, scene, view, cameras, signal, (progress) => onProgress({ ...progress, frame, frames }))) {
      await drawFrame(canvas, traced, backdrop);
      // Waits for the encoder, so traced frames never queue up behind it.
      await source.add(frame / fps, 1 / fps);
      signal.throwIfAborted();
      frame++;
    }
    signal.throwIfAborted();
    await output.finalize();
    const { buffer } = output.target;
    if (!buffer) throw new Error('Render video export wrote no file.');
    return new Blob([buffer], { type: 'video/mp4' });
  } catch (error) {
    // The failure that stopped the video is the one to report, not a failed cleanup.
    if (output.state !== 'finalized') await output.cancel().catch((cancelError: unknown) => console.warn('Render video: cancelling the encoder failed', cancelError));
    throw error;
  }
}
