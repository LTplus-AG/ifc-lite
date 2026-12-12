/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Nine RGB coefficients of cosine-convolved radiance, divided by pi for Lambertian shading. */
export type RasterDiffuseIrradiance = readonly number[];
/** Floats in a probe: nine RGB coefficients. */
export const RASTER_DIFFUSE_IRRADIANCE_FLOATS = 27;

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
  const coefficients = Array<number>(RASTER_DIFFUSE_IRRADIANCE_FLOATS).fill(0);
  const step = 2 * Math.PI / width;
  const longitudes = Array.from({ length: width }, (_, x) => {
    const a = x * step - Math.PI;
    const b = a + step;
    return {
      cos: Math.sin(b) - Math.sin(a),
      sin: Math.cos(a) - Math.cos(b),
      cosSin: (Math.sin(b) ** 2 - Math.sin(a) ** 2) / 2,
      cosDouble: (Math.sin(2 * b) - Math.sin(2 * a)) / 2,
    };
  });
  const basis = new Float64Array(9);
  for (let row = 0; row < height; row++) {
    const a = Math.PI * row / height;
    const b = Math.PI * (row + 1) / height;
    const ca = Math.cos(a), cb = Math.cos(b);
    const sa = Math.sin(a), sb = Math.sin(b);
    // Integrals over latitude, with the solid-angle Jacobian sin(theta).
    const area = ca - cb;
    const sin = (b - a) / 2 - (Math.sin(2 * b) - Math.sin(2 * a)) / 4;
    const cosSin = (sb ** 3 - sa ** 3) / 3;
    const sinSquared = area - (ca ** 3 - cb ** 3) / 3;
    basis[0] = step * area;
    basis[2] = step * (ca ** 2 - cb ** 2) / 2;
    basis[6] = step * (ca ** 3 - cb ** 3 - area);
    for (let col = 0; col < width; col++) {
      const longitude = longitudes[col];
      basis[1] = sin * longitude.cos;
      basis[3] = sin * longitude.sin;
      basis[4] = cosSin * longitude.cos;
      basis[5] = cosSin * longitude.sin;
      basis[7] = sinSquared * longitude.cosSin;
      basis[8] = sinSquared * longitude.cosDouble;
      const pixel = (row * width + col) * 3;
      for (let channel = 0; channel < 3; channel++) {
        const radiance = rgb[pixel + channel];
        if (!Number.isFinite(radiance) || radiance < 0) {
          throw new RangeError('Diffuse irradiance requires finite, non-negative scene-linear radiance.');
        }
        for (let term = 0; term < basis.length; term++) {
          coefficients[term * 3 + channel] += radiance * basis[term];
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
