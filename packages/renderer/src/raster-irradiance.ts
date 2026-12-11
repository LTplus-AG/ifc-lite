/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Nine RGB coefficients of cosine-convolved radiance, divided by pi for Lambertian shading. */
export type RasterDiffuseIrradiance = readonly number[];

const BASIS_NORMALIZATION = [0.2820947918, 0.4886025119, 0.4886025119, 0.4886025119,
  1.0925484306, 1.0925484306, 0.3153915653, 1.0925484306, 0.5462742153];
const LAMBERT_BANDS = [1, 2 / 3, 2 / 3, 2 / 3, 1 / 4, 1 / 4, 1 / 4, 1 / 4, 1 / 4];

/**
 * Project a scene-linear RGB equirectangular image to a diffuse light probe.
 * Rows run from +Y to -Y. Longitude starts at -pi around +Y, with +X at
 * longitude zero and +Z at +pi/2. Coefficients are convolved once on upload,
 * following Ramamoorthi and Hanrahan (https://graphics.stanford.edu/papers/envmap/).
 */
export function projectRasterDiffuseIrradiance(
  width: number, height: number, rgb: Float32Array,
): RasterDiffuseIrradiance {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height)
    || width < 4 || height < 3 || rgb.length !== width * height * 3) {
    throw new RangeError('Diffuse irradiance requires an equirectangular RGB image of at least 4 × 3 pixels.');
  }
  const coefficients = Array<number>(27).fill(0);
  const step = 2 * Math.PI / width;
  const longitudes = Array.from({ length: width }, (_, x) => {
    const longitude = (x + 0.5) * step - Math.PI;
    return [Math.cos(longitude), Math.sin(longitude)];
  });
  const basis = new Float64Array(9);
  basis[0] = 1;
  for (let row = 0; row < height; row++) {
    const theta = Math.PI * (row + 0.5) / height;
    // Each row integrates exact solid angle and samples angular variation at its centre.
    const weight = step * (Math.cos(Math.PI * row / height) - Math.cos(Math.PI * (row + 1) / height));
    const y = Math.cos(theta);
    const sinTheta = Math.sin(theta);
    for (let col = 0; col < width; col++) {
      const x = sinTheta * longitudes[col][0];
      const z = sinTheta * longitudes[col][1];
      basis[1] = x; basis[2] = y; basis[3] = z;
      basis[4] = x * y; basis[5] = y * z; basis[6] = 3 * y * y - 1;
      basis[7] = x * z; basis[8] = x * x - z * z;
      const pixel = (row * width + col) * 3;
      for (let channel = 0; channel < 3; channel++) {
        const radiance = rgb[pixel + channel];
        if (!Number.isFinite(radiance) || radiance < 0) {
          throw new RangeError('Diffuse irradiance requires finite, non-negative scene-linear radiance.');
        }
        for (let term = 0; term < basis.length; term++) {
          coefficients[term * 3 + channel] += radiance * weight * basis[term];
        }
      }
    }
  }
  // Bake both SH basis normalizations into the polynomial stored in the UBO.
  return Object.freeze(coefficients.map((sum, i) => {
    const band = Math.floor(i / 3);
    return sum * BASIS_NORMALIZATION[band] ** 2 * LAMBERT_BANDS[band];
  }));
}
