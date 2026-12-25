/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What an alignment measures on repeated parts is loaded on demand (#14862). While it loads, the reference can be chosen
 * anew (#14950), and it can fail to load: then no model moves, and the user is told. The same holds for the alignment of
 * models in different map systems.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, afterEach, beforeEach, it, mock } from 'node:test';
import { configureCrsLoaders } from '@ifc-lite/geo';
import type { CoordinateInfo, GeometryResult, ModelSpatialReference } from '@ifc-lite/geometry';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { toast } from '@/components/ui/toast';
import { FederationAlignmentControls } from '@/components/viewer/properties/FederationAlignmentControls';
import { resolve } from '@/i18n/registry';
import { restartCrsNetwork } from '@/lib/geo/crs-network';
import { useViewerStore, type FederatedModel } from '@/store';
import { instancedShardSupplyToken } from '@/store/instancedShardQueue';
import { deferred, type Deferred } from '@/test/race';
import { fixtureModel } from '@/test/store-fixture';
import { createModelFinalizer, type ModelFinalizerContext } from './modelFinalize';
import { realignLoadedFederation } from './realignLoadedFederation';

const MISSING = 'Failed to fetch dynamically imported module: /assets/instance-measure.js';
let serial = 0;
/** The next imports of `part` fail, or wait for `release`. */
let part = 'instance-measure';
let importing: { entered: Deferred<void>; release: Deferred<void> } | 'fail' | null = null;
export const onImport = async (loaded: string): Promise<void> => {
  if (loaded !== part) return;
  if (importing === 'fail') throw new TypeError(MISSING);
  importing?.entered.resolve();
  await importing?.release.promise;
};
const alias = registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context);
    const name = /\/(instance-measure|federationAlignCrossCrs)(\.js)?$/.exec(specifier)?.[1];
    if (!name) return resolved;
    const source = `import { onImport } from ${JSON.stringify(import.meta.url)};
      await onImport('${name}');
      export * from ${JSON.stringify(resolved.url)};`;
    return { shortCircuit: true, format: 'module', url: `data:text/javascript,${encodeURIComponent(source)}#${++serial}` };
  },
});

const state = () => useViewerStore.getState();
const info = (): CoordinateInfo => {
  const box = () => ({ min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } });
  return { originShift: { x: 0, y: 0, z: 0 }, originalBounds: box(), shiftedBounds: box(), hasLargeCoordinates: false };
};
const at = (eastings: number): ModelSpatialReference => ({
  source: { axes: ['east', 'up', 'south'], horizontalUnitToMetres: 1, verticalUnitToMetres: 1 },
  horizontal: { id: 'EPSG:2056', provenance: { source: 'test' } }, vertical: { id: 'EPSG:5729', provenance: { source: 'test' } },
  localToProjected: { kind: 'local-projected-affine', eastings, northings: 0, orthogonalHeight: 0, xAxisAbscissa: 1, xAxisOrdinate: 0, scaleX: 1, scaleY: 1, scaleZ: 1 },
  confidence: 'declared',
});
const geometry = (): GeometryResult => ({ totalVertices: 3, totalTriangles: 1, coordinateInfo: info(), meshes: [{ expressId: 1,
  positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0), normals: Float32Array.of(0, 1, 0, 0, 1, 0, 0, 1, 0), indices: Uint32Array.of(0, 1, 2), color: [1, 1, 1, 1], origin: [0, 0, 0] }] });
/** Where each model stands, along the axis their georeferences differ on. */
const places = () => Object.fromEntries([...state().models].map(([id, { geometryResult }]) => {
  const [{ origin, positions }] = geometryResult!.meshes;
  return [id, (origin?.[0] ?? 0) + positions[0]];
}));
const records = () => [...state().models.values()].map(({ alignmentReference, federationAlignmentStatus }) => ({ alignmentReference, federationAlignmentStatus }));

/** Load a third model, 30 m east of the first. */
function addThird(spatialReference = at(30)): Promise<void> {
  const finalize = createModelFinalizer({
    modelId: 'c', fileName: 'c.ifc', target: { kind: 'federated' }, options: undefined, processedModel: undefined, file: undefined,
    trace: { span: (_name: string, run: () => unknown) => run() }, activity: {}, isStale: () => false, isCurrent: () => true, refusedBesideStreamed: () => false,
    setProgress: () => undefined, registerModelOffset: () => 5000, updateModel: state().updateModel,
    live: { placementIdentity: Promise.resolve(undefined), modelSourceIdentity: 'c', loadedBufferByteLength: 1, loadDiagnostics: null, format: 'ifc', shardGeneration: instancedShardSupplyToken('c') },
  } as unknown as ModelFinalizerContext);
  return Promise.resolve(finalize(fixtureModel('c').ifcDataStore, geometry(), 'IFC4', { spatialReference } as never)).then(() => undefined);
}

let said: string[] = [];
beforeEach(() => {
  importing = null; part = 'instance-measure'; said = [];
  for (const kind of ['error', 'success', 'info'] as const) mock.method(toast, kind, (message: string) => { said.push(message); });
  mock.method(console, 'error', () => undefined);
  const entry = (id: string, eastings: number, idOffset: number): FederatedModel => ({ ...fixtureModel(id, { idOffset }), geometryResult: geometry(), spatialReference: at(eastings) });
  useViewerStore.setState({ models: new Map([['a', entry('a', 0, 0)], ['b', entry('b', 100, 1000)]]), georefMutations: new Map(), anchorModelIdOverride: null });
});
afterEach(() => { mock.restoreAll(); state().clearAllModels(); });

