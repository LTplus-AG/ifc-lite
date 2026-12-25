/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */


import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, test } from 'node:test';
import { initSync } from '@ifc-lite/wasm/solar';
import { IDBFactory } from 'fake-indexeddb';
import { resolve as translate } from '@/i18n/registry';
import { useViewerStore } from '@/store';
import { emptySurroundings, installSolarWorker } from '@/test/solar-worker-fixture';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { deleteStudy, listStudies, loadStudy, modelFingerprint, rebindStudy, saveStudy } from './library';
import { normaliseOsm } from './surroundings';
import type { Study } from './types';

initSync({ module: readFileSync(new URL('ifc-lite-solar_bg.wasm', import.meta.resolve('@ifc-lite/wasm/solar'))) });
const initial = useViewerStore.getInitialState();
let restoreWorker: () => void;
const originalIndexedDB = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');

beforeEach(() => {
  restoreWorker = installSolarWorker();
  useViewerStore.setState(fixtureModels(roof('roof-original')));
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: new IDBFactory() });
});

afterEach(() => {
  restoreWorker();
  if (originalIndexedDB) Object.defineProperty(globalThis, 'indexedDB', originalIndexedDB);
  else Reflect.deleteProperty(globalThis, 'indexedDB');
  useViewerStore.setState(initial, true);
});

function study(): Study {
  const panel = { key: 'roof-face', x: 0, y: 0, width: 1, height: 1, energy: 42 };
  const site = { latitude: 47, longitude: 8, east: [1, 0, 0], north: [0, 0, -1],
    zone: 'Europe/Zurich', assumed: false, projected: true } satisfies import('./host').ResolvedSite;
  return {
    version: 1, name: 'Annual', created: '2026-01-01T00:00:00.000Z', fingerprint: modelFingerprint(),
    options: { year: 2026, month: 0, step: 1, minutes: 30, site },
    faces: [{
      key: panel.key, id: 7, model: 'roof-original', guid: 'roof-guid', name: 'Roof',
      origin: [0, 0, 0], u: [1, 0, 0], v: [0, 0, -1], normal: [0, 1, 0],
      width: 1, height: 1, nx: 1, ny: 1, areas: [1], triangles: [0, 0, 1, 0, 0, 1],
      values: { hours: [42], shadow: [15] },
    }],
    models: ['Roof.ifc'], spec: { width: 1, height: 1, watts: 430, count: 1, margin: 0, gap: 0 },
    placements: [panel], pinned: [panel], excluded: [], metric: 'hours', active: panel.key, viewpoint: null,
  };
}

/** Write a record past `saveStudy`, as an older or different program could have. */
async function store(record: { name: string }): Promise<void> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open('ifc-lite-solar-analysis', 1);
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('studies', 'readwrite');
      tx.objectStore('studies').put(record, record.name);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

test('local study storage snapshots data, replaces by name and deletes', async () => {
  const draft = study();
  await assert.rejects(saveStudy({ ...draft, fingerprint: 'malformed' }), /Invalid solar study/); // #13855
  const pending = saveStudy(draft);
  draft.faces[0].values.hours[0] = 100;
  await pending;
  assert.deepEqual(await listStudies(), ['Annual']);
  assert.deepEqual(await loadStudy('Annual'), study());
  await saveStudy(draft);
  assert.deepEqual(await loadStudy('Annual'), draft);
  await deleteStudy('Annual');
  assert.deepEqual(await listStudies(), []);
  await assert.rejects(loadStudy('Annual'), /not found/);
});

test('invalid solar grids and corrupt stored records are rejected', async () => {
  const draft = study();
  await saveStudy(draft);
  draft.faces[0].areas = [-1]; // #13855
  await assert.rejects(saveStudy(draft), /Invalid solar study/);
  draft.faces[0].areas = Array<number>(1);
  await assert.rejects(saveStudy(draft), /Invalid solar study/);
  assert.deepEqual(await loadStudy('Annual'), study());

  // #13855 Read records written outside saveStudy through the same validation.
  for (const record of [{ ...study(), version: 2 }, { ...study(), fingerprint: 'malformed' }]) {
    await store(record);
    await assert.rejects(loadStudy('Annual'), /Invalid saved solar study/);
  }
});

