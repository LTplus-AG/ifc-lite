/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { exportStudy } from './export.js';
import type { Study } from './types.js';

const fixture: Study = {
  version: 1,
  name: '=Private study',
  created: '2026-12-16T12:00:00.000Z',
  context: {
    snapshot: {
      latitude: 47.34567, longitude: 8.87654, acquired: '2026-12-15T00:00:00.000Z',
      osm: '{"elements":[{"name":"raw-context-secret"}]}', hash: 'a'.repeat(64),
      settings: { radius: 500, terrainRadius: 2000, horizonRadius: 30_000,
        origin: [987654, 2, 3], excluded: ['building-secret'], overrides: { 'override-secret': 25 } },
      terrain: { near: { size: 1, step: 20, heights: [812799] },
        far: { size: 1, step: 100, heights: [812800] }, elevation: 400, attribution: 'Terrain credits' },
    },
    count: 16, estimated: 3, duplicates: 2, observerHeight: 10, horizon: Array<number>(720).fill(0),
  },
  options: { site: { latitude: 47.34567, longitude: 8.87654, zone: 'Europe/Zurich', east: [1, 0, 0], north: [0, 0, 1] },
    year: 2026, month: 0, step: 1, minutes: 10 },
  weather: { station: 'Private station', latitude: 47.45678, longitude: 8.76543, distanceKm: 12, offset: 1, hash: 'weather-secret' },
  faces: [{
    key: 'face-secret', id: 42420, model: 'model-secret', guid: 'guid-secret', name: '+<script>alert(1)</script>',
    origin: [100000, 2000, 3000], u: [1, 0, 0], v: [0, 0, 1], normal: [0, 1, 0],
    width: 3, height: 1, nx: 3, ny: 1, areas: [1, 0.5, 0], triangles: [],
    values: { hours: [2, 8, 100], shadow: [9, 3, 100], total: [10, 40, 100], ac: [1, 4, 100],
      ifcShadow: [3, 1, 0], buildingShadow: [4, 2, 0], terrainShadow: [2, 0, 0] },
  }],
  models: ['model-secret'], fingerprint: 'inputs-secret', metric: 'hours', active: 'face-secret', viewpoint: null,
  spec: { width: 0.5, height: 0.5, watts: 430, count: 1, margin: 0, gap: 0 },
  placements: [{ key: 'face-secret', x: 0.25, y: 0.25, width: 0.5, height: 0.5, energy: 1 }],
  pinned: [], excluded: [],
};

async function capture(
  format: Parameters<typeof exportStudy>[1], identifiers: boolean, comparison?: Study, primary = fixture,
): Promise<{ blob: Blob; filename: string }> {
  let blob: Blob | undefined;
  let filename = '';
  const previous = URL.createObjectURL;
  URL.createObjectURL = (value) => {
    assert.ok(value instanceof Blob);
    blob = value;
    return 'blob:solar-report-test';
  };
  const click = (event: Event) => {
    if (event.target instanceof HTMLAnchorElement) {
      filename = event.target.download;
      event.preventDefault();
    }
  };
  document.addEventListener('click', click);
  try {
    await exportStudy(primary, format, true, identifiers, comparison);
    assert.ok(blob);
    return { blob, filename };
  } finally {
    URL.createObjectURL = previous;
    document.removeEventListener('click', click);
  }
}

test('offline HTML escapes names and draws colored roof cells and module outlines', async () => {
  const { blob } = await capture('html', true, { ...fixture, options: { ...fixture.options, month: 12 } });
  const html = await blob.text();
  assert.match(html, /Scenario B/);
  assert.match(html, /Periods differ/);
  assert.match(html, /Stale snapshot/);
  const doc = new DOMParser().parseFromString(html, 'text/html');
  assert.equal(doc.querySelectorAll('script,link,img').length, 0);
  const map = doc.querySelector('svg');
  assert.ok(map);
  const cells = map.querySelectorAll('rect[fill^="#"]');
  assert.equal(cells.length, 2);
  assert.notEqual(cells[0].getAttribute('fill'), cells[1].getAttribute('fill'));
  assert.equal(map.querySelectorAll('rect[stroke="white"]').length, 1);
  assert.match(doc.body.textContent ?? '', /Mean 4, range 2 to 8/);
  assert.match(doc.body.textContent ?? '', /<script>alert\(1\)<\/script>/);
});

