/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Real buildings in London, as they are drawn without and with the Environment Agency's surface model.
 * For each one: how far the drawn roof is from the surface that lidar saw inside the outline (median),
 * and over all buildings the median of that. Reads a few MB in ranges, never a whole file.
 */

import { createCrsEngine, projCdnGridLoader, resolveTransformOperation } from '@ifc-lite/geo';
import { contextSnapshotFromFootprintIntermediate, loadEnglandSurface } from '../dist/index.js';
import { samplePolygonGroundElevation } from '../dist/footprint-rings.js';
import { loadEnglandCogTerrain } from '../dist/providers/england-cog.js';
import { readOvertureFootprints } from '../dist/providers/overture.js';

const engine = createCrsEngine({ loaders: { gridFile: projCdnGridLoader() } });
const toWgs = await resolveTransformOperation({
  source: { crs: { name: 'EPSG:27700' }, axisOrder: 'east-north' }, target: { crs: { name: 'EPSG:4326' }, axisOrder: 'east-north' },
  requestedToleranceMetres: 1, accuracyPolicy: 'allow-unestablished', verticalPolicy: 'context-preview-unconverted',
}, engine);
if (toWgs.kind !== 'supported') throw new Error('EPSG:27700 cannot be converted');

/** The outlines without the shared Rust decoder: only the reader's own attributes are needed. */
const parseCityJson = bytes => {
  const { metadata, vertices, CityObjects } = JSON.parse(new TextDecoder().decode(bytes));
  return { version: '2.0', complete: true, metadata, diagnostics: [], features: Object.entries(CityObjects).map(([id, object]) => ({
    id, object_type: object.type, parents: object.parents ?? [], children: object.children ?? [], attributes: object.attributes,
    origin: [...vertices[object.geometry[0].boundaries[0][0][0]].slice(0, 2), 0], mesh: { positions: [], normals: [], indices: [], parts: [] },
  })) };
};
const median = values => {
  const sorted = [...values].sort((a, b) => a - b), middle = (sorted.length - 1) / 2;
  return sorted.length ? (sorted[Math.floor(middle)] + sorted[Math.ceil(middle)]) / 2 : NaN;
};
const round = value => Math.round(value * 100) / 100;
const isInside = (x, y, rings) => rings.reduce((inside, ring) => ring.slice(1).reduce((odd, [bx, by], i) =>
  (ring[i][1] > y) !== (by > y) && x < ring[i][0] + (bx - ring[i][0]) * (y - ring[i][1]) / (by - ring[i][1]) ? !odd : odd, inside), false);

/** Every surface sample inside the outlines. */
function samplesIn(rings, { origin, width, height, values }) {
  const found = [];
  const xs = rings.flat().map(([x]) => x), ys = rings.flat().map(([, y]) => y);
  for (let row = Math.max(0, Math.ceil(origin.y - Math.max(...ys))); row < height && origin.y - row >= Math.min(...ys); row++) {
    for (let col = Math.max(0, Math.ceil(Math.min(...xs) - origin.x)); col < width && origin.x + col <= Math.max(...xs); col++) {
      const value = values[row * width + col];
      if (Number.isFinite(value) && isInside(origin.x + col, origin.y - row, rings)) found.push(value);
    }
  }
  return found;
}

/** The ground as the viewer samples it from the loaded terrain: 12 by 12 heights, straight between them. */
function groundOf({ origin: [west, north], width, height, elevations }) {
  const at = (i, j) => elevations[Math.round((11 - j) / 11 * (height - 1)) * width + Math.round(i / 11 * (width - 1))];
  return (x, y) => {
    const u = (x - west) / (width - 1) * 11, v = (y - (north - height + 1)) / (height - 1) * 11;
    if (u < 0 || v < 0 || u > 11 || v > 11) return null;
    const i = Math.min(10, Math.floor(u)), j = Math.min(10, Math.floor(v)), fx = u - i, fy = v - j;
    const value = (at(i, j) * (1 - fx) + at(i + 1, j) * fx) * (1 - fy) + (at(i, j + 1) * (1 - fx) + at(i + 1, j + 1) * fx) * fy;
    return Number.isFinite(value) ? value : null;
  };
}

