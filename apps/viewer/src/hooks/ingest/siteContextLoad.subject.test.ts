/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14151: worldwide buildings loaded around a project must not stand inside
 * it. Real footprint intermediate, snapshot GLB and shared loader; `finalize`
 * registers the model in the store as the federation does.
 */

import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import proj4 from 'proj4';
import { NOOP_LOAD_TRACE } from '@ifc-lite/load-trace';
import { contextSnapshotFromFootprintIntermediate, encodeContextSnapshotGlb } from '@ifc-lite/site-context';
import { federationRegistry } from '@ifc-lite/renderer/core';
import type { MeshData } from '@ifc-lite/geometry';
import { useViewerStore, type FederatedModel } from '@/store';
import { fixtureModel } from '@/test/store-fixture';
import { appearanceInstanceScene } from '@/test/appearance-instance-scene';
import { markContextGpuOwnership } from '@/lib/site-context/context-budget-session';
import { clearSceneSupersedingReplays } from '@/components/viewer/geometry-rebuild';
import { siteContextSpatialReference } from '@/lib/site-context/site-context-model';
import { loadSiteContextModel } from './siteContextLoad';

type Outline = Array<[east: number, north: number]>;

const initial = useViewerStore.getState();
const CRS = 'EPSG:32632';
const UTM32 = '+proj=utm +zone=32 +datum=WGS84 +units=m +no_defs';
// Metres to degrees at 47° N, near the zone's central meridian so grid and true north agree.
const LON = 1 / (111_320 * Math.cos(47 * Math.PI / 180));
const LAT = 1 / 111_170;
const PROJECT = 'project';

const box = (east: number, north: number, width: number, depth: number): Outline =>
  [[east, north], [east + width, north], [east + width, north + depth], [east, north + depth]];
/** `outline` turned counter-clockwise around the project's origin. */
const turned = (outline: Outline, degrees: number): Outline => {
  const c = Math.cos(degrees * Math.PI / 180), s = Math.sin(degrees * Math.PI / 180);
  return outline.map(([x, y]) => [x * c - y * s, x * s + y * c]);
};

/** A source building over `outline`, in metres from 9° E 47° N. As in the real source, each has an origin of its own. */
function footprint(id: string, outline: Outline, links: { parent?: string | string[]; children?: string[] } = {}) {
  const [[east, north]] = outline;
  const fan = outline.slice(2).flatMap((_, i) => [0, i + 1, i + 2]);
  return {
    id, object_type: links.parent ? 'BuildingPart' : 'Building', parents: links.parent ? [links.parent].flat() : [], children: links.children ?? [],
    attributes: { source_wkb_hex: '010300000000000000', source_height: 12, source_min_height: null },
    origin: [9 + east * LON, 47 + north * LAT, 0],
    mesh: {
      positions: outline.flatMap(([x, y]) => [(x - east) * LON, (y - north) * LAT, 0]), normals: outline.flatMap(() => [0, 0, 1]), indices: fan,
      parts: [{ name: 'GroundSurface', first_index: 0, index_count: fan.length, geometry_index: 0, surface_index: 0, boundary_path: [0], lod: '0', semantic: null }],
    },
  };
}

let scene: ReturnType<typeof appearanceInstanceScene>;
let registered: string[] = [];
beforeEach(() => { scene = appearanceInstanceScene([]); });
function reset(): void {
  for (const id of registered) federationRegistry.unregisterModel(id);
  registered = [];
  useViewerStore.setState(initial, true);
  clearSceneSupersedingReplays(scene.scene);
}
afterEach(reset);

/**
 * Load `features` around a project whose walls stand on `outline`; the project also has a much larger site slab.
 * `mapTurn` turns the project by its map conversion, `second` puts another model beside it, and `loadFor` says which one the buildings are for.
 */