const relation = (parts: [role: string, points: number[][]][]) => JSON.stringify({ elements: [{ type: 'relation', id: 20, tags: { type: 'multipolygon', building: 'yes' },
  members: parts.map(([role, points], i) => ({ type: 'way', ref: i + 1, role, geometry: points.map(([lat, lon]) => ({ lat, lon })) })) }] });
const ring = (role: string, ...parts: number[][][]) => relation(parts.map(points => [role, points]));
// Around the site itself, because the solver leaves out buildings beyond the radius.
const circle = (count: number, size = 5e-4) => Array.from({ length: count + 1 }, (_, i) => {
  const angle = (i % count) / count * 2 * Math.PI;
  return [47 + size * Math.sin(angle), 8 + size * Math.cos(angle)];
});
const courtyard = (hole: number[][]) => relation([['outer', [[0, 0], [0, 2], [2, 2], [2, 0], [0, 0]]], ['inner', hole]]);

test('study storage round-trips bounded surroundings and source shadow hours', async () => {
  const draft = study();
  const context: NonNullable<Study['context']> = {
    snapshot: {
      latitude: 47, longitude: 8, acquired: draft.created, osm: '{"elements":[]}', hash: 'f'.repeat(64),
      settings: { radius: 100, terrainRadius: 5000, horizonRadius: 80_000,
        origin: [1, 2, 3], excluded: ['way/1'], overrides: { 'way/2': 8 } },
      terrain: {
        near: { size: 3, step: 10, heights: Array<number>(9).fill(0) },
        far: { size: 3, step: 100, heights: Array<number>(9).fill(-1) },
        elevation: 420, attribution: 'Terrain credits',
      },
    },
    count: 2, estimated: 1, duplicates: 1, observerHeight: 10, horizon: Array<number>(720).fill(0),
  };
  draft.context = context;
  draft.faces[0].values = { hours: [42], shadow: [15], ifcShadow: [5], buildingShadow: [7], terrainShadow: [3] };
  draft.metric = 'terrainShadow';
  await saveStudy(draft);
  assert.deepEqual(await loadStudy(draft.name), draft);
  const invalid: ((coverage: typeof context) => void)[] = [
    coverage => { coverage.snapshot.osm = 'é'.repeat(8 * 1024 * 1024 + 1); },
    // #14190 Surroundings that the study worker could not parse are not reusable.
    ...['{', 'null', '[]', '{"elements":{}}', '{"elements":[null]}',
      '{"elements":[{"type":"way","id":1,"tags":{"building":"yes"},"nodes":[1,2,3]}]}',
      '{"elements":[{}]}',
      '{"elements":[{"type":"way","tags":{"building":"yes"},"geometry":[{"lat":0,"lon":0},{"lat":0,"lon":1},{"lat":1,"lon":1},{"lat":0,"lon":0}]}]}',
      '{"elements":[{"type":"way","id":1,"tags":{"building":"yes","height":8},"geometry":[{"lat":0,"lon":0},{"lat":0,"lon":1},{"lat":1,"lon":1},{"lat":0,"lon":0}]}]}',
      // Forms the Rust reader refuses: numeric or null roles, null members, text geometry, an unresolved member, a lone surrogate.
      ...['"role":5,', '"role":null,'].map(role => `{"elements":[{"type":"relation","id":2,"tags":{"building":"yes"},"members":[{"type":"way","ref":1,${role}"geometry":[{"lat":0,"lon":0},{"lat":0,"lon":1},{"lat":1,"lon":1},{"lat":0,"lon":0}]}]}]}`),
      '{"elements":[{"type":"way","id":1,"tags":{"building":"yes"},"members":null,"geometry":[{"lat":0,"lon":0},{"lat":0,"lon":1},{"lat":1,"lon":1},{"lat":0,"lon":0}]}]}',
      '{"elements":[{"type":"relation","id":2,"tags":{"building":"yes"},"geometry":"x","members":[{"type":"way","ref":1,"role":"outer","geometry":[{"lat":0,"lon":0},{"lat":0,"lon":1},{"lat":1,"lon":1},{"lat":0,"lon":0}]}]}]}',
      '{"elements":[{"type":"relation","id":2,"tags":{"building":"yes"},"members":[{"type":"way","ref":1,"role":"outer"}]}]}',
      '{"elements":[{"type":"way","id":1,"tags":{"building":"\\ud800"},"geometry":[{"lat":0,"lon":0},{"lat":0,"lon":1},{"lat":1,"lon":1},{"lat":0,"lon":0}]}]}',
      // Readable text with an outline the solver cannot build: two points, inner members only, beyond the pole, an outer that never closes.
      '{"elements":[{"type":"way","id":10,"tags":{"building":"yes"},"geometry":[{"lat":0,"lon":0},{"lat":0,"lon":1}]}]}',
      ring('inner', [[0, 0], [0, 1], [1, 1], [0, 0]]), ring('outer', [[0, 0], [0, 1], [91, 1], [0, 0]]), ring('outer', [[0, 0], [0, 1], [1, 1]]),
      courtyard([[3, 3], [3, 4], [4, 4], [3, 3]]),
      // Within the size limit, but over the solver's budgets for one polygon, for comparisons and for coordinates.
      relation([['outer', circle(2046)], ['inner', circle(3, 1e-4)]]),
      JSON.stringify({ elements: [1, 2].map(id => ({ type: 'way', id, tags: { building: 'yes' }, geometry: circle(2001).map(([lat, lon]) => ({ lat, lon })) })) }),
      relation(Array.from({ length: 301 }, () => ['', circle(1000)])),
      // Repeated references are merged before the outer is joined, which leaves half an outline.
      relation([['outer', [[0, 0], [0, 1], [1, 1]]], ['outer', [[0, 0], [1, 0], [1, 1]]]]).replace('"ref":2', '"ref":1'),
    ].map(osm => (coverage: typeof context) => { coverage.snapshot.osm = osm; }),
    coverage => { coverage.snapshot.latitude = 46; },
    coverage => { coverage.snapshot.longitude = 9; },
    coverage => { coverage.snapshot.terrain.near.size = 1415; },
    coverage => { coverage.snapshot.terrain.near.heights[0] = Infinity; },
    coverage => { coverage.snapshot.terrain.far.heights.pop(); },
    coverage => { coverage.snapshot.settings.radius = 99; },
    coverage => { coverage.snapshot.settings.terrainRadius = 5001; },
    coverage => { coverage.snapshot.settings.horizonRadius = 9999; },
    coverage => { coverage.snapshot.settings.origin[0] = NaN; },
    coverage => { coverage.snapshot.hash = 'z'.repeat(64); },
    coverage => { coverage.horizon.pop(); },
    coverage => { coverage.estimated = coverage.count + 1; },
    coverage => { Object.assign(coverage.snapshot, { extra: true }); },
  ];
  for (const mutate of invalid) {
    const copy = structuredClone(context);
    mutate(copy);
    await assert.rejects(saveStudy({ ...draft, context: copy }), /Invalid solar study/);
  }
  // #14190 Saving and opening ask the solver, and pass on its reason.
  const unbuildable = structuredClone(draft);
  unbuildable.name = 'Unbuildable';
  unbuildable.context!.snapshot.osm = courtyard([[3, 3], [3, 4], [4, 4], [3, 3]]);
  await assert.rejects(saveStudy(unbuildable), /Invalid solar study surroundings: \S/);
  await store(unbuildable);
  await assert.rejects(loadStudy(unbuildable.name), /Invalid saved solar study surroundings: \S/);
  // `out body; >; out skel qt;` repeats a tagged member way without its tags, so it is stored inline.
  // A relation with inline members can also repeat a tagged way that came with node references.
  const nodes = [[0, 0], [0, 1], [1, 1], [1, 0]].map(([lat, lon], i) => ({ type: 'node', id: i + 1, lat, lon }));
  const way = { type: 'way', id: 10, nodes: [1, 2, 3, 4, 1], tags: { building: 'yes', height: '8', name: 'a\\ud800' } };
  const shared = (geometry?: object[]) => ({ type: 'relation', id: 20, tags: { type: 'multipolygon', building: 'yes' },
    members: [{ type: 'way', ref: 10, role: 'outer', ...(geometry && { geometry }) }] });
  for (const elements of [
    [way, shared(), ...nodes, { type: 'way', id: 10, nodes: way.nodes }],
    [way, shared(way.nodes.map(id => ({ lat: nodes[id - 1].lat, lon: nodes[id - 1].lon }))), ...nodes],
  ]) {
    const imported = structuredClone(draft);
    imported.name = 'Imported surroundings';
    imported.context!.snapshot.osm = normaliseOsm(JSON.stringify({ elements }));
    assert.notEqual(normaliseOsm(imported.context!.snapshot.osm), imported.context!.snapshot.osm, 'normalising again changes this text');
    await saveStudy(imported);
    assert.deepEqual(await loadStudy(imported.name), imported);
  }
  // Outers split across ways close only once joined, in any direction, and may touch at a point.
  for (const osm of [
    ring('outer', [[0, 0], [0, 1], [1, 1]], [[0, 0], [1, 0], [1, 1]]),
    ring('outer', [[0, 0], [0, 1], [1, 1], [1, 0], [0, 0]], [[0, 0], [0, -1], [-1, -1], [0, 0]]),
    courtyard([[0, 0], [0, 1], [1, 1], [0, 0]]),
    ring('outer', [[1, 1], [0, 1]], [[0, 1], [0, 0], [1, 1]], [[1, 1], [2, 1], [2, 2]], [[2, 2], [1, 1]]),
    // type=building relations name their outer `outline`, and one relation may arrive in two records.
    ring('outline', [[0, 0], [0, 1], [1, 1], [0, 0]]).replace('multipolygon', 'building'),
    JSON.stringify({ elements: [[[0, 0], [0, 1], [1, 1]], [[0, 0], [1, 0], [1, 1]]].flatMap((points, i) =>
      JSON.parse(ring('outer', points).replace('"ref":1', `"ref":${i + 1}`)).elements) }),
  ]) {
    const split = structuredClone(draft);
    split.name = 'Split outers';
    split.context!.snapshot.osm = osm;
    await saveStudy(split);
    assert.deepEqual(await loadStudy(split.name), split);
  }
  const badGrid = structuredClone(draft);
  badGrid.faces[0].values.buildingShadow = [];
  await assert.rejects(saveStudy(badGrid), /Invalid solar study/);
  assert.deepEqual(await loadStudy(draft.name), draft);
});