async function site(name, e, n) {
  const box = reach => [e - reach, n - reach, e + reach, n + reach];
  const bounds = box(250);
  const corners = [[0, 1], [0, 3], [2, 1], [2, 3]].map(([i, j]) => toWgs.transform([bounds[i], bounds[j], 0]));
  const [lons, lats] = [0, 1].map(axis => corners.map(corner => corner[axis]));
  const start = performance.now();
  const timed = loadEnglandSurface({ bounds }).then(surface => ({ surface, ms: Math.round(performance.now() - start) }));
  const [terrain, { surface, ms }, larger, outlines] = await Promise.all([
    loadEnglandCogTerrain({ bounds }), timed, loadEnglandSurface({ bounds: box(559) }),
    readOvertureFootprints({ bounds: [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)], parseCityJson }),
  ]);
  if (terrain.kind !== 'grid') throw new Error(`${name}: ${terrain.message}`);
  const ground = groundOf(terrain.grid);
  const indexOf = new Map(outlines.model.features.map(({ id }, index) => [id, index]));

  const drawn = async measured => {
    const parts = new Map();
    const snapshot = await contextSnapshotFromFootprintIntermediate(outlines.model, { id: 'overture', name: 'overture' }, 'EPSG:27700', {
      mode: 'estimated', sampleGroundElevation: ground, ...(measured ? { surface } : {}),
      extrude: json => JSON.stringify(JSON.parse(json).map(({ id, rings, height }) => {
        // The library shortens the names of the parts of one outline.
        const index = indexOf.get(id) ?? Number(/^f(\d+)#/.exec(id)[1]);
        parts.set(index, [...parts.get(index) ?? [], { rings, roof: samplePolygonGroundElevation(rings[0], ground) + height.height_m }]);
        const estimated = height.kind === 'estimated';
        return { id, origin: [...rings[0][0], 0], positions: [0, 0, 0, 1, 0, 0, 0, 1, height.height_m], normals: [0, 0, 1, 0, 0, 1, 0, 0, 1], indices: [0, 1, 2],
          parts: [{ name: 'wall', first_index: 0, index_count: 3 }], estimated, height_provenance: estimated ? 'estimated-massing' : 'source-attribute-relative', height_m: height.height_m, min_height_m: height.min_height_m ?? 0 };
      })),
    }, engine);
    const [{ features, issues }] = snapshot.layers;
    // A building drawn by its parts counts once, with the samples of all of them.
    const buildings = new Map(), outlinesOff = [], open = [];
    features.forEach((feature, index) => {
      const attributes = feature.attributes.FootprintPreview.Attributes;
      if (!attributes.height_provenance || !parts.has(index)) return;
      const off = parts.get(index).flatMap(({ rings, roof }) => samplesIn(rings, surface.grid).map(sample => Math.abs(sample - roof)));
      if (!off.length) return;
      outlinesOff.push(median(off));
      if (attributes.height_provenance !== 'source-attribute-relative') open.push(median(off));
      const building = feature.parentSourceObjectIds[0] ?? feature.sourceObjectId;
      buildings.set(building, [...buildings.get(building) ?? [], ...off]);
    });
    return {
      buildings: buildings.size, medianOffPerBuilding: round(median([...buildings.values()].map(median))),
      outlines: outlinesOff.length, medianOffPerOutline: round(median(outlinesOff)), withoutStatedHeight: open.length, medianOffWithoutStatedHeight: round(median(open)),
      ...(measured ? { said: issues.find(({ code }) => code === 'building-heights-measured')?.message } : {}),
    };
  };
  const transfer = ({ source: { provenance }, gaps, grid }) => ({ side: grid.width, requests: provenance.requests, megabytes: round(provenance.rangeBytes / 1e6), gaps });
  return { name, release: outlines.release, terrain: terrain.coverage, before: await drawn(false), after: await drawn(true),
    download: { radius200: { ...transfer(surface), ms }, radius500: transfer(larger) } };
}

console.log(JSON.stringify({ date: new Date() }));
for (const [name, e, n] of [['Westminster', 530000, 179700], ['Clapham', 529100, 174600], ['Canary Wharf', 537500, 180300]]) {
  const result = await site(name, e, n);
  console.log(JSON.stringify(result, null, 1));
  if (!(result.after.medianOffWithoutStatedHeight < result.before.medianOffWithoutStatedHeight)) throw new Error(`${name}: measuring did not help`);
}
