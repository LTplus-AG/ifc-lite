/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Opt-in smoke test against the LIVE Swiss services. Not run in CI.
 *
 *   pnpm --filter @ifc-lite/geodata-ch build
 *   pnpm --filter @ifc-lite/geodata-ch smoke:live
 *
 * About 70 requests at the client's default 5 requests/second per host, plus
 * the WMS and WMTS capabilities documents, fetched directly (not counted).
 * Exits non-zero on the first failed expectation.
 */

import { createSwissGeodata, VECTOR_LAYERS } from '../dist/index.js';
import { capabilitiesLayers, serviceProblems } from './capabilities.mjs';

const geo = createSwissGeodata();
const results = [];

async function step(name, fn) {
  const t0 = Date.now();
  try {
    const detail = await fn();
    results.push({ name, ok: true, ms: Date.now() - t0, detail });
    console.log(`ok   ${name} (${Date.now() - t0} ms) ${detail}`);
  } catch (err) {
    results.push({ name, ok: false, ms: Date.now() - t0, detail: String(err) });
    console.log(`FAIL ${name}: ${err instanceof Error ? err.stack : String(err)}`);
  }
}

function expect(cond, msg) {
  if (!cond) throw new Error(msg);
}

let point;
let egrid;
await step('geocode "Bundesplatz 3, Bern"', async () => {
  const r = await geo.geocode('Bundesplatz 3, Bern', { limit: 3 });
  const c = r.candidates[0];
  expect(c && Math.abs(c.x - 2_600_423) < 50 && Math.abs(c.y - 1_199_521) < 50, `unexpected ${JSON.stringify(c)}`);
  point = c;
  return `${c.label} → E ${c.x.toFixed(1)} N ${c.y.toFixed(1)}`;
});

await step('parcels at the address point', async () => {
  const ps = await geo.parcelsAtPoint(point.x, point.y);
  expect(ps.length > 0, 'no parcel at point');
  egrid = ps[0].egrid;
  return ps.map((p) => `${p.egrid} ${p.canton} #${p.number} ${p.computedArea.toFixed(0)} m²`).join('; ');
});

await step('parcel by EGRID', async () => {
  const p = await geo.parcelById(egrid);
  expect(p && p.egrid === egrid && p.geometry.coordinates.length > 0, 'EGRID lookup failed');
  return `${p.egrid} ${p.geometry.type} ${p.computedArea.toFixed(1)} m², source ${p.sourceLayer}`;
});

await step('ÖREB extract for the parcel', async () => {
  const r = await geo.oerebExtract(egrid);
  expect(r && r.urls.json.startsWith('https://'), 'no extract reference');
  return `${r.source} ${r.canton} ${r.urls.json}`;
});

const box = { minX: 2_600_300, minY: 1_199_400, maxX: 2_600_700, maxY: 1_199_800 };
await step('terrain 400 m box at 2 m (2 m product)', async () => {
  const g = await geo.elevationGrid(box, { resolution: 2 });
  const vals = Array.from(g.values).filter((v) => !Number.isNaN(v));
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  expect(g.noDataCount === 0 && min > 450 && max < 600, `implausible heights ${min}..${max}, nodata ${g.noDataCount}`);
  return `${g.width}×${g.height}, ${min.toFixed(2)}–${max.toFixed(2)} m ${g.verticalCrs}, sources ${g.sources.map((s) => s.id).join(',')}`;
});

await step('terrain across a tile seam at 0.5 m vs 1 m', async () => {
  // Nodes on 0.5 m source-pixel centres: each 1 m node then lands on a 1 m overview sample (the upper-left
  // source pixel of its block) and each 0.5 m node on a source pixel, so shared nodes must match exactly.
  // A misregistered level or tile shows at full size: the half-pixel overview shift was 1.6 m here (#13371).
  const seam = { minX: 2_600_980.25, minY: 1_199_489.75, maxX: 2_601_020.25, maxY: 1_199_509.75 };
  const fine = await geo.elevationGrid(seam, { resolution: 0.5 });
  const coarse = await geo.elevationGrid(seam, { resolution: 1 });
  expect(fine.noDataCount === 0 && coarse.noDataCount === 0, 'NaN at the seam');
  expect(
    fine.sources.length === 2 &&
      coarse.sources.length === 2 &&
      fine.sources.every((s) => s.gsd === 0.5) &&
      coarse.sources.every((s) => s.gsd === 1),
    `expected 2 tiles at 0.5 m / 1 m, got ${JSON.stringify(fine.sources.map((s) => s.gsd))} / ${JSON.stringify(coarse.sources.map((s) => s.gsd))}`,
  );
  let maxDiff = 0;
  for (let r = 0; r < coarse.height; r++)
    for (let c = 0; c < coarse.width; c++)
      maxDiff = Math.max(maxDiff, Math.abs(coarse.values[r * coarse.width + c] - fine.values[2 * r * fine.width + 2 * c]));
  expect(maxDiff < 0.001, `grids disagree by ${maxDiff.toFixed(3)} m at shared nodes across the seam`);
  return `levels ${fine.sources[0].gsd} m / ${coarse.sources[0].gsd} m, max |Δ| at shared nodes ${maxDiff.toFixed(3)} m`;
});