test('HTML maps use per-roof cell size and clip the edge cell (#13855)', async () => {
  const comparison = {
    ...fixture,
    faces: [{ ...fixture.faces[0], width: 5, height: 2, cellSize: 2, areas: [1, 1, 1] }],
  };
  const { blob } = await capture('html', false, comparison);
  const html = await blob.text();
  const doc = new DOMParser().parseFromString(html, 'text/html');
  assert.match(html, /Sampling differs/);
  assert.match(doc.querySelectorAll('article')[1].textContent ?? '', /2 m grid/);
  const cells = doc.querySelectorAll('svg')[1].querySelectorAll('rect[fill^="#"]');
  assert.deepEqual(Array.from(cells, cell =>
    ['x', 'width', 'height'].map(name => cell.getAttribute(name))), [
    ['0', '2', '2'], ['2', '2', '2'], ['4', '1', '2'],
  ]);
});

test('redacted comparisons flag changes to each site input (#13855)', async () => {
  for (const [difference, note] of [
    [{ latitude: 52.12345 }, /Site coordinates differ/],
    [{ longitude: 19.12345 }, /Site coordinates differ/],
    [{ zone: 'America/Denver' }, /Site time zones differ/],
  ] as const) {
    const comparison = { ...fixture, options: {
      ...fixture.options, site: { ...fixture.options.site, ...difference },
    } };
    const { blob } = await capture('json', false, comparison);
    const content = await blob.text();
    const notes = JSON.parse(content).comparison;
    assert.equal(notes.length, 2);
    assert.ok(notes.includes('Input fingerprints cannot be verified.'));
    assert.match(content, note);
    assert.doesNotMatch(content, /52\.12345|19\.12345|Denver|Zurich/);
  }
});