test('#14190 a saved grid must match its face as the solver sizes it', async () => {
  const draft = study();
  const sized = (width: number, cellSize: number, nx: number) => {
    const copy = structuredClone(draft);
    Object.assign(copy.faces[0], { width, cellSize, nx, height: cellSize, areas: Array<number>(nx).fill(cellSize ** 2),
      values: { hours: Array<number>(nx).fill(1), shadow: Array<number>(nx).fill(0) } });
    return copy;
  };
  for (const [width, cell, nx] of [[1, 1, 2], [1, 0.5, 1], [2, 0.5, 5]]) {
    await assert.rejects(saveStudy(sized(width, cell, nx)), /Invalid solar study/);
  }
  await saveStudy(sized(1.2, 0.5, 3));
  // Rounding gives this width a fourth, empty column in the solver too.
  await saveStudy(sized(0.30000000000000004, 0.1, 4));
});

function roof(id: string, idOffset = 0, duplicate = false) {
  const entity = { expressId: 7, type: 'IfcRoof', globalId: 'roof-guid' };
  return {
    ...fixtureModel(id, { idOffset, entities: duplicate ? [entity, { ...entity, expressId: 8 }] : [entity] }),
    name: 'Roof.ifc', sourceContentHash: 'roof-content',
  };
}

