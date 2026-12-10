/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Still export sizes for Render mode (#12437) and the GPU limits that bound
 * them. Pure, so the dialog can say why a size is refused before any work.
 */

export type PhotorealExportPreset = 'viewport' | '1080p' | '4k' | 'custom';

export interface PhotorealExportSize {
  width: number;
  height: number;
}

/** What the Render worker's GPU device can hold for one fixed-size render. */
export interface PhotorealExportLimits {
  /** `maxTextureDimension2D`. */
  maxDimension: number;
  /** Largest image whose widest per-pixel buffer fits one storage buffer, in pixels. */
  maxPixels: number;
}

/** Before Render mode reports its device, only the size's own shape can be checked. */
export const PHOTOREAL_UNKNOWN_LIMITS: PhotorealExportLimits = { maxDimension: Infinity, maxPixels: Infinity };

const PRESETS: Readonly<Record<'1080p' | '4k', PhotorealExportSize>> = {
  '1080p': { width: 1920, height: 1080 },
  '4k': { width: 3840, height: 2160 },
};

export const PHOTOREAL_EXPORT_MIN_DIMENSION = 16;

/**
 * The widest per-pixel buffer MuTracer 0.4 allocates for every render: the
 * shadow-catcher accumulation, 48 bytes beside three 16-byte RGBA32F targets.
 */
const BYTES_PER_PIXEL = 48;
/** MuTracer pads WebGPU render textures to multiples of 16. */
const ALIGN = 16;

export function photorealDeviceExportLimits(limits: Pick<GPUSupportedLimits, 'maxTextureDimension2D' | 'maxBufferSize' | 'maxStorageBufferBindingSize'>): PhotorealExportLimits {
  return {
    maxDimension: limits.maxTextureDimension2D,
    maxPixels: Math.floor(Math.min(limits.maxBufferSize, limits.maxStorageBufferBindingSize) / BYTES_PER_PIXEL),
  };
}

/** The device pixels Render mode traces a canvas at, with the pixel ratio capped at 2. */
export function photorealTraceSize(canvas: Pick<HTMLCanvasElement, 'clientWidth' | 'clientHeight'>): PhotorealExportSize {
  const ratio = Math.min(globalThis.devicePixelRatio || 1, 2);
  return { width: Math.max(1, Math.round(canvas.clientWidth * ratio)), height: Math.max(1, Math.round(canvas.clientHeight * ratio)) };
}

export function photorealExportSize(
  preset: PhotorealExportPreset,
  viewport: PhotorealExportSize,
  custom: PhotorealExportSize,
): PhotorealExportSize {
  if (preset === 'viewport') return { width: Math.round(viewport.width), height: Math.round(viewport.height) };
  if (preset === 'custom') return custom; // as typed: a fraction is refused, not rounded
  return PRESETS[preset];
}

export type PhotorealExportSizeProblem = 'tooSmall' | 'tooWide' | 'tooManyPixels';

/** Why the device cannot render this size, or null when it can. */
export function photorealExportSizeProblem(size: PhotorealExportSize, limits: PhotorealExportLimits): PhotorealExportSizeProblem | null {
  const { width, height } = size;
  if (!Number.isInteger(width) || !Number.isInteger(height)
    || width < PHOTOREAL_EXPORT_MIN_DIMENSION || height < PHOTOREAL_EXPORT_MIN_DIMENSION) return 'tooSmall';
  const padded = (n: number) => Math.ceil(n / ALIGN) * ALIGN;
  if (padded(width) > limits.maxDimension || padded(height) > limits.maxDimension) return 'tooWide';
  if (padded(width) * padded(height) > limits.maxPixels) return 'tooManyPixels';
  return null;
}

/** A still the Render worker's device cannot hold. */
export class PhotorealExportSizeError extends Error {
  constructor(readonly problem: PhotorealExportSizeProblem, readonly limits: PhotorealExportLimits) {
    super(`Render export size refused: ${problem}`);
    this.name = 'PhotorealExportSizeError';
  }
}