test('CSV has safe spreadsheet text, area-weighted summaries, and only covered cells', async () => {
  const { blob } = await capture('csv', true);
  assert.deepEqual([...new Uint8Array(await blob.arrayBuffer()).subarray(0, 3)], [239, 187, 191]);
  const csv = await blob.text();
  assert.match(csv, /Scenario A,metadata,,Name,Scenario A — =Private study/);
  assert.match(csv, /Scenario A,roof mean,1,'\+<script>alert\(1\)<\/script>,,,,1\.5,4,7,,,20,2/);
  assert.match(csv, /Scenario A,cell,1,,,1,0,0\.5,8,3,,,40,4,1,2,0/);
  assert.equal([...csv.matchAll(/^Scenario A,cell,/gm)].length, 2);
});

test('private exports redact both scenarios and preserve roof-to-panel links in versioned JSON', async () => {
  for (const format of ['json', 'html', 'csv'] as const) {
    const { blob, filename } = await capture(format, false, { ...fixture, context: undefined });
    assert.equal(filename, `Solar study.${format}`);
    const content = await blob.text();
    assert.doesNotMatch(content, /Private study|Private station|47\.34567|8\.87654|47\.45678|8\.76543|Zurich|secret|42420|alert\(1\)/);
    assert.doesNotMatch(content, /a{64}|987654|812799|812800/);
    assert.match(content, /© OpenStreetMap contributors/);
    assert.match(content, /Terrain credits/);
    assert.doesNotMatch(content, /Mapzen/);
    assert.match(content, /https:\/\/www\.openstreetmap\.org\/copyright/);
    assert.match(content, /Surroundings context is missing from one scenario/);
    assert.match(content, /No surroundings snapshot was included/);
    if (format === 'json') {
      const json = JSON.parse(content);
      assert.equal(json.version, 1);
      assert.equal(json.stale, true);
      assert.equal(json.scenarios.length, 2);
      const [scenario] = json.scenarios;
      assert.equal(scenario.placements[0].roof, scenario.roofs[0].roof);
      assert.equal(scenario.roofs[0].summaries.hours.mean, 4);
      assert.deepEqual(scenario.roofs[0].areas, [1, 0.5, 0]);
      assert.equal(scenario.totals.energyKWh, 1);
      assert.deepEqual(scenario.roofs[0].values.buildingShadow, [4, 2, 0]);
      assert.deepEqual(scenario.context.settings, { radius: 500, terrainRadius: 2000,
        horizonRadius: 30_000, exclusions: 1, heightOverrides: 1 });
    }
  }
});

test('identified JSON includes context provenance and comparisons without the raw inputs', async () => {
  const comparison = structuredClone(fixture);
  assert.ok(comparison.context);
  comparison.context.snapshot.hash = 'b'.repeat(64);
  comparison.context.snapshot.settings.radius = 600;
  const { blob } = await capture('json', true, comparison);
  const content = await blob.text();
  assert.match(content, /Surroundings inputs differ/);
  assert.match(content, /Surroundings settings differ/);
  assert.doesNotMatch(content, /raw-context-secret|building-secret|override-secret|812799|812800/);
  const { context } = JSON.parse(content).scenarios[0];
  assert.equal(context.hash, 'a'.repeat(64));
  assert.equal(context.acquired, '2026-12-15T00:00:00.000Z');
  assert.equal(context.estimated, 3);
  assert.deepEqual(context.terrain, { nearStep: 20, farStep: 100, attribution: 'Terrain credits' });
});

test('PDF opens as a printable document with a roof map and comparison', async () => {
  const { blob } = await capture('pdf', false, fixture);
  assert.equal(blob.type, 'application/pdf');
  const require = createRequire(import.meta.url);
  const reader = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = reader.getDocument({
    data: new Uint8Array(await blob.arrayBuffer()),
    standardFontDataUrl: `${join(dirname(require.resolve('pdfjs-dist/package.json')), 'standard_fonts')}/`,
    stopAtErrors: true,
  });
  try {
    const pdf = await task.promise;
    assert.equal(pdf.numPages, 3);
    const page = await pdf.getPage(2);
    const text = (await page.getTextContent()).items.flatMap(item => 'str' in item ? [item.str] : []).join(' ');
    assert.match(text, /Scenario A.*Mean 4.*Scale: 2 to 8/);
    assert.match(text, /© OpenStreetMap contributors/);
    assert.match(text, /Terrain credits/);
    assert.match(text, /Terrain shadow \(h\) mean/);
    assert.doesNotMatch(text, /Private|47\.34567|secret/);
    const operators = await page.getOperatorList();
    assert.ok(operators.fnArray.filter(operator => operator === reader.OPS.constructPath).length >= 4);
  } finally {
    await task.destroy();
  }
});

test('oversized grids fail before exporting', async () => {
  const invalid = { ...fixture.faces[0], nx: 1_000_001 };
  await assert.rejects(exportStudy({ ...fixture, faces: [invalid] }, 'json', false, true), /export limit/);
});

test('#13855 identified reports preserve the distinguishing suffix of long fingerprints', async () => {
  const fingerprint = 'a'.repeat(260) + 'unique-suffix';
  for (const format of ['json', 'csv', 'html'] as const) {
    const { blob } = await capture(format, true, { ...fixture, fingerprint });
    assert.ok((await blob.text()).includes(fingerprint));
  }
});

test('#13855 wrapped roof headings stay on the same PDF page as their map and extent', async () => {
  const faces = Array.from({ length: 6 }, (_, index) => ({
    ...fixture.faces[0], key: 'long-' + index, name: 'Roof' + index + (index % 2 ? ' 東京 ' : ' 北京 ') + 'W'.repeat(240) + 'EndMark' + index,
    height: 1 + index * 0.1,
  }));
  const { blob } = await capture('pdf', true, { ...fixture, faces, fingerprint: 'a'.repeat(300) + 'suffix' });
  const reader = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const require = createRequire(import.meta.url);
  const task = reader.getDocument({
    data: new Uint8Array(await blob.arrayBuffer()),
    standardFontDataUrl: `${join(dirname(require.resolve('pdfjs-dist/package.json')), 'standard_fonts')}/`,
  });
  try {
    const pdf = await task.promise;
    const pages: string[] = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      pages.push((await page.getTextContent()).items.flatMap(item => 'str' in item ? [item.str] : []).join(' '));
    }
    assert.match(pages.join(''), /U\+6771/);
    assert.match(pages.join(''), /U\+5317/);
    assert.ok(pages.join('').replaceAll(' ', '').includes('a'.repeat(300) + 'suffix'));
    for (const [i, face] of faces.entries()) {
      const page = pages.find(text => text.includes('Roof' + i));
      assert.ok(pages.join('').replaceAll(' ', '').includes('EndMark' + i));
      assert.ok(page?.includes('Extent: 3 × ' + face.height + ' m'));
    }
  } finally { await task.destroy(); }
});