/** The user asks for `b` as the reference in the properties of that model. */
async function askForB(): Promise<void> {
  state().setAnchorModelIdOverride('b');
  said = [];
  const host = document.createElement('div'), root = createRoot(host);
  await act(async () => { root.render(<FederationAlignmentControls modelId="b" />); });
  const button = [...host.querySelectorAll('button')].find(({ title }) => title === resolve('properties.federationAlignment.realignTooltip'))!;
  await act(async () => { button.click(); await new Promise((done) => setTimeout(done, 50)); });
  await act(async () => { root.unmount(); });
}

it('moves no model and says so when the measuring cannot be loaded for a change of the reference', async () => {
  assert.equal(await realignLoadedFederation(), true);
  const before = places(), then = records();
  assert.deepEqual(before, { a: 0, b: 100 }, 'fixture');
  importing = 'fail';
  await askForB();
  assert.deepEqual(said, [resolve('properties.federationAlignment.realignFailedWithMessage', { message: MISSING })]);
  assert.deepEqual(places(), before);
  assert.deepEqual(records(), then);
  assert.equal(state().anchorModelIdOverride, null, 'the menu names the model the others stand by');

  importing = null; // the next attempt loads it again
  state().setAnchorModelIdOverride('b');
  assert.equal(await realignLoadedFederation(), true);
  assert.deepEqual(places(), { a: -100, b: 0 });
});

it('adds no model and moves none when the measuring cannot be loaded for a new one', async () => {
  assert.equal(await realignLoadedFederation(), true);
  const before = places(), then = records();
  importing = 'fail';
  await assert.rejects(addThird(), new TypeError(MISSING)); // `useIfcFederation` shows it, with a button to try again
  assert.deepEqual(places(), before);
  assert.deepEqual(records(), then);
  importing = null;
  await addThird();
  assert.deepEqual(places(), { a: 0, b: 100, c: 30 });
});

it('moves nothing for the reference it was started with when another one is chosen while the measuring loads', async () => {
  assert.equal(await realignLoadedFederation(), true);
  const before = places();
  said = []; importing = { entered: deferred(), release: deferred() };
  const seen: unknown[] = [], stop = useViewerStore.subscribe(({ models }, last) => { if (models !== last.models) seen.push(places()); });
  state().setAnchorModelIdOverride('b');
  const older = realignLoadedFederation();
  await importing.entered.promise;
  assert.deepEqual(places(), before, 'nothing moves while it loads');
  state().addModel({ ...fixtureModel('d', { idOffset: 2000 }), geometryResult: geometry(), spatialReference: at(500) });
  state().setAnchorModelIdOverride('d'); seen.length = 0;
  const newer = realignLoadedFederation();
  importing.release.resolve();
  assert.deepEqual([await older, await newer], [false, true]);
  stop();
  assert.deepEqual(places(), { a: -500, b: -400, d: 0 });
  assert.ok(seen.length > 0 && seen.every((place) => JSON.stringify(place) === JSON.stringify(places())), `published once: ${JSON.stringify(seen)}`);
  assert.equal(said.length, 1, 'only the newer one reports');
});

it('puts a new model beside the others when their reference changes while its measuring loads', async () => {
  assert.equal(await realignLoadedFederation(), true);
  const held = { entered: deferred(), release: deferred() };
  importing = held;
  const adding = addThird();
  await held.entered.promise;
  importing = null;
  state().setAnchorModelIdOverride('b');
  assert.equal(await realignLoadedFederation(), true);
  held.release.resolve();
  await adding;
  assert.deepEqual(places(), { a: -100, b: 0, c: -70 });
});

it('adds no model and moves none when the alignment across map systems cannot be loaded', async (t) => {
  const loaders = configureCrsLoaders({ gridFile: null, epsgDefinition: async () => '+proj=utm +zone=32 +ellps=GRS80 +units=m +no_defs' });
  t.after(() => { configureCrsLoaders(loaders); restartCrsNetwork(); });
  restartCrsNetwork();
  const elsewhere = { ...at(465_130), horizontal: { id: 'EPSG:987654', provenance: { source: 'test' as const } } };
  assert.equal(await realignLoadedFederation(), true);
  let before = places(), then = records();
  part = 'federationAlignCrossCrs'; importing = 'fail';
  await assert.rejects(addThird(elsewhere), new TypeError(MISSING));
  assert.deepEqual(places(), before);
  assert.deepEqual(records(), then);

  importing = null;
  await addThird(elsewhere);
  assert.equal(state().models.get('c')!.federationAlignmentStatus, 'reprojected');

  before = places(); then = records();
  importing = 'fail';
  await askForB();
  assert.deepEqual(said, [resolve('properties.federationAlignment.realignFailedWithMessage', { message: MISSING })]);
  assert.deepEqual(places(), before, 'not even the models that share a map system');
  assert.deepEqual(records(), then);
  assert.equal(state().anchorModelIdOverride, null);

  importing = null;
  state().setAnchorModelIdOverride('b');
  assert.equal(await realignLoadedFederation(), true);
  const { a, b, c } = places();
  assert.deepEqual([a, b], [-100, 0]);
  assert.ok(Math.abs(c - (before.c - 100)) < 0.01, `${c} beside ${before.c - 100}`);
});

after(() => alias.deregister());
