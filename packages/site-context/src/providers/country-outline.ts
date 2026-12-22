/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Coarse outlines of the countries whose national services are asked for a site plan.
 * A catalogue box also holds the neighbours: the French one contains Luxembourg and Turin.
 *
 * Each ring lies outside the border by up to about 7.5 km on land, and further at sea, so
 * no site in the country is refused. A site just across the border may still be admitted.
 * Generalized from:
 * - Netherlands: Kadaster, Bestuurlijke Gebieden (landgebied) via PDOK, CC BY 4.0, modified;
 * - mainland France: IGN, Admin Express COG 2018 via github.com/gregoiredavid/france-geojson,
 *   Licence Ouverte / Open Licence 2.0, modified.
 */

type Ring = readonly (readonly [lon: number, lat: number])[];

const NETHERLANDS: Ring = [
  [6.604, 53.642], [7.264, 53.298], [7.207, 52.889], [7.031, 52.593], [7.002, 52.581], [6.986, 52.529],
  [7.117, 52.318], [7.042, 52.186], [6.844, 52.034], [6.831, 51.898], [6.314, 51.809], [6.293, 51.806],
  [6.154, 51.711], [6.274, 51.333], [6.206, 51.226], [6.164, 51.108], [6.065, 51.016], [6.132, 50.83],
  [5.973, 50.713], [5.618, 50.76], [5.657, 50.971], [5.702, 51.14], [5.076, 51.299], [4.968, 51.364],
  [4.496, 51.365], [3.814, 51.169], [3.591, 51.237], [3.345, 51.24], [3.244, 51.705], [4.373, 52.66],
  [4.988, 53.498],
];

const FRANCE: Ring = [
  [7.636, 49.117], [8.276, 48.998], [7.866, 48.533], [7.651, 48.03], [7.588, 47.515], [7.329, 47.397],
  [7.146, 47.392], [6.522, 46.879], [6.406, 46.691], [6.285, 46.595], [6.407, 46.434], [6.863, 46.402],
  [6.913, 46.164], [7.083, 45.892], [6.947, 45.786], [6.949, 45.722], [7.223, 45.364], [7.082, 45.17],
  [6.859, 45.087], [6.833, 45.021], [6.854, 44.942], [7.074, 44.802], [7.087, 44.64], [6.952, 44.492],
  [7.056, 44.272], [7.477, 44.179], [7.739, 44.183], [7.702, 43.954], [7.131, 43.374], [6.163, 42.84],
  [3.833, 43.281], [3.237, 42.82], [3.177, 42.395], [2.857, 42.405], [2.549, 42.293], [2.208, 42.376],
  [1.95, 42.331], [1.67, 42.53], [1.608, 42.585], [1.372, 42.606], [1.248, 42.674], [0.795, 42.771],
  [0.75, 42.751], [0.641, 42.652], [-0.136, 42.686], [-0.337, 42.78], [-0.632, 42.772], [-0.868, 42.91],
  [-1.52, 43.061], [-1.499, 43.164], [-1.549, 43.215], [-1.841, 43.34], [-1.411, 45.608], [-2.213, 46.553],
  [-2.545, 46.83], [-2.81, 47.195], [-3.475, 47.343], [-5.047, 48.122], [-5.194, 48.612], [-2.894, 48.995],
  [-2.182, 48.801], [-1.949, 49.262], [-1.961, 49.869], [-0.155, 49.509], [1.331, 50.413], [1.687, 51.086],
  [2.612, 51.096], [2.729, 50.854], [2.897, 50.776], [3.208, 50.809], [3.334, 50.599], [3.34, 50.589],
  [3.39, 50.561], [3.711, 50.483], [3.799, 50.396], [4.134, 50.346], [4.267, 50.225], [4.264, 50.131],
  [4.319, 50.089], [4.559, 50.049], [4.572, 50.051], [4.61, 50.059], [4.866, 50.2], [4.936, 50.082],
  [4.915, 49.956], [4.999, 49.841], [5.595, 49.576], [5.893, 49.56], [6.096, 49.528], [6.504, 49.498],
  [6.812, 49.25], [7.305, 49.182], [7.544, 49.193],
];

const OUTLINES = { NL: NETHERLANDS, FR: FRANCE };

/** Whether a WGS84 position lies in the country, or within a few kilometres of its border. */
export function nearCountry(country: keyof typeof OUTLINES, lon: number, lat: number): boolean {
  const ring = OUTLINES[country];
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [x, y] = ring[i], [px, py] = ring[j];
    if ((y > lat) !== (py > lat) && lon < (px - x) * (lat - y) / (py - y) + x) inside = !inside;
  }
  return inside;
}
