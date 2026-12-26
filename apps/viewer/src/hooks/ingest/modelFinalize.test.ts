/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { it, mock } from 'node:test';
import type { CoordinateInfo, GeometryResult, ModelSpatialReference } from '@ifc-lite/geometry';
import { configureCrsLoaders } from '@ifc-lite/geo';
import { toast } from '@/components/ui/toast';
import { resolve as translate } from '@/i18n/registry';
import { restartCrsNetwork } from '@/lib/geo/crs-network';
import { deferred } from '@/test/race';
import { waitFor } from '@/test/render';
import { fixtureModel } from '@/test/store-fixture';
import { useViewerStore, type FederatedModel } from '@/store';
import { instancedShardSupplyToken } from '@/store/instancedShardQueue';
import { capturePreAlignment } from './federationRealign';
import { createModelFinalizer, type ModelFinalizerContext } from './modelFinalize';
import { realignLateModel, realignLoadedFederation } from './realignLoadedFederation';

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
const geometryAt = (x: number): GeometryResult => ({ totalVertices: 3, totalTriangles: 1, coordinateInfo: info(), meshes: [{ expressId: 1,
  positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0), normals: Float32Array.of(0, 1, 0, 0, 1, 0, 0, 1, 0), indices: Uint32Array.of(0, 1, 2), color: [1, 1, 1, 1], origin: [x, 0, 0] }] });
const xOf = (id: string) => { const [{ origin, positions }] = useViewerStore.getState().models.get(id)!.geometryResult!.meshes; return (origin?.[0] ?? 0) + positions[0]; };

for (const [failures, how] of [[0, 'before it was complete'], [1, 'before it was complete, while another change fails'], [2, 'before it was complete, while two changes fail one after the other']] as const) it(`aligns a streamed document again whose reference was changed ${how} (#14950)`, async (t) => {
  const entry = (id: string, eastings: number, idOffset: number): FederatedModel => ({ ...fixtureModel(id, { idOffset }), geometryResult: geometryAt(0), spatialReference: at(eastings) });
  useViewerStore.setState({ models: new Map([['a', entry('a', 0, 0)], ['b', entry('b', 100, 1000)]]), georefMutations: new Map(), anchorModelIdOverride: null });
  assert.equal(await realignLoadedFederation(), true);
  // The document lies 30 m east of `a`, and every component was aligned to `a` while it streamed in.
  const source = { spatialReference: at(30), coordinateInfo: info() }, aligned = geometryAt(30);
  const plan = { coordinateInfo: info(), federationAlignmentStatus: 'same-crs' as const, sourcePlacement: source,
    referencePlacement: { spatialReference: at(0), coordinateInfo: info() }, preAlignment: capturePreAlignment(geometryAt(0)), verify: () => undefined };
  useViewerStore.getState().setAnchorModelIdOverride('b');
  assert.equal(await realignLoadedFederation(), true);
  assert.equal(xOf('a'), -100, 'fixture');

  const finalize = createModelFinalizer({
    modelId: 'terrain', fileName: 'terrain.xml', target: { kind: 'federated' }, options: undefined, processedModel: undefined, file: undefined,
    trace: { span: (_name: string, run: () => unknown) => run() }, activity: {}, isStale: () => false, isCurrent: () => true, refusedBesideStreamed: () => false,
    setProgress: () => undefined, registerModelOffset: () => 5000, updateModel: useViewerStore.getState().updateModel,
    live: { placementIdentity: Promise.resolve(undefined), modelSourceIdentity: 'terrain', loadedBufferByteLength: 1, loadDiagnostics: null, format: 'landxml', shardGeneration: instancedShardSupplyToken('terrain') },
  } as unknown as ModelFinalizerContext);
  /** Asks for a reference in a map system that is still to be downloaded, and lets that request fail. */
  const change = (id: string, code: number) => {
    const elsewhere = { ...at(465_130), horizontal: { id: `EPSG:${code}`, provenance: { source: 'test' as const } } };
    useViewerStore.getState().addModel({ ...entry(id, 0, code), spatialReference: elsewhere });
    useViewerStore.getState().setAnchorModelIdOverride(id);
    const done = realignLoadedFederation();
    return async () => { useViewerStore.getState().removeModel(id); definitions.get(code)!.resolve(); assert.equal(await done, false); };
  };
  const definitions = new Map([987_654, 987_655].map((code) => [code, deferred<void>()]));
  let fail: (() => Promise<void>) | undefined;
  if (failures > 0) {
    const loaders = configureCrsLoaders({ gridFile: null, epsgDefinition: async (code) => { await definitions.get(Number(String(code).replace(/\D/g, '')))!.promise; return '+proj=utm +zone=32 +ellps=GRS80 +units=m +no_defs'; } });
    t.after(() => { configureCrsLoaders(loaders); restartCrsNetwork(); });
    restartCrsNetwork();
    fail = change('c', 987_654);
  }
  await finalize(fixtureModel('terrain').ifcDataStore, aligned, 'IFC4', { spatialReference: at(30), federatedLandXmlStreamingPlan: plan } as never);
  if (fail) {
    await new Promise((done) => setTimeout(done, 20));
    assert.equal(xOf('terrain'), 30, 'fixture: the change is still open');
    await fail();
  }
  if (failures === 2) { // the second one comes before the document was aligned
    const failAgain = change('d', 987_655);
    await new Promise((done) => setTimeout(done, 20));
    assert.equal(xOf('terrain'), 30, 'fixture: the second change took over');
    await failAgain();
  }
  await new Promise((done) => setTimeout(done, 20));
  assert.equal(xOf('terrain'), -70, 'beside the others, around the reference chosen meanwhile');
  assert.deepEqual(useViewerStore.getState().models.get('terrain')!.alignmentReference, useViewerStore.getState().models.get('a')!.alignmentReference);
});

