/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The main-thread half of a Render still (#12437): what the worker is asked
 * to render, built from the session's current view.
 */

import type { ViewerCameraSnapshot } from './photoreal-camera.js';
import type { PhotorealExportSize } from './photoreal-export-size.js';
import { photorealBackdrop } from './photoreal-overlay.js';
import type { PhotorealSettings } from './photoreal-settings.js';
import type { PhotorealAnimation, PhotorealExportRequest } from './photoreal-worker-protocol.js';

export interface PhotorealExportInput {
  camera: ViewerCameraSnapshot;
  sun: [number, number, number];
  settings: PhotorealSettings;
  size: PhotorealExportSize;
  /** Keep transparency where no surface was hit. The sky background has none. */
  alpha: boolean;
  /** The viewer's clear colour, which the viewport shows behind the image. */
  clearColor: readonly number[] | undefined;
  /** A video's frames; a video is never transparent. */
  animation?: PhotorealAnimation;
}

export function photorealExportRequest({ camera, sun, settings, size, alpha, clearColor, animation }: PhotorealExportInput): Omit<PhotorealExportRequest, 'id'> {
  // Without alpha the still is opaque: over the viewer colour at full opacity,
  // even when the viewport clears transparent (a world overlay) or has no colour.
  const opaque = [...(clearColor?.slice(0, 3) ?? [1, 1, 1]), 1];
  const frameSettings = animation?.background ? { ...settings, background: animation.background } : settings;
  const backdrop = (alpha && !animation) || frameSettings.background === 'sky' ? null : photorealBackdrop('viewer', opaque);
  return { view: { camera, sun, settings: frameSettings, ...size }, backdrop, ...(animation && { animation }) };
}

/** Resolves once `busy` reports false, polling every 50 ms. */
export async function whenIdle(busy: () => boolean, signal?: AbortSignal): Promise<void> {
  while (busy()) {
    signal?.throwIfAborted();
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  signal?.throwIfAborted();
}