async function loadAround(
  outline: Outline, features: ReturnType<typeof footprint>[], options: {
    forProject?: boolean; drawnByParts?: string; raised?: Record<string, number>; mapTurn?: number;
    second?: { walls: Outline; mapTurn: number }; loadFor?: string;
  } = {},
) {
  const snapshot = await contextSnapshotFromFootprintIntermediate({
    version: '2.0', complete: true, diagnostics: [], features,
    metadata: {
      artifact_kind: 'context-footprint-intermediate-v1', horizontal_crs: 'OGC:CRS84', height_reference: 'unknown', massing: 'disabled',
      trusted_placement: false, attribution: '© Test source', license: 'Test declared terms', release: 'test-release',
    },
  }, { id: 'test', name: 'Test footprints' }, CRS);
  const [east, north] = proj4('EPSG:4326', UTM32, [9, 47]);
  // What 3D massing does with a building whose parts are drawn instead of it.
  for (const feature of snapshot.layers[0].features) if (feature.sourceObjectId === options.drawnByParts) feature.mesh = null;
  for (const feature of snapshot.layers[0].features) feature.origin[2] += options.raised?.[feature.sourceObjectId ?? ''] ?? 0;

  const mesh = (ifcType: string, corners: Outline): MeshData => ({
    expressId: 1, ifcType, color: [1, 1, 1, 1],
    positions: new Float32Array(corners.flatMap(([x, y], i) => [x, i % 2 ? 9 : 0, -y])), normals: new Float32Array(corners.length * 3),
    indices: new Uint32Array(corners.slice(2).flatMap((_, i) => [0, i + 1, i + 2])),
  });
  const bounds = { min: { x: -200, y: 0, z: -200 }, max: { x: 200, y: 9, z: 200 } };
  const reference = siteContextSpatialReference({ origin: [east, north, 400], crs: CRS, verticalCrs: null }, 'terrain', false);
  const placed = (id: string, walls: Outline, mapTurn: number) => ({
    ...fixtureModel(id, { idOffset: federationRegistry.registerModel(id, 1) }),
    spatialReference: { ...reference, localToProjected: { ...reference.localToProjected!,
      xAxisAbscissa: Math.cos(mapTurn * Math.PI / 180), xAxisOrdinate: Math.sin(mapTurn * Math.PI / 180) } },
    geometryResult: {
      meshes: [mesh('IfcWall', walls), mesh('IfcSite', box(-200, -200, 400, 400))], totalTriangles: 4, totalVertices: 8,
      coordinateInfo: { originShift: { x: 0, y: 0, z: 0 }, originalBounds: bounds, shiftedBounds: bounds, hasLargeCoordinates: false },
    },
  } as unknown as FederatedModel);
  const models = new Map([[PROJECT, placed(PROJECT, outline, options.mapTurn ?? 0)]]);
  if (options.second) models.set('second', placed('second', options.second.walls, options.second.mapTurn));
  registered.push(...models.keys());
  useViewerStore.setState({ models });

  const run = new AbortController();
  useViewerStore.getState().beginSiteContextRequest({
    anchorModelId: PROJECT, centre: { x: 9, y: 47, crs: 'EPSG:4326' }, radius: 100, categories: ['buildings'], imagery: false, startedAt: 0,
  }, run);
  const modelId = 'context';
  const errors: string[] = [];
  const bytes = await encodeContextSnapshotGlb(snapshot);
  await loadSiteContextModel({
    buffer: bytes.slice().buffer, modelId, fileName: 'footprints.glb', fileSizeMB: 0, targetKind: 'federated', totalStartTime: 0, wasHidden: false,
    trace: NOOP_LOAD_TRACE, isStale: () => false, setProgress: () => {}, settleLoadUi: () => {}, onPrimary: () => {},
    finalize: async (dataStore, geometryResult) => {
      const idOffset = federationRegistry.registerModel(modelId, features.length);
      registered.push(modelId);
      const model = {
        ...fixtureModel(modelId, { idOffset }), ifcDataStore: dataStore, geometryResult, maxExpressId: features.length, federationAlignmentStatus: 'same-crs',
      } as unknown as FederatedModel;
      useViewerStore.setState((s) => ({ models: new Map([...s.models, [modelId, model]]) }));
      markContextGpuOwnership(scene.scene, geometryResult.meshes);
      scene.scene.appendToBatches(geometryResult.meshes, scene.device, scene.pipeline, false);
    },
    loadSibling: () => {}, onError: (_code, message) => { errors.push(message); }, encodeCategorySource: true,
    ...(options.forProject === false ? {} : { arrival: { run, anchorModelId: options.loadFor ?? PROJECT, wholeCategory: true, isCurrent: () => !run.signal.aborted } }),
  });
  assert.deepEqual(errors, []);
  const state = useViewerStore.getState();
  const info = state.siteContextModels.get(modelId);
  assert.ok(info, 'the buildings loaded');
  /** The source ids of the buildings that start hidden. */
  const hidden = features.flatMap((feature, i) => (state.hiddenEntities.has(state.toGlobalId(modelId, i + 1)) ? [feature.id] : []));
  return { info, hidden };
}