function blocker(id: string) {
  return { ...fixtureModel(id), name: 'Blocker.ifc', sourceContentHash: 'blocker-content' };
}

test('rebinding tracks the same GlobalId across federation offsets and preserves face keys', () => {
  useViewerStore.setState(fixtureModels(roof('roof-original'), blocker('blocker-original')));
  const saved = study();
  assert.equal(rebindStudy(saved)?.faces[0].id, 7);

  useViewerStore.setState(fixtureModels(blocker('blocker-reload'), roof('roof-reload', 1000)));
  const restored = rebindStudy(saved);
  assert.deepEqual(restored?.faces, [{ ...saved.faces[0], id: 1007, model: 'roof-reload' }]);
  assert.deepEqual(restored?.pinned, saved.pinned);
  assert.equal(restored?.active, saved.active);
  assert.equal(rebindStudy(restored!)?.faces[0].id, 1007);

  useViewerStore.setState(fixtureModels(roof('roof-original')));
  const single = study();
  useViewerStore.setState(fixtureModels(roof('roof-reload')));
  assert.deepEqual(rebindStudy(single)?.faces, [{ ...single.faces[0], model: 'roof-reload' }]);
});

test('restore refuses changed source, changed placement and ambiguous GlobalIds', () => {
  useViewerStore.setState(fixtureModels(roof('roof-original')));
  const saved = study();
  const reloaded = roof('roof-reload');

  useViewerStore.setState(fixtureModels({ ...reloaded, sourceContentHash: 'different-content' }));
  assert.equal(rebindStudy(saved), null);
  useViewerStore.setState(fixtureModels(roof('roof-reload', 0, true)));
  assert.equal(rebindStudy(saved), null);

  useViewerStore.setState({
    ...fixtureModels(reloaded),
    modelPlacement: { ...initial.modelPlacement, placements: new Map([
      [reloaded.id, { translation: [1, 0, 0], rotation: { angle: 0, pivot: [0, 0, 0] }, locked: false }],
    ]) },
  });
  assert.equal(rebindStudy(saved), null);
});