test('#13855 a rotated site has distinct metadata and a redacted comparison warning', async () => {
  const site: Study['options']['site'] = {...fixture.options.site,east:[0,0,1],north:[-1,0,0]};
  const study = {...fixture,options:{...fixture.options,site}};
  const identified = await capture('json',true,study);
  assert.deepEqual(JSON.parse(await identified.blob.text()).scenarios[1].options.site, site);
  const redacted = await capture('html',false,study);
  assert.match(await redacted.blob.text(), /Site orientations differ/);
});

test('#13855 identified reports preserve long keys and site provenance', async () => {
  const other = structuredClone(fixture);
  const key = 'r'.repeat(240) + '-second';
  other.faces[0].key = other.active = other.placements[0].key = key;
  other.options.site = { ...other.options.site, assumed: true, projected: false };
  const scenario = JSON.parse(await (await capture('json', true, other)).blob.text()).scenarios[1];
  assert.equal(scenario.roofs[0].key, key);
  assert.equal(scenario.options.site.assumed, true);
  assert.equal(scenario.options.site.projected, false);
  const csv = await (await capture('csv', true, other)).blob.text();
  assert.ok(csv.includes(key) && csv.includes('assumed site'));
});

test('#13855 identified JSON retains distinct long model names', async () => {
  const other = structuredClone(fixture);
  other.models = ['a', 'b'].map(suffix => 'm'.repeat(240) + suffix + '.ifc');
  const json = JSON.parse(await (await capture('json', true, other)).blob.text());
  assert.deepEqual(json.scenarios[1].models, other.models);
});

test('#13855 reports changed grid spacing even on different roofs', async () => {
  const other = { ...fixture, faces: [{ ...fixture.faces[0], key: 'other', cellSize: 2 }] };
  const { blob } = await capture('html', false, other);
  assert.match(await blob.text(), /Sampling differs/);
});

test('#13855 weather comparison detects an offset change with the same fingerprint', async () => {
  const other = structuredClone(fixture);
  assert.ok(other.weather);
  other.weather.offset += 1;
  assert.match(await (await capture('html', false, other)).blob.text(), /Weather inputs differ/);
  assert.doesNotMatch(await (await capture('html', false, fixture)).blob.text(), /Weather inputs differ/);
});

test('#13855 identified roof headings retain distinct suffixes beyond character 240', async () => {
  const faces = ['East', 'West'].map(suffix => ({
    ...fixture.faces[0], key: suffix, name: 'A'.repeat(240) + suffix,
  }));
  const html = await (await capture('html', true, { ...fixture, faces })).blob.text();
  for (const face of faces) assert.ok(html.includes(face.name));
});