const HOUSE = box(0, 0, 20, 30);

test('the building standing where the project stands starts hidden, and only that one', async () => {
  const { info, hidden } = await loadAround(HOUSE, [footprint('own', HOUSE), footprint('neighbour', box(40, 0, 20, 30))]);
  assert.deepEqual(hidden, ['own']);
  assert.deepEqual(info.hiddenSubject?.expressIds, [1]);
  assert.equal(info.hiddenSubject?.method, 'footprint');
  assert.ok(info.hiddenSubject!.overlap! > 0.95, `overlap ${info.hiddenSubject?.overlap}`);
});

for (const degrees of [30, 45, -28]) {
  test(`a project standing at ${degrees}° to its own axes hides its building; one in the corner of its box stays`, async () => {
    const outline = turned(HOUSE, degrees);
    // The corner of the box around the turned house that the house itself leaves free.
    const east = Math.min(...outline.map(([x]) => x)), north = Math.min(...outline.map(([, y]) => y));
    const { hidden, info } = await loadAround(outline, [footprint('own', outline), footprint('corner', box(east, north, 4, 4))]);
    assert.deepEqual(hidden, ['own']);
    assert.ok(info.hiddenSubject!.overlap! > 0.95, `overlap ${info.hiddenSubject?.overlap}`);
  });
}

for (const mapTurn of [30, -40, 100]) {
  test(`a project turned ${mapTurn}° by its map conversion hides the building turned with it, not the one turned the other way`, async () => {
    const own = footprint('own', turned(HOUSE, mapTurn)), mirrored = footprint('mirrored', turned(HOUSE, -mapTurn));
    assert.deepEqual((await loadAround(HOUSE, [own, mirrored], { mapTurn })).hidden, ['own']);
    reset();
    assert.deepEqual((await loadAround(HOUSE, [mirrored, footprint('unturned', HOUSE)], { mapTurn })).hidden, []);
  });
}

for (const loadFor of [PROJECT, 'second']) {
  test(`with two models turned differently, only the building of the one it was loaded for is hidden (${loadFor})`, async () => {
    const walls = box(80, 0, 20, 30);
    const { hidden } = await loadAround(HOUSE, [footprint(PROJECT, turned(HOUSE, 30)), footprint('second', turned(walls, -40))],
      { mapTurn: 30, second: { walls, mapTurn: -40 }, loadFor });
    assert.deepEqual(hidden, [loadFor]);
  });
}

test('an L-shaped project hides its own building and keeps the one in its notch', async () => {
  const angled = turned([[0, 0], [40, 0], [40, 12], [12, 12], [12, 40], [0, 40]], 30);
  const { hidden } = await loadAround(angled, [footprint('own', angled), footprint('notch', turned(box(15, 15, 12, 12), 30))]);
  assert.deepEqual(hidden, ['own']);
});