test('#13855 refuses a saved binding with indistinguishable model copies', async () => {
  useViewerStore.setState(fixtureModels(roof('roof-original'), roof('copy', 1000)));
  const draft = study();
  await assert.rejects(saveStudy(draft), /Invalid solar study/);
  assert.deepEqual(await listStudies(), []);
});

test('#13855 refuses to persist a roof without a GlobalId', async () => {
  const draft = study();
  draft.faces[0].guid = '';
  await assert.rejects(saveStudy(draft), /Invalid solar study/);
  assert.deepEqual(await listStudies(), []);
});

test('#13855 refuse ambiguous receiver ownership but retain snapshots after edits', async () => {
  useViewerStore.setState(fixtureModels(roof('roof-original', 0, true)));
  await assert.rejects(saveStudy(study()), /Invalid solar study/);
  assert.deepEqual(await listStudies(), []);
  useViewerStore.setState(fixtureModels(roof('roof-original')));
  const original = study();
  useViewerStore.setState({ dirtyModels: new Set(['roof-original']) });
  const dirty = study();
  assert.equal(dirty.fingerprint, '');
  await saveStudy(dirty);
  const archived = await loadStudy(dirty.name);
  assert.deepEqual(archived, dirty);
  assert.equal(rebindStudy(archived), null);
  await saveStudy(original);
  assert.deepEqual(await loadStudy(original.name), original);
});

test('#13855 saving cannot silently change the receiver ID', async () => {
  const draft = study();
  draft.faces[0].id = 8;
  assert.equal(rebindStudy(draft)?.faces[0].id, 7);
  await assert.rejects(saveStudy(draft), /receiver identity/);
  assert.deepEqual(await listStudies(), []);
});

test('#13855 fails closed when a storeless shading model is loaded alongside a store-backed roof', () => {
  useViewerStore.setState(fixtureModels(roof('roof-original')));
  const saved = study();
  assert.ok(saved.fingerprint);

  const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
  const storeless = {
    ...fixtureModel('storeless-blocker', { idOffset: 1000 }),
    name: 'Native.ifc',
    sourceContentHash: 'native-content',
    ifcDataStore: null,
    geometryResult: {
      meshes: [],
      totalTriangles: 1,
      totalVertices: 3,
      coordinateInfo: { originShift: bounds.min, shiftedBounds: bounds, originalBounds: bounds, hasLargeCoordinates: false },
    },
  };
  useViewerStore.setState(fixtureModels(roof('roof-original'), storeless));
  assert.equal(modelFingerprint(), '');
  assert.equal(rebindStudy(saved), null);
});