test('#13855 comparison ignores runtime IDs but detects changes in placement or content', async () => {
  const binding = (frame: string, entries: string[][]) => JSON.stringify([frame, entries]);
  const original = binding('site', [['a', 'one'], ['b', 'two']]);
  const reload = binding('site', [['x', 'two'], ['y', 'one']]);
  const changed = binding('site', [['x', 'two'], ['y', 'three']]);
  const moved = binding('other', [['a', 'one'], ['b', 'two']]);
  for (const fingerprint of [original, reload, changed, moved]) {
    const { blob } = await capture('html', false, { ...fixture, fingerprint }, { ...fixture, fingerprint: original });
    const html = await blob.text();
    assert.doesNotMatch(html, /Input fingerprints cannot be verified/);
    assert.equal(html.includes('Input fingerprints differ.'), fingerprint === changed || fingerprint === moved);
  }
});

test('#13855 unknown inputs and swapped receiver grids warn after reloading', async () => {
  const pair = (step: number) => ({ ...fixture, fingerprint: '', faces: [1,2].map(i => ({
    ...fixture.faces[0], guid: String(i), key: step + '-' + i, cellSize: step === i ? 1 : 2,
  })) });
  const { blob } = await capture('html', false, pair(1), pair(2));
  const html = await blob.text();
  assert.match(html, /Input fingerprints cannot be verified/);
  assert.match(html, /Sampling differs/);
});

test('#13855 identified weather hashes retain their suffix', async () => {
  const hash = 'w'.repeat(240) + 'suffix';
  const station = 's'.repeat(240) + 'suffix';
  const study = { ...fixture, weather: { ...fixture.weather!, hash, station } };
  for (const format of ['json','csv','html'] as const) {
    const { blob } = await capture(format, true, study);
    assert.ok((await blob.text()).includes(hash), format);
    assert.ok((await blob.text()).includes(station), format);
  }
});

test('#13855 changes to station provenance warn even for the same hash', async () => {
  for (const change of [{station:'Alternate'}, {latitude:12.34}, {longitude:42.35}, {distanceKm:55.5}]) {
    const { blob } = await capture('html', false, { ...fixture, weather: { ...fixture.weather!, ...change } });
    assert.match(await blob.text(), /Weather inputs differ/);
  }
});

test('#13855 mixed sampling follows each owning model across reloads', async () => {
  const pair = (prefix: string, swapped: boolean) => ({
    ...fixture,
    fingerprint: JSON.stringify(['site', [[prefix+'a','one'],[prefix+'b','two']]]),
    faces: ['a','b'].map((suffix, i) => ({
      ...fixture.faces[0], model: prefix + suffix, key: prefix === 'new' ? ['oldb', 'olda'][i] : prefix + suffix,
      cellSize: swapped ? 2 - i : i + 1,
    })),
  });
  for (const swapped of [false, true]) {
    for (const prefix of ['new', 'fresh']) {
      const { blob } = await capture('html', false, pair(prefix, swapped), pair('old', false));
      assert.equal((await blob.text()).includes('Sampling differs.'), swapped);
    }
  }
});

test('#13855 unavailable panel energy is omitted from both placement lists', async () => {
  const other = { ...fixture, weather: undefined, pinned: fixture.placements };
  const [measured, unavailable] = JSON.parse(await (await capture('json', true, other)).blob.text()).scenarios;
  assert.equal(measured.placements[0].energy, 1);
  assert.equal(unavailable.placements[0].energy, undefined);
  assert.equal(unavailable.pinned[0].energy, undefined);
  assert.equal(unavailable.totals.energyKWh, undefined);
  assert.deepEqual(measured.roofs[0].values.ac, [1, 4, 100]);
  for (const key of ['ac', 'total']) {
    assert.equal(unavailable.roofs[0].values[key], undefined);
    assert.equal(unavailable.roofs[0].summaries[key], undefined);
  }
  assert.deepEqual(unavailable.roofs[0].values.hours, [2, 8, 100]);
});