for (const drawnByParts of [undefined, 'tower']) {
  test(`a building with parts is hidden with all of them (${drawnByParts ? 'the parts drawn instead of it' : 'all drawn flat'})`, async () => {
    const outline = turned(HOUSE, 30);
    const { hidden, info } = await loadAround(outline, [
      footprint('tower', outline, { children: ['podium', 'shaft'] }),
      footprint('neighbour', box(40, 0, 20, 30)),
      // The podium alone has the building's whole outline, as the Empire State Building's does.
      footprint('podium', outline, { parent: 'tower' }),
      footprint('shaft', turned(box(5, 5, 10, 10), 30), { parent: 'tower' }),
    ], { drawnByParts });
    assert.deepEqual(hidden, ['tower', 'podium', 'shaft']);
    assert.ok(!info.issues.some((issue) => issue.code === 'context-subject-ambiguous'), 'the match is not ambiguous');
  });
}

test('parts that only together have the outline of the project are hidden', async () => {
  const { hidden } = await loadAround(HOUSE, [
    footprint('whole', HOUSE, { children: ['south', 'north'] }),
    footprint('south', box(0, 0, 20, 15), { parent: 'whole' }),
    footprint('north', box(0, 15, 20, 15), { parent: 'whole' }),
  ], { drawnByParts: 'whole' });
  assert.deepEqual(hidden, ['whole', 'south', 'north']);
});

test('a building with the outline of the project is hidden even when one of its parts sticks out', async () => {
  const { hidden } = await loadAround(HOUSE, [
    footprint('hall', HOUSE, { children: ['canopy'] }), footprint('canopy', box(20, 0, 10, 30), { parent: 'hall' }),
  ]);
  assert.deepEqual(hidden, ['hall', 'canopy']);
});

test('a project that is one house of a terrace hides that house only', async () => {
  const { hidden } = await loadAround(box(0, 0, 10, 12), [
    footprint('terrace', box(-10, 0, 30, 12), { children: ['left', 'middle', 'right'] }),
    footprint('left', box(-10, 0, 10, 12), { parent: 'terrace' }),
    footprint('middle', box(0, 0, 10, 12), { parent: 'terrace' }),
    footprint('right', box(10, 0, 10, 12), { parent: 'terrace' }),
  ], { drawnByParts: 'terrace' });
  assert.deepEqual(hidden, ['middle']);
});

test('one house of a terrace is hidden with its own parts', async () => {
  const { hidden } = await loadAround(box(0, 0, 10, 12), [
    footprint('terrace', box(-10, 0, 20, 12), { children: ['left', 'house'] }),
    footprint('left', box(-10, 0, 10, 12), { parent: 'terrace' }),
    footprint('house', box(0, 0, 10, 12), { parent: 'terrace', children: ['shaft'] }),
    footprint('shaft', box(2, 2, 4, 4), { parent: 'house' }),
  ], { drawnByParts: 'terrace' });
  assert.deepEqual(hidden, ['house', 'shaft']);
});

test('the lowest house of a terrace on a slope hides that house only', async () => {
  const { hidden } = await loadAround(box(0, 0, 10, 12), [
    footprint('terrace', box(0, 0, 30, 12), { children: ['low', 'middle', 'high'] }),
    footprint('low', box(0, 0, 10, 12), { parent: 'terrace' }),
    footprint('middle', box(10, 0, 10, 12), { parent: 'terrace' }),
    footprint('high', box(20, 0, 10, 12), { parent: 'terrace' }),
  ], { drawnByParts: 'terrace', raised: { middle: 10, high: 20 } });
  assert.deepEqual(hidden, ['low']);
});

test('the parts that stand inside the project are hidden, the annex beside it stays', async () => {
  const { hidden } = await loadAround(HOUSE, [
    footprint('tower', HOUSE, { children: ['podium', 'shaft', 'annex'] }),
    footprint('podium', HOUSE, { parent: 'tower' }),
    footprint('shaft', box(5, 5, 10, 10), { parent: 'tower' }),
    footprint('annex', box(20, 0, 10, 30), { parent: 'tower' }),
  ], { drawnByParts: 'tower' });
  assert.deepEqual(hidden, ['podium', 'shaft']);
});