test('#14186 fingerprints participating models while preserving full workspace rebinding', async () => {
  useViewerStore.setState(fixtureModels(roof('roof-original'), blocker('blocker-original')));
  const all = modelFingerprint();
  const roofOnly = modelFingerprint(['roof-original']);
  assert.ok(all && roofOnly && all !== roofOnly);
  assert.equal(modelFingerprint(['roof-original', 'blocker-original']), all);
  assert.equal(modelFingerprint([]), '');

  const filtered = { ...study(), fingerprint: roofOnly, models: ['Roof.ifc'] };
  assert.deepEqual(rebindStudy(filtered), filtered);
  await saveStudy(filtered);
  assert.deepEqual(await loadStudy(filtered.name), filtered);

  const tampered = { ...filtered, faces: [{ ...filtered.faces[0], id: 8 }] };
  await assert.rejects(saveStudy(tampered), /receiver identity/);

  const nonParticipant = { ...filtered, faces: [{ ...filtered.faces[0], model: 'blocker-original' }] };
  await assert.rejects(saveStudy(nonParticipant), /Invalid solar study/);

  const parsed = JSON.parse(roofOnly) as [string, unknown, string[]];
  for (const badParticipants of [[], ['missing'], ['roof-original', 'roof-original']]) {
    const bad = { ...filtered, fingerprint: JSON.stringify([parsed[0], parsed[1], badParticipants]) };
    await assert.rejects(saveStudy(bad), /Invalid solar study/);
  }

  useViewerStore.setState(fixtureModels(blocker('blocker-reload'), roof('roof-reload', 1000)));
  const restored = rebindStudy(filtered);
  assert.deepEqual(restored?.faces, [{ ...filtered.faces[0], id: 1007, model: 'roof-reload' }]);
  assert.equal(restored?.fingerprint, modelFingerprint(['roof-reload']));
  assert.deepEqual(rebindStudy(restored!), restored);
});

test('#14186 rejects studies with no roof faces while allowing empty active on nonempty studies', async () => {
  const empty = { ...study(), faces: [], active: '', placements: [], pinned: [], excluded: [] };
  await assert.rejects(saveStudy(empty), /Invalid solar study/);

  const noActive = { ...study(), active: '' };
  await saveStudy(noActive);
  assert.deepEqual(await loadStudy(noActive.name), noActive);

  await store(empty);
  await assert.rejects(loadStudy('Annual'), /Invalid saved solar study/);
});

/** A worker that never answers by itself, but fails the way the test says. */
function failingWorker(fail: (worker: { onerror: ((event: object) => void) | null; onmessageerror: (() => void) | null }) => void) {
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: class {
    onerror = null; onmessageerror = null;
    postMessage() { queueMicrotask(() => fail(this)); }
    terminate() { terminated++; }
  } });
}
let terminated = 0;

test('#14190 a study worker that fails or hangs fails the save with a message and stores nothing', async t => {
  const draft = study();
  failingWorker(() => assert.fail('a study without surroundings needs no worker'));
  await saveStudy(draft);
  draft.name = 'With surroundings';
  draft.context = emptySurroundings(draft.options.site);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const [fail, message] of [
    [worker => worker.onerror?.({ message: 'worker crashed' }), /worker crashed/],
    // A script that cannot be loaded reports an event without a message (#14702), a crash one that may be empty.
    [worker => worker.onerror?.({}), new RegExp(translate('viewerShell.missingFile.message'))],
    [worker => worker.onerror?.({ message: '' }), /could not be started/],
    [worker => worker.onmessageerror?.(), /unreadable message/],
    [() => t.mock.timers.tick(120_000), /stopped responding/],
  ] satisfies [Parameters<typeof failingWorker>[0], RegExp][]) {
    terminated = 0;
    failingWorker(fail);
    await assert.rejects(saveStudy(draft), message);
    assert.equal(terminated, 1);
  }
  t.mock.timers.reset();
  assert.deepEqual(await listStudies(), ['Annual']);
  restoreWorker();
  restoreWorker = installSolarWorker();
  await saveStudy(draft); // a failed save does not hold up the next one
  assert.deepEqual(await loadStudy(draft.name), draft);
});

test('#14190 saves and deletes take effect in the order they were asked for', async () => {
  const slowFirst = () => {
    restoreWorker();
    restoreWorker = installSolarWorker({ hold: worker => worker === 0 ? new Promise(resolve => setTimeout(resolve, 50)) : undefined });
  };
  const older = study();
  older.context = emptySurroundings(older.options.site);
  const newer = { ...older, metric: 'shadow' as const };
  slowFirst();
  const saves = [saveStudy(older), saveStudy(newer)];
  assert.equal((await loadStudy(older.name)).metric, 'shadow', 'opening waits for the pending saves');
  await Promise.all(saves);
  assert.equal((await loadStudy(older.name)).metric, 'shadow');
  slowFirst();
  await Promise.all([saveStudy(older), deleteStudy(older.name)]);
  assert.deepEqual(await listStudies(), []);
});
