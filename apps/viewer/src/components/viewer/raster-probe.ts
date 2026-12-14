/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { DataUtils } from 'three';
import { projectRasterDiffuseIrradiance } from '@ifc-lite/renderer/core';

/** Downsample before convolution so small bright sources still contribute. */
export function rasterProbe(data: Float32Array, width: number, height: number, degrees: number) {
  const rgb = new Float32Array(256 * 128 * 3);
  const turns = Math.round(degrees * 256 / 360);
  for (let y = 0; y < 128; y++) {
    const top = Math.floor(y * height / 128);
    const bottom = Math.max(top + 1, Math.floor((y + 1) * height / 128));
    for (let x = 0; x < 256; x++) {
      const column = (x + turns + 256) & 255;
      const left = Math.floor(column * width / 256);
      const right = Math.max(left + 1, Math.floor((column + 1) * width / 256));
      const dst = (y * 256 + x) * 3;
      let red = 0, green = 0, blue = 0;
      for (let row = top; row < bottom; row++) {
        for (let col = left; col < right; col++) {
          const src = (row * width + col) * 4;
          red += data[src];
          green += data[src + 1];
          blue += data[src + 2];
        }
      }
      const count = (bottom - top) * (right - left);
      rgb[dst] = Math.min(65504, red / count);
      rgb[dst + 1] = Math.min(65504, green / count);
      rgb[dst + 2] = Math.min(65504, blue / count);
    }
  }
  return {
    diffuseIrradiance: projectRasterDiffuseIrradiance(256, 128, rgb),
    specularMipmaps: Array.from({ length: 7 }, (_, level) => filterLevel(rgb, level)),
  };
}

// Importance sample GGX half vectors around R with V=N=R. The shader supplies
// Fresnel and visibility via the existing split-sum BRDF approximation.
function filterLevel(rgb: Float32Array, level: number) {
  const w = 256 >> level, h = 128 >> level;
  const out = new Uint16Array(w * h * 4);
  const alpha2 = (level / 6) ** 4;
  const samples = Array.from({ length: level ? 128 : 1 }, (_, i) => {
    const u = (i + 0.5) / 128;
    const z = 2 * (1 - u) / (1 + (alpha2 - 1) * u) - 1;
    const radius = Math.sqrt(Math.max(0, 1 - z * z));
    const phi = i * Math.PI * (3 - Math.sqrt(5));
    return { x: radius * Math.cos(phi), y: radius * Math.sin(phi), z };
  }).filter(s => s.z > 0);
  const weight = samples.reduce((sum, s) => sum + s.z, 0);
  for (let y = 0; y < h; y++) {
    const theta = (y + 0.5) * Math.PI / h;
    const st = Math.sin(theta), ct = Math.cos(theta);
    for (let x = 0; x < w; x++) {
      const sum = [0, 0, 0];
      for (const s of samples) {
        const lon = (x + 0.5) / w + Math.atan2(s.x, st * s.z + ct * s.y) / (2 * Math.PI);
        const lat = Math.acos(Math.max(-1, Math.min(1, ct * s.z - st * s.y))) / Math.PI;
        const src = (Math.min(127, Math.floor(lat * 128)) * 256 + (Math.floor(lon * 256) & 255)) * 3;
        for (let c = 0; c < 3; c++) sum[c] += rgb[src + c] * s.z;
      }
      const dst = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) out[dst + c] = DataUtils.toHalfFloat(Math.min(65504, sum[c] / weight));
      out[dst + 3] = 0x3c00;
    }
  }
  return out;
}