test('a neighbour that shares a bridge with the building stays visible', async () => {
  const { hidden } = await loadAround(HOUSE, [
    footprint('own', HOUSE, { children: ['bridge'] }),
    footprint('neighbour', box(40, 0, 20, 30), { children: ['bridge'] }),
    footprint('bridge', box(20, 10, 20, 4), { parent: ['own', 'neighbour'] }),
  ]);
  assert.deepEqual(hidden, ['own', 'bridge']);
});

test('a project that is the part two buildings share hides that part only', async () => {
  const { hidden, info } = await loadAround(box(20, 0, 20, 12), [
    footprint('west', box(0, 0, 20, 30), { children: ['link'] }),
    footprint('east', box(40, 0, 20, 30), { children: ['link'] }),
    footprint('link', box(20, 0, 20, 12), { parent: ['west', 'east'] }),
  ]);
  assert.deepEqual(hidden, ['link']);
  assert.ok(!info.issues.some((issue) => issue.code === 'context-subject-ambiguous'), 'the match is not ambiguous');
});

test('the card names the house of a terrace, not its part the source lists first', async () => {
  const { info, hidden } = await loadAround(box(0, 0, 10, 12), [
    footprint('shaft', box(2, 2, 4, 4), { parent: 'house' }),
    footprint('house', box(0, 0, 10, 12), { parent: 'terrace', children: ['shaft'] }),
    footprint('left', box(-10, 0, 10, 12), { parent: 'terrace' }),
    footprint('terrace', box(-10, 0, 20, 12), { children: ['left', 'house'] }),
  ], { drawnByParts: 'terrace' });
  assert.deepEqual(hidden, ['shaft', 'house']);
  assert.match(info.hiddenSubject!.name, /house/);
});

test('the card names the building, not the part the source lists first', async () => {
  const { info, hidden } = await loadAround(HOUSE, [
    footprint('podium', HOUSE, { parent: 'tower' }), footprint('tower', HOUSE, { children: ['podium'] }),
  ]);
  assert.deepEqual(hidden, ['podium', 'tower']);
  assert.match(info.hiddenSubject!.name, /tower/);
});

test('an annex or a whole block that only partly covers the project stays visible', async () => {
  const annex = await loadAround(HOUSE, [footprint('annex', box(0, 0, 5, 5))]);
  assert.equal(annex.info.hiddenSubject, undefined);
  assert.deepEqual(annex.hidden, []);
  reset();
  const block = await loadAround(HOUSE, [footprint('block', box(0, 0, 60, 60))]);
  assert.equal(block.info.hiddenSubject, undefined);
  assert.deepEqual(block.hidden, []);
});

test('a building that shares 77 % with the project stays, one that shares 83 % is hidden', async () => {
  assert.deepEqual((await loadAround(HOUSE, [footprint('smaller', box(0, 0, 20, 23))])).hidden, []);
  reset();
  assert.deepEqual((await loadAround(HOUSE, [footprint('close', box(0, 0, 20, 25))])).hidden, ['close']);
});

test('two buildings that both match hide nothing and say so', async () => {
  const { info, hidden } = await loadAround(HOUSE, [footprint('a', HOUSE), footprint('b', box(0, 0, 20, 28))]);
  assert.equal(info.hiddenSubject, undefined);
  assert.deepEqual(hidden, []);
  assert.ok(info.issues.some((issue) => issue.code === 'context-subject-ambiguous' && issue.severity === 'warning'), 'the ambiguous match is reported');
});

test('a context file that was not loaded for a project hides nothing', async () => {
  const { info, hidden } = await loadAround(HOUSE, [footprint('own', HOUSE)], { forProject: false });
  assert.equal(info.hiddenSubject, undefined);
  assert.deepEqual(hidden, []);
});