test('#13855 mixed sampling follows coplanar faces of different extents', async () => {
  const pair = (swap: boolean) => ({ ...fixture, faces: [1, 2].map(width => ({
    ...fixture.faces[0], width, key: String(width), cellSize: swap ? 3 - width : width,
  })) });
  const { blob } = await capture('html', false, pair(true), pair(false));
  assert.match(await blob.text(), /Sampling differs/);
});

test('#13855 snapshot location changes warn even with identical hashes and redaction', async () => {
  for (const axis of ['latitude', 'longitude'] as const) {
    const other = structuredClone(fixture);
    assert.ok(other.context);
    other.context.snapshot[axis] += 0.01;
    const { blob } = await capture('html', false, other);
    assert.match(await blob.text(), /Surroundings inputs differ/);
  }
});

test('#13855 identified placements can be mapped into the viewer frame', async () => {
  for (const identified of [true, false]) {
    const { blob } = await capture('json', identified);
    const [scenario] = JSON.parse(await blob.text()).scenarios;
    const roof = scenario.roofs[0];
    assert.equal(scenario.placements[0].roof, roof.roof);
    for (const key of ['origin', 'u', 'v'] as const) {
      assert.deepEqual(roof[key], identified ? fixture.faces[0][key] : undefined);
    }
  }
});

test('#13855 same-hash comparisons account for terrain elevation and both grids', async () => {
  for (const key of ['elevation', 'near', 'far'] as const) {
    const other = structuredClone(fixture);
    assert.ok(other.context);
    const terrain = other.context.snapshot.terrain;
    if (key === 'elevation') terrain.elevation++;
    else terrain[key].heights[0]++;
    const { blob } = await capture('html', false, other);
    assert.match(await blob.text(), /Surroundings inputs differ/);
  }
});

test('#13855 exclusions compare as sets in both directions', async () => {
  const a = structuredClone(fixture);
  const b = structuredClone(fixture);
  assert.ok(a.context && b.context);
  a.context.snapshot.settings.excluded = ['a', 'a'];
  b.context.snapshot.settings.excluded = ['a', 'b'];
  for (const [left, right] of [[a, b], [b, a]]) {
    const { blob } = await capture('html', false, left, right);
    assert.match(await blob.text(), /Surroundings settings differ/);
  }
  b.context.snapshot.settings.excluded = ['a'];
  const report = JSON.parse(await (await capture('json', false, a, b)).blob.text());
  for (const scenario of report.scenarios) assert.equal(scenario.context.settings.exclusions, 1);
  const { blob } = await capture('html', false, a, b);
  assert.doesNotMatch(await blob.text(), /Surroundings settings differ/);
});

test('#13855 comparisons detect a single changed horizon bin and JSON preserves it', async () => {
  const other = structuredClone(fixture);
  assert.ok(other.context);
  other.context.horizon[359]++;
  for (const format of ['html', 'csv', 'json'] as const) {
    const { blob } = await capture(format, false, other);
    const content = await blob.text();
    assert.match(content, /Surroundings inputs differ/);
    if (format === 'json') assert.deepEqual(JSON.parse(content).scenarios[1].context.horizon, other.context.horizon);
  }
});

test('#13855 sampling distinguishes coplanar triangles with equal bounds', async () => {
  const pair = (swap: boolean) => ({ ...fixture, faces: [[0,0, 3,0, 0,1], [3,1, 0,1, 3,0]].map((triangles, i) => ({
    ...fixture.faces[0], triangles, key: String(i), cellSize: swap ? 2 - i : i + 1,
  })) });
  const { blob } = await capture('html', false, pair(true), pair(false));
  assert.match(await blob.text(), /Sampling differs/);
});

