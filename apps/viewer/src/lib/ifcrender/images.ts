/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { DEFAULT_APPEARANCE_ASSET_LIMITS, inspectImage, validateDimensions } from '../appearance/asset-format.js';

export type PreparedImage = { blob: Blob; width: number; height: number; aspectRatio: string };
type ImageRole = 'source' | 'guide' | 'reference' | 'result' | 'refinement';

const LIMITS = { ...DEFAULT_APPEARANCE_ASSET_LIMITS, maxImageBytes: 24 * 1024 * 1024, maxPixels: 32 * 1024 * 1024 };
const INPUT_EDGE = 2048;

// Shared by both Gemini image models so a quality change keeps the reviewed framing.
const RATIOS = [[1, 1], [2, 3], [3, 2], [3, 4], [4, 3], [4, 5], [5, 4], [9, 16], [16, 9], [21, 9]];

function frame(w: number, h: number, role: ImageRole) {
  // Minimise the fraction of empty area, symmetric for portrait and landscape.
  const distance = ([x, y]: number[]) => Math.abs(Math.log((w * y) / (h * x)));
  const [x, y] = RATIOS.reduce((a, b) => distance(a) <= distance(b) ? a : b);
  const aspectRatio = `${x}:${y}`;
  const pad = role === 'source' || role === 'guide';
  const outerW = pad ? Math.max(w, h * x / y) : w;
  const outerH = pad ? Math.max(h, w * y / x) : h;
  const scale = role === 'result' ? 1 : Math.min(1, INPUT_EDGE / Math.max(outerW, outerH));
  const width = Math.max(1, Math.round(outerW * scale));
  const height = Math.max(1, Math.round(outerH * scale));
  const fit = Math.min(1, width / w, height / h);
  return { width, height, aspectRatio, drawW: w * fit, drawH: h * fit };
}

async function decode(blob: Blob, role: ImageRole): Promise<ImageBitmap> {
  // Full-resolution results are re-encoded as PNG. A compressed photo can
  // expand beyond the external-input limit. Only allow this for gallery PNGs,
  // bounded by the RGBA pixel budget plus overhead for PNG rows and chunks.
  const galleryPng = role === 'refinement' && blob.type === 'image/png';
  const maxBytes = galleryPng ? LIMITS.maxPixels * 5 : LIMITS.maxImageBytes;
  if (blob.size > maxBytes && galleryPng) throw new Error('The saved image is too large to refine.');
  if (!blob.size || blob.size > maxBytes) throw new Error('Choose a non-empty image up to 24 MiB.');
  try {
    const { width, height } = inspectImage(new Uint8Array(await blob.arrayBuffer()), blob.type);
    validateDimensions(width, height, LIMITS);
    // Respect the visual orientation before stripping all original file metadata.
    return await createImageBitmap(blob, { imageOrientation: 'from-image' });
  } catch {
    throw new Error('Choose a valid PNG or JPEG up to 8192 px per side and 32 megapixels.');
  }
}

export async function prepareImage(blob: Blob, role: ImageRole): Promise<PreparedImage> {
  const bitmap = await decode(blob, role);
  try {
    validateDimensions(bitmap.width, bitmap.height, LIMITS);
    const { width, height, aspectRatio, drawW, drawH } = frame(bitmap.width, bitmap.height, role);
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('A 2D canvas is required.');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(bitmap, (width - drawW) / 2, (height - drawH) / 2, drawW, drawH);
    // Keep guides lossless and results at download resolution. Bound photographic uploads.
    const encoded = await canvas.convertToBlob(role === 'guide' || role === 'result'
      ? { type: 'image/png' }
      : { type: 'image/jpeg', quality: 0.94 });
    if (!encoded.size) throw new Error('Empty image.');
    return { blob: encoded, width, height, aspectRatio };
  } catch {
    throw new Error('Could not prepare this image. Try a smaller PNG or JPEG.');
  } finally {
    bitmap.close();
  }
}