it('reports two failing late-model retries instead of requeuing each other forever (#14950)', async (t) => {
  const entry = (id: string, code: number, idOffset: number): FederatedModel => ({
    ...fixtureModel(id, { idOffset }), geometryResult: geometryAt(0),
    spatialReference: { ...at(0), horizontal: { id: `EPSG:${code}`, provenance: { source: 'test' } } },
  });
  useViewerStore.setState({ models: new Map([['a', entry('a', 2056, 0)], ['b', entry('b', 987_656, 1000)]]), georefMutations: new Map(), anchorModelIdOverride: null });

  let calls = 0, aborted = false;
  const first = deferred<void>(), stop = deferred<void>(), errors: string[] = [];
  const toastSpy = mock.method(toast, 'error', (message: string) => { errors.push(message); return ''; });
  const consoleSpy = mock.method(console, 'error', () => undefined);
  const loaders = configureCrsLoaders({
    gridFile: null,
    epsgDefinition: async () => {
      calls += 1;
      if (calls === 1) await first.promise;
      else if (calls >= 5) { await stop.promise; if (aborted) return '+proj=utm +zone=32 +ellps=GRS80 +units=m +no_defs'; }
      else await new Promise((done) => setTimeout(done, 5));
      throw new Error('offline');
    },
  });
  t.after(() => { aborted = true; stop.resolve(); configureCrsLoaders(loaders); restartCrsNetwork(); toastSpy.mock.restore(); consoleSpy.mock.restore(); });
  restartCrsNetwork();

  realignLateModel('a');
  await waitFor(() => calls >= 1, 'the first late-model retry asks for its projection');
  assert.equal(calls, 1, 'fixture: first late-model retry is open');
  realignLateModel('b'); // queues while A's retry is open
  first.resolve();
  const notices = () => errors.filter((message) => message === translate('notices.federation.lateModelNotAligned')).length;
  await waitFor(() => notices() >= 2, 'both failed retries report');
  await new Promise((done) => setTimeout(done, 40)); // a retry queued again would ask once more by now

  assert.equal(calls, 2, 'each failing late-model retry runs once without requeuing the other');
  assert.equal(notices(), 2, 'both failed retries report the unaligned notice');
});