test('#13855 corrupt areas cannot be exported as empty roof cells', async () => {
  const sparse = { ...fixture.faces[0], areas: Array<number>(3) };
  await assert.rejects(exportStudy({ ...fixture, faces: [sparse] }, 'json', false, true), /invalid grid/);
  for (const area of [NaN, Infinity, -1]) {
    const face = { ...fixture.faces[0], areas: [1, area, 0] };
    await assert.rejects(exportStudy({ ...fixture, faces: [face] }, 'json', false, true), /invalid grid/);
  }
});

test('#13855 export rejects corrupt required and optional metric cells', async () => {
  const original = fixture.faces[0];
  for (const grid of [[NaN, 8, 100], [2, Infinity, 100], Array<number>(3)]) {
    for (const key of ['hours', 'shadow', 'ac', 'terrainShadow']) {
      const face = { ...original, values: { ...original.values, [key]: grid } };
      await assert.rejects(exportStudy({ ...fixture, faces: [face] }, 'json', false, true), /invalid grid/);
    }
  }
});

test('#13855 JSON rejects nonfinite panel energy and overflowed totals', async () => {
  const invalid = { ...fixture.placements[0], energy: NaN };
  const huge = { ...invalid, energy: Number.MAX_VALUE };
  for (const change of [{ placements: [invalid] }, { pinned: [invalid] }, { placements: [huge, huge] }]) {
    await assert.rejects(exportStudy({ ...fixture, ...change }, 'json', false, true), /invalid panel/);
  }
});

test('#13855 identical malformed fingerprints cannot establish matching inputs', async () => {
  const { blob } = await capture('html', false, fixture, fixture);
  assert.match(await blob.text(), /Input fingerprints cannot be verified/);
});

test('#14186 CSV preserves signed text values with apostrophe guard', async () => {
  const signed = { ...fixture, faces: [{ ...fixture.faces[0], name: '-007' }] };
  const csv = await (await capture('csv', true, undefined, signed)).blob.text();
  assert.match(csv, /Scenario A,roof mean,1,'-007,,,,1\.5,4,7,,,20,2/);
});

test('#14186 redacted comparisons flag changed participating models without leaking names', async () => {
  const binding = (entries: string[][], participants?: string[]) =>
    JSON.stringify(participants ? ['site', entries, participants] : ['site', entries]);
  const both: Study = { ...fixture, fingerprint: binding([['a', 'roof'], ['b', 'blocker']]), models: ['Roof.ifc', 'Blocker.ifc'] };
  const roofOnly: Study = { ...fixture, fingerprint: binding([['a', 'roof']]), models: ['Roof.ifc'] };
  const scopedRoof: Study = { ...fixture, fingerprint: binding([['a', 'roof'], ['b', 'blocker']], ['a']), models: ['Roof.ifc'] };
  const sameBindingDifferentModels: Study = { ...both, models: ['Roof.ifc'] };
  for (const comparison of [roofOnly, scopedRoof, sameBindingDifferentModels]) {
    const html = await (await capture('html', false, comparison, both)).blob.text();
    assert.match(html, /Input fingerprints differ\./);
    assert.doesNotMatch(html, /Roof\.ifc|Blocker\.ifc/);
  }
  const sameNameA: Study = { ...fixture, fingerprint: binding([['a', 'sig-a'], ['b', 'sig-b']], ['a']), models: ['Model.ifc'] };
  const sameNameB: Study = { ...fixture, fingerprint: binding([['a', 'sig-a'], ['b', 'sig-b']], ['b']), models: ['Model.ifc'] };
  const sameNameHtml = await (await capture('html', false, sameNameB, sameNameA)).blob.text();
  assert.match(sameNameHtml, /Input fingerprints differ\./);
  assert.doesNotMatch(sameNameHtml, /Model\.ifc/);

  const reloadedScoped: Study = { ...fixture, fingerprint: binding([['x', 'roof'], ['y', 'blocker']], ['x']), models: ['Roof.ifc'] };
  const reloadedHtml = await (await capture('html', false, reloadedScoped, scopedRoof)).blob.text();
  assert.doesNotMatch(reloadedHtml, /Input fingerprints differ\.|Input fingerprints cannot be verified\./);
});
