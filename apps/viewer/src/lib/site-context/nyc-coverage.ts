/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { RequestBox } from './request-boxes';

export const NYC_CREDIT = {
  datasetId: '5zhs-2jue',
  text: 'City of New York, Office of Technology and Innovation · Building Footprints (NYC Open Data)',
  licence: 'NYC Open Data · NYC Administrative Code § 23-502(d)',
  termsUrl: 'https://cityofnewyork.github.io/opendatatsm/publicpolicies.html',
  restrictions: ['Approximate massing from reported roof heights. Data supplied as is.'],
  termsVerifiedOn: '2026-12-30',
};

// Conservative service area only. NYC Department of City Planning, Borough Boundaries
// (water areas included), https://data.cityofnewyork.us/d/wh2p-dxnf, 2026-12-30.
// Union at 1e-7 degrees, largest exterior inset 0.0007°, simplified at 0.0005°
// and rounded to 0.0001°. Checked that the rounded polygon lies wholly inside the union.
const LIMITS = [
  [-74.2542, 40.5149], [-74.2454, 40.5208], [-74.2499, 40.5418], [-74.2469, 40.5487],
  [-74.2315, 40.5577], [-74.2183, 40.5563], [-74.2147, 40.5599], [-74.2083, 40.5764],
  [-74.2066, 40.5876], [-74.1988, 40.5974], [-74.1988, 40.6005], [-74.2031, 40.6062],
  [-74.2024, 40.614], [-74.2012, 40.6185], [-74.203, 40.6242], [-74.2016, 40.6306],
  [-74.191, 40.6415], [-74.1854, 40.6454], [-74.1816, 40.6458], [-74.1431, 40.6413],
  [-74.1329, 40.643], [-74.1255, 40.6433], [-74.1099, 40.6473], [-74.0937, 40.6475],
  [-74.0866, 40.6509], [-74.0557, 40.6512], [-74.0523, 40.655], [-74.0357, 40.6815],
  [-74.0256, 40.6996], [-74.0208, 40.7274], [-74.0134, 40.7566], [-73.9627, 40.8267],
  [-73.9522, 40.8518], [-73.9289, 40.8893], [-73.9178, 40.9168], [-73.8595, 40.8998],
  [-73.8548, 40.9062], [-73.8535, 40.9068], [-73.8509, 40.9059], [-73.85, 40.9066],
  [-73.8456, 40.905], [-73.8451, 40.9035], [-73.8419, 40.9035], [-73.8399, 40.8992],
  [-73.8403, 40.8972], [-73.8386, 40.8934], [-73.8227, 40.8887], [-73.8218, 40.8892],
  [-73.822, 40.8903], [-73.778, 40.8784], [-73.7463, 40.871], [-73.755, 40.857],
  [-73.7757, 40.8312], [-73.7796, 40.8115], [-73.7642, 40.7933], [-73.7576, 40.7891],
  [-73.7512, 40.7823], [-73.7023, 40.7521], [-73.7008, 40.7395], [-73.7081, 40.7285],
  [-73.7185, 40.7267], [-73.7259, 40.7247], [-73.731, 40.7224], [-73.7276, 40.71],
  [-73.7263, 40.6796], [-73.7282, 40.6743], [-73.729, 40.663], [-73.7263, 40.6566],
  [-73.7258, 40.6526], [-73.7353, 40.6504], [-73.7418, 40.6475], [-73.743, 40.6401],
  [-73.742, 40.6387], [-73.7437, 40.6386], [-73.7464, 40.6358], [-73.7678, 40.6272],
  [-73.7694, 40.6246], [-73.7671, 40.6144], [-73.7656, 40.6143], [-73.7603, 40.6107],
  [-73.7549, 40.6097], [-73.7479, 40.6114], [-73.7461, 40.6111], [-73.7439, 40.607],
  [-73.7391, 40.6028], [-73.7391, 40.5959], [-73.7384, 40.5937], [-73.7446, 40.5936],
  [-73.748, 40.5922], [-73.7558, 40.5859], [-73.7588, 40.5557], [-73.7693, 40.5344],
  [-73.784, 40.5332], [-73.826, 40.5238], [-73.8549, 40.5127], [-73.8699, 40.5035],
  [-73.8771, 40.5018], [-73.8868, 40.4907], [-73.9499, 40.5262], [-74.0777, 40.5033],
  [-74.228, 40.4781], [-74.2528, 40.488], [-74.258, 40.4972], [-74.2576, 40.5084],
  [-74.2542, 40.5149],
];

/** A city-only response cannot replace the worldwide layer across a municipal border. */
export function nycCovers(bounds: RequestBox): boolean {
  const [west, south, east, north] = bounds;
  // A file can also supply a descriptor. Only send boxes with the viewer's
  // geographic precision and at least its minimum area to the city.
  if (bounds.some(value => value !== Number(value.toFixed(4)))) return false;
  if (!(west >= -74.26 && east <= -73.7 && south >= 40.47 && north <= 40.92)) return false;
  // Whole steps of 0.0001 degrees: subtracting the degrees themselves gives 0.00289999… for 0.0029.
  const [width, height] = [Math.round((east - west) * 10_000), Math.round((north - south) * 10_000)];
  if (width < 30 || height < 29 || width > 150 || height > 120) return false;

  // Crossings to the east of the SW corner determine containment. Reject any
  // boundary segment entering the box, even between four interior corners.
  let inside = false;
  for (let i = 1; i < LIMITS.length; i++) {
    const [x, y] = LIMITS[i - 1], [u, v] = LIMITS[i];
    const low = Math.max(south, Math.min(y, v)), high = Math.min(north, Math.max(y, v));
    if (low > high) continue;
    if (y === v) {
      if (Math.min(x, u) <= east && Math.max(x, u) >= west) return false;
      continue;
    }
    const at = (lat: number) => x + (lat - y) * (u - x) / (v - y);
    const a = at(low), b = at(high);
    if (Math.min(a, b) <= east && Math.max(a, b) >= west) return false;
    if ((y > south) !== (v > south) && at(south) > west) inside = !inside;
  }
  return inside;
}