await step('terrain across a tile seam at 2 m vs 4 m (2 m product and its overview)', async () => {
  // As above for the 2 m product: nodes on 2 m pixel centres, so each 4 m node lands on an overview sample.
  const seam = { minX: 2_600_961, minY: 1_199_467, maxX: 2_601_041, maxY: 1_199_507 };
  const fine = await geo.elevationGrid(seam, { resolution: 2 });
  const coarse = await geo.elevationGrid(seam, { resolution: 4 });
  expect(fine.noDataCount === 0 && coarse.noDataCount === 0, 'NaN at the seam');
  expect(
    fine.sources.length === 2 &&
      coarse.sources.length === 2 &&
      fine.sources.every((s) => s.gsd === 2) &&
      coarse.sources.every((s) => s.gsd === 4),
    `expected 2 tiles at 2 m / 4 m, got ${JSON.stringify(fine.sources.map((s) => s.gsd))} / ${JSON.stringify(coarse.sources.map((s) => s.gsd))}`,
  );
  let maxDiff = 0;
  for (let r = 0; r < coarse.height; r++)
    for (let c = 0; c < coarse.width; c++)
      maxDiff = Math.max(maxDiff, Math.abs(coarse.values[r * coarse.width + c] - fine.values[2 * r * fine.width + 2 * c]));
  expect(maxDiff < 0.001, `grids disagree by ${maxDiff.toFixed(3)} m at shared nodes across the seam`);
  return `levels ${fine.sources[0].gsd} m / ${coarse.sources[0].gsd} m, max |Δ| at shared nodes ${maxDiff.toFixed(3)} m`;
});

await step('terrain vs the official point height service', async () => {
  const g = await geo.elevationGrid({ minX: 2_600_400, minY: 1_199_500, maxX: 2_600_410, maxY: 1_199_510 }, { resolution: 0.5 });
  const res = await fetch('https://api3.geo.admin.ch/rest/services/height?easting=2600400&northing=1199510&sr=2056', {
    headers: { 'User-Agent': 'ifc-lite-geodata-ch' },
  });
  const ref = Number((await res.json()).height);
  const ours = g.values[0];
  expect(Math.abs(ours - ref) < 0.5, `grid ${ours} vs height service ${ref}`);
  return `grid ${ours.toFixed(2)} m vs height service ${ref.toFixed(2)} m`;
});

await step('swissBUILDINGS3D tiles', async () => {
  const r = await geo.buildingTiles(box);
  expect(r.assets.length > 0, 'no tiles');
  return r.assets.map((a) => `${a.tileId} ${a.format} ${(a.size / 1e6).toFixed(1)} MB ${a.acquired?.slice(0, 4)}`).join('; ');
});

await step('roads in a 1 km box (cell splitting)', async () => {
  const r = await geo.features(VECTOR_LAYERS.roads, { minX: 2_600_000, minY: 1_199_000, maxX: 2_601_000, maxY: 1_200_000 });
  // `truncated` covers both causes: cells still full at the depth limit and a spent request budget.
  expect(r.features.length > 200 && !r.truncated, `${r.features.length} features, truncated ${r.truncated} (${r.truncatedCells.length} capped cells, ${r.unqueriedCells.length} unqueried)`);
  return `${r.features.length} features in ${r.requests} queries, ${r.networkRequests} network requests`;
});

await step('building register points in a polygon', async () => {
  const tri = { type: 'Polygon', coordinates: [[[2_600_300, 1_199_400], [2_600_700, 1_199_400], [2_600_300, 1_199_800], [2_600_300, 1_199_400]]] };
  const r = await geo.features(VECTOR_LAYERS.buildingRegister, tri);
  expect(r.features.length > 0 && !r.truncated, `${r.features.length} GWR entries, truncated ${r.truncated}`);
  return `${r.features.length} GWR entries in ${r.requests} queries`;
});

await step('map layer descriptors match the live capabilities', async () => {
  const layers = geo.mapLayers();
  const docTypes = new Map(layers.flatMap((l) => l.services.map((s) => [s.capabilitiesUrl, s.type])));
  const docs = new Map(
    await Promise.all(
      [...docTypes].map(async ([u, type]) => {
        const res = await fetch(u, { signal: AbortSignal.timeout(30_000) });
        expect(res.ok, `GET ${u} answered HTTP ${res.status}`);
        // A cut-off document throws even when every layer was found: no XML client could read it.
        return [u, capabilitiesLayers(await res.text(), type)];
      }),
    ),
  );
  const problems = layers.flatMap((l) => l.services.flatMap((s) => serviceProblems(l.id, s, docs.get(s.capabilitiesUrl).get(l.id))));
  expect(problems.length === 0, problems.join('; '));
  return `${layers.length} layers match (${docs.size} capabilities documents fetched outside the client)`;
});

await step('Zurich ÖREB WFS zone at a W4 point', async () => {
  const r = await geo.zurichZoningAtPoint(2_681_000, 1_253_000);
  const z = r.zones.find((x) => x.code === 'W4');
  expect(z && z.limits.maxFullStoreys === 4, `unexpected ${JSON.stringify(r.zones.map((x) => [x.code, x.limits]))}`);
  expect(r.noiseSensitivity.length > 0, 'no noise sensitivity level');
  return `${z.code} ${z.name} (${z.municipality}), ${JSON.stringify(z.limits)}, ${r.noiseSensitivity[0].level}`;
});

console.log(`\n${results.filter((r) => r.ok).length}/${results.length} passed, ${geo.requestCount} network requests`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
